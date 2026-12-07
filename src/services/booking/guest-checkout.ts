/**
 * Misafir rezervasyonu -- web `createBookingAction` ve mobil `checkout/intent`in
 * TEK govdesi (2026-12-06). Kopyalar ayrismisti: saat oturtma, `Idempotency-Key`
 * ve inceleme kum havuzu yalnizca mobilde, onay e-postasinin dili yalnizca webde
 * vardi. Tasiyici yalnizca girdiyi ayristirir, oturum/hiz siniri uygular ve
 * sonucu kendi hata sozlesmesine cevirir.
 *
 * Kupon hakki rezervasyonla AYNI transaction'da alinir (`claimCouponId`): eski
 * "once al, catch'te geri ver" akisinda surec arada olurse hak yaniyordu.
 */
import type { Booking } from '@prisma/client';
import prisma from '@/lib/db';
import logger from '@/lib/logger';
import { snapStayToShopHours } from '@/lib/stay-days';
import { toDatetimeLocalValueInTimeZone } from '@/lib/datetime-local';
import { bagCountsFitRules, computeAuthoritativeCheckoutTotals } from '@/lib/booking-server-price';
import { getPricingRules } from '@/lib/platform-settings';
import { moneyToNumber } from '@/lib/money';
import { isShopBookableBy } from '@/lib/public-shop-filter';
import { loadScheduleParts } from '@/services/ShopScheduleService';
import { checkoutDiscountService } from '@/services/CheckoutDiscountService';
import { CouponUnavailableError } from '@/services/CouponService';
import { bookingSourceService } from '@/services/BookingSourceService';
import { notificationService } from '@/services/NotificationService';
import { analyticsService } from '@/services/AnalyticsService';
import { bookingService } from '@/services/BookingService';
import { isTikTokTrackingEnabled, tiktokEventsService } from '@/services/TikTokEventsService';
import type { MarketingAttribution } from '@/lib/booking-source';
import {
  BookingIdempotentReplayError,
  BookingRejectedError,
  type BookingRejectionCode,
} from '@/services/booking/errors';

/** `Idempotency-Key`: istemci UUID'si; baska bicim reddedilir (anahtar indekse girer). */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;

export type GuestCheckoutCarrier = 'web' | 'app';

export type GuestCheckoutInput = {
  carrier: GuestCheckoutCarrier;
  guest: { id: string; email: string | null };
  shopId: string;
  /** Istenen pencere; servis dukkanin saatine oturtur, fiyat oturtulmus pencereden. */
  checkInTime: Date;
  checkOutTime: Date;
  bagCountS: number;
  bagCountM: number;
  bagCountXl: number;
  couponCode?: string;
  referralCode?: string;
  affiliateCode?: string | null;
  /** Ekranda gosterilen toplam; hesaplanan farkliysa rezervasyon yazilmaz. */
  expectedTotal?: number;
  /** Bicimi tasiyici `IDEMPOTENCY_KEY_PATTERN` ile dogrular. */
  idempotencyKey?: string;
  /** Misafirin dili: kayda ve bildirimlere girer. */
  locale: string | null;
  /** Imzasi/penceresi tasiyicida dogrulanmis afis dukkani; servis dukkani yeniden dogrular. */
  posterShopId: string | null;
  /** Analitik oturum kimligi (web cerezden, mobil `user:<id>`). */
  analyticsSessionId: string;
  /** Web: pazarlama onayi cerezi varsa dolu; mobil her zaman bos (uygulama SDK'si kapsam disi). */
  marketing?: MarketingAttribution | null;
};

export type GuestCheckoutRejection =
  | 'SHOP_NOT_FOUND'
  | 'SHOP_CLOSED_AT_TIME'
  | 'NO_BAGS'
  | 'PRICE_CHANGED'
  | BookingRejectionCode;

export type GuestCheckoutResult =
  /** `posterAttributed`: afis atfi bu rezervasyona yazildi (web cerezi silinir). */
  | { ok: true; booking: Booking; replay: boolean; posterAttributed?: boolean }
  | { ok: false; code: GuestCheckoutRejection; totalPrice?: number };

