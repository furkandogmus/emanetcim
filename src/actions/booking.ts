"use server";

import { bookingService } from "@/services/BookingService";
import type { BookingRejectionCode } from "@/services/booking/errors";
import {
  createGuestBooking,
  IDEMPOTENCY_KEY_PATTERN,
  type GuestCheckoutRejection,
} from "@/services/booking/guest-checkout";
import prisma from "@/lib/db";
import { actionErrorKey } from "@/lib/action-error";
import { moneyToNumber } from "@/lib/money";
import { revalidatePathAllLocales } from "@/lib/revalidate-locales";
import { validateBookingStayWindow } from "@/lib/booking-server-price";
import { getPricingRules } from "@/lib/platform-settings";
import { cookies, headers } from "next/headers";
import { rateLimit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/get-ip";
import { resolveServerSessionId } from "@/lib/analytics-server";
import { getLocale } from "next-intl/server";
import logger from "@/lib/logger";
import { AFFILIATE_COOKIE } from "@/services/AffiliateService";
import {
  POSTER_COOKIE,
  marketingAttributionFromCookies,
  verifyPosterAttribution,
} from "@/lib/booking-source";
import { requireUser, actionSession } from "@/lib/action-auth";
import { canGuestSelfCancel } from "@/services/booking/access";
import { guestCancelOptions } from "@/lib/booking-closure";
import type {
  CancelBookingErrorCode,
  ModifyBookingErrorCode,
} from "@/types/partner-booking";

export type CreateBookingInput = {
  shopId: string;
  bagCountS: number;
  bagCountM: number;
  bagCountXl: number;
  /** Istemcinin hesabi; YOK SAYILIR, tutar sunucuda yeniden hesaplanir. */
  unitPrice?: number;
  totalPrice?: number;
  insuranceFee?: number;
  checkInTime: Date;
  checkOutTime: Date;
  couponCode?: string;
  referralCode?: string;
  /** Sunucu onizlemesinin gosterdigi toplam; verilirse ayrisan tutarla rezervasyon yazilmaz. */
  expectedTotal?: number;
  /** Istege bagli tekrar-deneme anahtari (mobil `Idempotency-Key` ile ayni kural). */
  idempotencyKey?: string;
  /** TikTok `Purchase` olayinin sayfa adresi ve yonlendireni; yalnizca pazarlama onayiyla gider. */
  pageUrl?: string;
  referrer?: string;
};

/** Servis reddinin cevirisi; `CAPACITY_EXCEEDED` vb. `BOOKING_REJECTION_TO_KEY`ten. */
const CHECKOUT_REJECTION_TO_KEY: Record<Exclude<GuestCheckoutRejection, BookingRejectionCode>, string> = {
  SHOP_NOT_FOUND: "Errors.shopNotFound",
  SHOP_CLOSED_AT_TIME: "Errors.shopClosedOnDate",
  NO_BAGS: "Errors.invalidData",
  PRICE_CHANGED: "Errors.priceChanged",
};

/**
 * Rezervasyon (dogrudan APPROVED, esnaf onayi beklenmez). Govde
 * `createGuestBooking`te, mobil `checkout/intent` ile ortak; burada oturum,
 * hiz siniri, cerezler ve hata anahtari.
 */
export async function createBookingAction(data: CreateBookingInput) {
  const headerStore = await headers();
  const ip = await getClientIp();

  if (!(await rateLimit(`booking_create:${ip}`, 10, 10 * 60 * 1000))) {
    return { success: false as const, error: "Errors.tooManyRequests" };
  }

  // Yeni rezervasyon yalnizca hesapla (2026-11-23); `code` istemcinin giris penceresini acar.
  const session = await actionSession();
  const userId = session?.user?.id;
  if (!userId) {
    return { success: false as const, error: "Errors.loginRequired", code: "login_required" as const };
  }

  // Per-user rate limit (IP spoofing'e karşı ek koruma)
  if (!(await rateLimit(`booking_create_user:${userId}`, 5, 5 * 60 * 1000))) {
    return { success: false as const, error: "Errors.tooManyRequests" };
  }

  const idempotencyKey = data.idempotencyKey?.trim() || undefined;
  if (idempotencyKey && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return { success: false as const, error: "Errors.invalidData" };
  }

  const cookieStore = await cookies();
  const locale = await getLocale();
  let result: Awaited<ReturnType<typeof createGuestBooking>>;
  try {
    result = await createGuestBooking({
      carrier: "web",
      guest: { id: userId, email: session?.user?.email ?? null },
      shopId: data.shopId,
      checkInTime: data.checkInTime,
      checkOutTime: data.checkOutTime,
      bagCountS: data.bagCountS,
      bagCountM: data.bagCountM,
      bagCountXl: data.bagCountXl,
      couponCode: data.couponCode,
      referralCode: data.referralCode,
      // Araci kodu `/r/<kod>` linkinin biraktigi cerezden; atfi servis yeniden dogrular.
      affiliateCode: cookieStore.get(AFFILIATE_COOKIE)?.value ?? null,
      expectedTotal: data.expectedTotal,
      idempotencyKey,
      locale,
      // Afis atfi yalnizca istatistik; imza + pencere burada, dukkan serviste dogrulanir.
      posterShopId: verifyPosterAttribution(cookieStore.get(POSTER_COOKIE)?.value),
      analyticsSessionId: await resolveServerSessionId(userId),
      // Pazarlama onayi `bp_mkt` cerezinden; yoksa TikTok'a hicbir sey gitmez.
      marketing: marketingAttributionFromCookies((name) => cookieStore.get(name)?.value, {
        ip: ip === "unknown" ? null : ip,
        userAgent: headerStore.get("user-agent"),
        pageUrl: data.pageUrl,
        referrer: data.referrer,
      }),
    });
  } catch (e: unknown) {
    logger.error({ err: e, shopId: data.shopId }, "create_booking_action_failed");
    return { success: false as const, error: "Errors.generic" };
  }

  if (!result.ok) {
    const code = result.code;
    return {
      success: false as const,
      /*
        Kod tasinir, metin degil: servis cumlesi Japonca arayuzde Turkce
        gorunurdu (`CheckoutClient` anahtar olmayan degeri aynen basar).
      */
      error: code in CHECKOUT_REJECTION_TO_KEY
        ? CHECKOUT_REJECTION_TO_KEY[code as keyof typeof CHECKOUT_REJECTION_TO_KEY]
        : BOOKING_REJECTION_TO_KEY[code as BookingRejectionCode],
      ...(code === "LOGIN_REQUIRED" ? { code: "login_required" as const } : {}),
      /*
        Tutar degisti: ekran onizlemeyi yeniler. Kupon dustuyse genel "tutar
        degisti" yerine acik kupon metni (sessiz tam fiyat olmasin).
      */
      ...(code === "PRICE_CHANGED"
        ? {
            code: "price_changed" as const,
            ...(result.reason === "coupon_unavailable" ? { error: "Errors.couponNoLongerValid" } : {}),
          }
        : {}),
    };
  }

  if (!result.replay) {
    revalidatePathAllLocales("/bookings");
    revalidatePathAllLocales("/search");
    // Bir okutma bir rezervasyon: atif sonraki rezervasyona tasinmaz.
    if (result.posterAttributed) cookieStore.delete(POSTER_COOKIE);
  }

  return {
    success: true as const,
    bookingId: result.booking.id,
    // Tarayici `Purchase` olayinin tutari: sunucunun yazdigi, istemcinin hesabi degil.
    totalPrice: moneyToNumber(result.booking.totalPrice),
    qrCodeToken: result.booking.qrCodeToken,
    status: result.booking.status,
  };
}

export type ModifyBookingActionInput = {
  bookingId: string;
  checkInTime: Date;
  checkOutTime: Date;
  bagCountS: number;
  bagCountM: number;
  bagCountXl: number;
};

/** Servisin rezervasyon REDDETME kodlarının çeviri anahtarı karşılıkları. */
const BOOKING_REJECTION_TO_KEY: Record<BookingRejectionCode, string> = {
  CAPACITY_EXCEEDED: "Errors.insufficientCapacity",
  INVALID_DATES: "Errors.invalidBookingDates",
  PLATFORM_HOLIDAY: "Errors.bookingIncludesPlatformHoliday",
  SHOP_PRELAUNCH: "Errors.shopNotOpenYet",
  SHOP_CLOSED_ON_DATE: "Errors.shopClosedOnDate",
  // Sifir/negatif valiz ya da negatif tutar: istek bozuk.
  INVALID_INPUT: "Errors.invalidData",
  // Istemci bu anahtarda secimi koruyarak giris ekranina gonderir.
  LOGIN_REQUIRED: "Errors.loginRequired",
};

const CANCEL_ERROR_TO_KEY: Record<CancelBookingErrorCode, string> = {
  NOT_FOUND: "Errors.bookingNotFound",
  INVALID_STATUS: "Errors.modificationNotAllowed",
  REFUND_FAILED: "Errors.cancelRefundFailed",
  UNKNOWN: "Errors.generic",
};

const MODIFY_ERROR_TO_KEY: Record<ModifyBookingErrorCode, string> = {
  NOT_FOUND: "Errors.bookingNotFound",
  UNAUTHORIZED: "Errors.unauthorized",
  INVALID_STATUS: "Errors.modificationNotAllowed",
  INVALID_DATES: "Errors.invalidBookingDates",
  PLATFORM_HOLIDAY: "Errors.bookingIncludesPlatformHoliday",
  SHOP_CLOSED_DAY: "Errors.invalidBookingDates",
  SHOP_CLOSED_HOURS: "Errors.invalidBookingDates",
  CAPACITY: "Errors.insufficientCapacity",
  REFUND_FAILED: "Errors.modificationRefundFailed",
  PRICE_INCREASE: "Errors.modificationPriceIncrease",
  UNKNOWN: "Errors.generic",
};

export async function modifyBookingAction(data: ModifyBookingActionInput) {
  const auth = await requireUser();
  if (!auth.ok) return { success: false as const, error: auth.error };

  const pricingRules = await getPricingRules();
  const cin = new Date(data.checkInTime);
  const cout = new Date(data.checkOutTime);
  if (!validateBookingStayWindow(cin, cout, pricingRules)) {
    return { success: false as const, error: "Errors.invalidBookingDates" };
  }
  // Platform tatili kurali `modifyBooking`te (mobil ile ortak); burada tekrar yazilmaz.

  const result = await bookingService.modifyBooking(
    data.bookingId,
    auth.actor.id,
    {
      checkInTime: new Date(data.checkInTime),
      checkOutTime: new Date(data.checkOutTime),
      bagCountS: data.bagCountS,
      bagCountM: data.bagCountM,
      bagCountXl: data.bagCountXl,
    }
  );

  if (result.ok) {
    revalidatePathAllLocales("/bookings");
    revalidatePathAllLocales(`/bookings/${data.bookingId}`);
    return { success: true as const };
  }

  return {
    success: false as const,
    error: MODIFY_ERROR_TO_KEY[result.code] ?? "Errors.generic",
  };
}

export async function cancelBookingAction(bookingId: string) {
  const auth = await requireUser();
  if (!auth.ok) return { success: false as const, error: auth.error };

  const booking = await bookingService.getBookingDetails(bookingId);

  if (!booking) {
    return { success: false, error: "Errors.bookingNotFound" };
  }

  // Yonetici baskasinin rezervasyonunu `adminCancelBookingAction` ile iptal eder.
  if (!canGuestSelfCancel(booking, auth.actor)) {
    return { success: false, error: "Errors.unauthorized" };
  }

  try {
    const result = await bookingService.cancelBooking(bookingId, {
      actor: { id: auth.actor.id, role: auth.actor.role },
      ...guestCancelOptions(booking),
    });

    if (result.ok) {
      revalidatePathAllLocales("/bookings");
      revalidatePathAllLocales("/admin");
      return {
        success: true as const,
        fullRefund: result.fullRefund,
      };
    }
    return {
      success: false as const,
      error: CANCEL_ERROR_TO_KEY[result.code] ?? "Errors.generic",
    };
  } catch (error: unknown) {
    /*
      Ham `Error.message` DÖNMEZ. Prod'da Next zaten o metni kırpıyor, geliştirmede
      ise ham anahtar sızıyordu; `BookingDetailActions` gelen değeri aynen
      bastığı için misafir "Errors.bookingNotFound" okuyordu. `actionErrorKey`
      tanınan anahtarı korur, tanımadığını `generic`e düşürür.
    */
    logger.error({ err: error }, "cancelBookingAction");
    return { success: false as const, error: `Errors.${actionErrorKey(error)}` };
  }
}

/*
  DEFECT_BACKLOG D5 (2026-09-12): check-in sonrası fiyat ARTIRAN bir valiz
  düzeltmesi artık esnaftan tek başına geçmiyor — `bag-revision.ts`teki
  `GUEST_APPROVAL_REQUIRED` kapısı `pendingBagRevision`ı yazıp bekletiyor.
  Bu iki action HESAPLI misafirin onay/red yüzeyi; hesapsız (token'la giren)
  misafir için AYNI govdeyi `guest-bag-revision` API ucu kullanıyor.
*/
const BAG_REVISION_GUEST_ERROR_TO_KEY: Record<string, string> = {
  NOT_FOUND: "Errors.bookingNotFound",
  FORBIDDEN: "Errors.unauthorized",
  INVALID_STATUS: "Errors.bookingStateConflict",
  NO_PENDING_REVISION: "Errors.invalidData",
  CAPACITY_EXCEEDED: "Errors.insufficientCapacity",
  SEAL_COUNT_MISMATCH: "Errors.sealCountMismatch",
  INVALID_COUNTS: "Errors.invalidData",
  GUEST_APPROVAL_REQUIRED: "Errors.bagRevisionNeedsGuestApproval",
  UNKNOWN: "Errors.generic",
};

async function loadOwnedBookingForGuest(bookingId: string, guestId: string) {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, guestId: true },
  });
  if (!booking) return { ok: false as const, error: "Errors.bookingNotFound" };
  if (booking.guestId !== guestId) return { ok: false as const, error: "Errors.unauthorized" };
  return { ok: true as const };
}