export async function createGuestBooking(input: GuestCheckoutInput): Promise<GuestCheckoutResult> {
  const guestId = input.guest.id;
  /*
    TEKRAR: ayni misafirin ayni anahtarla yazilmis rezervasyonu varsa AYNI kayit
    doner; kupon, kapasite ve bildirim yeniden calismaz. Istemci istegi iptal
    edip yeniden gonderdiginde ilk istek coktan yazmis olabilir.
  */
  if (input.idempotencyKey) {
    const existing = await bookingService.findBookingByIdempotencyKey(guestId, input.idempotencyKey);
    if (existing) return { ok: true, booking: existing, replay: true };
  }

  // Sifir valiz kupon ve kapasite isinden ONCE reddedilir.
  if (input.bagCountS + input.bagCountM + input.bagCountXl < 1) {
    return { ok: false, code: 'NO_BAGS' };
  }

  const [shop, viewer] = await Promise.all([
    prisma.shop.findUnique({
      where: { id: input.shopId },
      // DAR SECIM: bildirim yalnizca esnafin telefonunu okur.
      include: { owner: { select: { phone: true } } },
    }),
    // Kum havuzu bayragi VERITABANINDAN: web oturumu onu tasimiyor, mobil token'a da guvenilmez.
    prisma.user.findUnique({ where: { id: guestId }, select: { reviewSandbox: true } }),
  ]);
  /*
    Isletilen dukkan (`isActive && !isTest && !isPrelaunch`); `reviewSandbox`
    hesap test dukkanina da rezervasyon yapabilir (Apple incelemesi gercek
    esnafa dusmesin). Gerekce `public-shop-filter.ts`.
  */
  if (!shop || !isShopBookableBy(shop, viewer)) {
    return { ok: false, code: 'SHOP_NOT_FOUND' };
  }

  /*
    Saat dukkanin saatine oturtulur (2026-11-18, mobil; 2026-12-06'dan beri web
    de). Alis 22:00 secilip 20:00'de kapanan dukkana rezervasyon acilmaz; acilis
    oncesi birakis acilisa cekilir. FIYAT OTURTULMUS pencereden hesaplanir:
    kaydedilen pencere ile odenen tutar ayni pencereyi anlatmali.
  */
  const schedule = (
    await loadScheduleParts([shop.id], toDatetimeLocalValueInTimeZone(input.checkInTime).slice(0, 10))
  ).get(shop.id);
  const snapped = snapStayToShopHours(
    {
      open247: shop.open247,
      openingTime: shop.openingTime,
      closingTime: shop.closingTime,
      timeZone: shop.timezone,
      ...schedule,
    },
    input.checkInTime,
    input.checkOutTime,
  );
  if (!snapped) return { ok: false, code: 'SHOP_CLOSED_AT_TIME' };
  const checkInTime = snapped.checkIn;
  const checkOutTime = snapped.checkOut;

  const rules = await getPricingRules();
  // Kirpilacak sayi (negatif, kesirli, sinir ustu) fiyatlanmaz.
  if (!bagCountsFitRules(input, rules.maxBagsPerSlot)) {
    return { ok: false, code: 'INVALID_INPUT' };
  }
  const totals = computeAuthoritativeCheckoutTotals(
    moneyToNumber(shop.pricePerDay),
    input.bagCountS,
    input.bagCountM,
    input.bagCountXl,
    checkInTime,
    checkOutTime,
    rules,
  );

  const posterShopId = await bookingSourceService.resolvePosterShop(input.posterShopId);
  // Bayrak kapaliysa atif kayda da yazilmaz: kapali = hic toplanmiyor.
  const marketing = input.marketing && (await isTikTokTrackingEnabled()) ? input.marketing : null;

  /*
    En fazla iki tur: kupon secildiyse ama transaction icinde hak alinamadiysa
    (kota arada doldu, kupon pasiflesti) secim kuponsuz yeniden yapilir --
    eski `claim`in "kupon yokmus gibi davet adayi da yeniden sorulur" kurali.
  */
  let couponCode = input.couponCode;
  for (let attempt = 0; attempt < 2; attempt++) {
    const discounts = await checkoutDiscountService.select({
      subtotal: totals.subtotalBeforeCoupon,
      couponCode,
      referralCode: input.referralCode,
      affiliateCode: input.affiliateCode ?? null,
      guest: { userId: guestId },
      // Kanal rotadan: uygulama indirimi yalnizca mobil tasiyicida.
      channel: input.carrier === 'app' ? 'app' : undefined,
    });
    const totalPrice = discounts.totalPrice;

    /*
      Gosterilen tutar ile hesaplanan ayrisirsa YAZILMAZ: misafir gordugunden
      farkli bir tutara onay vermis olmasin. Kupon hakki henuz alinmadi, geri
      verilecek bir sey yok.
    */
    if (input.expectedTotal !== undefined && Math.abs(input.expectedTotal - totalPrice) > 0.005) {
      return { ok: false, code: 'PRICE_CHANGED', totalPrice };
    }

    let booking: Booking;
    try {
      booking = await bookingService.createInitialBooking(
        {
          idempotencyKey: input.idempotencyKey,
          guestId,
          shopId: shop.id,
          locale: input.locale,
          totalPrice,
          couponDiscountAmount: discounts.couponDiscountAmount,
          couponCode: discounts.couponCode,
          referralDiscountAmount: discounts.referralDiscountAmount,
          referredByCode: discounts.referredByCode,
          affiliateCode: discounts.affiliateCode,
          affiliateDiscountAmount: discounts.affiliateDiscountAmount,
          appDiscountAmount: discounts.appDiscountAmount,
          appDiscountPct: discounts.appDiscountPct,
          unitPrice: totals.unitPrice,
          insuranceFee: totals.insuranceFee,
          bagCountS: totals.bagCountS,
          bagCountM: totals.bagCountM,
          bagCountXl: totals.bagCountXl,
          checkInTime,
          checkOutTime,
          // Esnaf onayi beklenmez; durum ve onay izi yaratilisla ayni transaction'da.
          initialStatus: 'APPROVED',
          source: posterShopId ? 'poster' : input.carrier,
          sourceShopId: posterShopId,
          marketing,
          claimCouponId: discounts.couponId,
        },
      );
    } catch (e) {
      if (e instanceof CouponUnavailableError && couponCode) {
        couponCode = undefined;
        continue;
      }
      // Es zamanli tekrar: kazananin kaydi doner, bu istek hicbir sey yazmadi.
      if (e instanceof BookingIdempotentReplayError) {
        return { ok: true, booking: e.existing, replay: true };
      }
      if (e instanceof BookingRejectedError) return { ok: false, code: e.code };
      throw e;
    }

    notifyCreated(input, booking, totalPrice, shop, marketing);
    return { ok: true, booking, replay: false, posterAttributed: !!posterShopId };
  }
  // Ikinci tur kuponsuz oldugu icin buraya dusulmez; tip icin.
  throw new Error('guest_checkout_coupon_retry_exhausted');
}

/**
 * Bildirimler ATESLE-UNUT: rezervasyon yazildi, e-posta gecikmesi yaniti
 * bekletmez. `.catch` SART -- yakalanmamis red Node'da sureci dusurur.
 */
function notifyCreated(
  input: GuestCheckoutInput,
  booking: Booking,
  totalPrice: number,
  shop: { name: string; owner: { phone: string | null } },
  marketing: MarketingAttribution | null,
): void {
  // Misafire onay (hesabin e-postasi; telefonla acilmis hesapta yok), kendi dilinde.
  if (input.guest.email) {
    void notificationService
      .notifyBookingSuccess(input.guest.email, booking.id, totalPrice, input.locale ?? undefined)
      .catch((err) => logger.error({ err, bookingId: booking.id }, 'notify_booking_success_failed'));
  }
  void notificationService
    .notifyPartnerAndAdminsForNewPaidBooking({
      bookingId: booking.id,
      shopName: shop.name,
      partnerPhone: shop.owner.phone,
      totalPrice,
    })
    .catch((err) => logger.error({ err, bookingId: booking.id }, 'notify_partner_admins_failed'));
  analyticsService.track({
    name: 'booking_created',
    sessionId: input.analyticsSessionId,
    userId: input.guest.id,
    metadata: { shopId: input.shopId, source: input.carrier === 'app' ? 'mobile' : 'web' },
  });
  // TikTok yavaslasa ya da dusse de rezervasyon coktan yazildi; istek 3 sn'de iptal edilir.
  void tiktokEventsService
    .trackPurchase(booking, input.guest, marketing, shop.name)
    .catch((err) => logger.warn({ err, bookingId: booking.id }, 'tiktok_purchase_failed'));
}