/** Bekleyen valiz düzeltmesini ONAYLAR — yeni tutar hemen uygulanır. */
export async function approveBagRevisionAction(bookingId: string) {
  const auth = await requireUser();
  if (!auth.ok) return { success: false as const, error: auth.error };

  const owned = await loadOwnedBookingForGuest(bookingId, auth.actor.id);
  if (!owned.ok) return { success: false as const, error: owned.error };

  const result = await bookingService.applyBagRevision(bookingId, {
    id: auth.actor.id,
    role: "GUEST",
  });
  if (!result.ok) {
    return {
      success: false as const,
      error: BAG_REVISION_GUEST_ERROR_TO_KEY[result.code] ?? "Errors.generic",
    };
  }

  revalidatePathAllLocales("/bookings");
  revalidatePathAllLocales(`/bookings/${bookingId}`);
  return { success: true as const, newTotal: result.newTotal };
}

/** Bekleyen valiz düzeltmesini REDDEDER — öneri silinir, rezervasyona dokunulmaz. */
export async function rejectBagRevisionAction(bookingId: string) {
  const auth = await requireUser();
  if (!auth.ok) return { success: false as const, error: auth.error };

  const owned = await loadOwnedBookingForGuest(bookingId, auth.actor.id);
  if (!owned.ok) return { success: false as const, error: owned.error };

  const result = await bookingService.clearBagRevision(bookingId, {
    id: auth.actor.id,
    role: "GUEST",
  });
  if (!result.ok) {
    return {
      success: false as const,
      error: BAG_REVISION_GUEST_ERROR_TO_KEY[result.code] ?? "Errors.generic",
    };
  }

  revalidatePathAllLocales("/bookings");
  revalidatePathAllLocales(`/bookings/${bookingId}`);
  return { success: true as const };
}
