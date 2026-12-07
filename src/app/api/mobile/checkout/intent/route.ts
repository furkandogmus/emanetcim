import { rateLimit } from "@/lib/rate-limit";
import { resolveRequestLocale } from "@/lib/request-locale";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireMobileUser } from "@/lib/mobile-auth";
import { bookingService } from "@/services/BookingService";
import { moneyToNumber } from "@/lib/money";
import type { BookingRejectionCode } from "@/services/booking/errors";
import {
  createGuestBooking,
  IDEMPOTENCY_KEY_PATTERN,
  type GuestCheckoutRejection,
} from "@/services/booking/guest-checkout";
import { BookingStatus } from "@prisma/client";
import { clientPosterAttribution } from "@/lib/booking-source";

/**
 * Servisin rezervasyon REDDETME kodlarinin HTTP karsiliklari.
 *
 * 2026-08-25 oncesinde bu uc hicbirini yakalamiyordu: gecersiz bir tarih araligi
 * `createInitialBooking`'in tipsiz Turkce hatasini firlatiyor ve istemciye HTTP 500
 * donuyordu. Platform tatili kontrolu ise yalnizca web action'indaydi, yani ayni
 * tarih web'de reddedilirken mobilde KABUL EDILIYORDU.
 */
const REJECTION_TO_HTTP: Record<BookingRejectionCode, { status: number; error: string }> = {
  CAPACITY_EXCEEDED: { status: 409, error: "insufficient_capacity" },
  INVALID_DATES: { status: 400, error: "invalid_dates" },
  PLATFORM_HOLIDAY: { status: 400, error: "platform_holiday" },
  // 409: istek gecerli ama kaynagin SU ANKI durumu kabul etmiyor. Nokta hizmete
  // acildiginda ayni istek calisir; 400 "istegin bozuk" demek olurdu.
  SHOP_PRELAUNCH: { status: 409, error: "shop_not_open_yet" },
  SHOP_CLOSED_ON_DATE: { status: 409, error: "shop_closed_on_date" },
  // 400: istegin kendisi bozuk (sifir/negatif valiz, negatif tutar).
  INVALID_INPUT: { status: 400, error: "invalid_data" },
  // Mobil checkout hep oturumlu (`requireMobileUser`); servis kapisi yine de 401 karsiligini bilir.
  LOGIN_REQUIRED: { status: 401, error: "login_required" },
};

/** Tasiyiciya ozgu redler (dukkan, saat, valiz, tutar); `price_changed` govdesine tutar eklenir. */
const CHECKOUT_REJECTION_TO_HTTP: Record<
  Exclude<GuestCheckoutRejection, BookingRejectionCode>,
  { status: number; error: string }
> = {
  SHOP_NOT_FOUND: { status: 404, error: "shop_not_found" },
  SHOP_CLOSED_AT_TIME: { status: 409, error: "shop_closed_at_time" },
  NO_BAGS: { status: 400, error: "no_bags" },
  PRICE_CHANGED: { status: 409, error: "price_changed" },
};

const schema = z.object({
  shopId: z.string().uuid(),
  checkInTime: z.string().datetime(),
  checkOutTime: z.string().datetime(),
  bagCountS: z.number().int().min(0).max(20),
  bagCountM: z.number().int().min(0).max(20),
  bagCountXl: z.number().int().min(0).max(20),
  /*
    KUPON KODU (2026-09-02'de eklendi).

    Mobil istemci bu alani ZATEN GONDERIYORDU
    (`mobile/lib/features/checkout/checkout_screen.dart`), ama sema onu
    tanimlamadigi icin zod sessizce ATIYORDU ve ucta kuponu isleyen tek satir
    yoktu. Sonuc: misafir kupon kodunu girer, uygulandigini sanir ve TAM FIYAT
    oder. Web'de ayni kupon calisiyordu -- ayni is kurali iki tasiyicidan
    yalnizca birinde vardi ve aradaki fark PARAYDI.
  */
  couponCode: z.string().trim().min(1).max(64).optional(),
  /** Davet kodu (2026-09-23). Kural `ReferralService`te; web ile ayni cagri. */
  referralCode: z.string().trim().min(1).max(32).optional(),
  /** Araci kodu (2026-11-23): odeme ekranindaki "Referans kodu" ya da `?aff=` derin baglantisi. */
  affiliateCode: z.string().trim().min(1).max(40).optional(),
  /*
    Ekranda gosterilen toplam (`checkout/quote`). Sunucunun hesapladigi tutar
    bundan farkliysa (kupon kotasi bitti, davet kodu gecmez, fiyat kurali
    degisti) rezervasyon YAZILMAZ: misafir gordugunden farkli bir tutara
    onay vermis olmasin. Eski istemci gondermez; o zaman kontrol atlanir.
  */
  expectedTotal: z.number().min(0).max(1_000_000).optional(),
  /**
   * Afis atfi (2026-11-25): uygulama `/shop/<id>?kaynak=afis-<id>` baglantisiyla acildiysa.
   * Yalniz istatistik; bicim, pencere ve dukkan dogrulanir, gecmeyen atif yok sayilir.
   */
  posterAttribution: z
    .object({ shopId: z.string().max(64), capturedAt: z.string().max(40) })
    .optional()
    .catch(undefined),
});

/** Basarili (ya da tekrar edilen) rezervasyonun yaniti: iki yol ayni govdeyi doner. */
function bookingResponse(b: {
  id: string;
  status: BookingStatus;
  totalPrice: unknown;
  checkInTime: Date;
  checkOutTime: Date;
}) {
  return NextResponse.json({
    bookingId: b.id,
    status: b.status,
    totalPrice: moneyToNumber(b.totalPrice),
    checkInTime: b.checkInTime.toISOString(),
    checkOutTime: b.checkOutTime.toISOString(),
  });
}

/** Mobil checkout: govde `createGuestBooking`te (web ile ortak); burada oturum, hiz siniri ve HTTP. */
export async function POST(req: NextRequest) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;

  const rawKey = req.headers.get("idempotency-key")?.trim();
  if (rawKey !== undefined && rawKey !== "" && !IDEMPOTENCY_KEY_PATTERN.test(rawKey)) {
    return NextResponse.json({ error: "invalid_data" }, { status: 400 });
  }
  const idempotencyKey = rawKey || undefined;
  // Tekrar hiz sinirindan ONCE: iptal edilip yeniden gonderilen istek 429 degil ayni kaydi almali.
  if (idempotencyKey) {
    const existing = await bookingService.findBookingByIdempotencyKey(auth.user.id, idempotencyKey);
    if (existing) return bookingResponse(existing);
  }

  // Sinir HESAP basina: otel/havalimani wifi'sindeki turistler ayni IP'yi paylasiyor.
  if (!(await rateLimit(`booking_create_user:${auth.user.id}`, 5, 5 * 60 * 1000))) {
    return NextResponse.json({ error: "too_many_requests" }, { status: 429 });
  }

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const result = await createGuestBooking({
    carrier: "app",
    guest: { id: auth.user.id, email: auth.user.email ?? null },
    shopId: parsed.data.shopId,
    checkInTime: new Date(parsed.data.checkInTime),
    checkOutTime: new Date(parsed.data.checkOutTime),
    bagCountS: parsed.data.bagCountS,
    bagCountM: parsed.data.bagCountM,
    bagCountXl: parsed.data.bagCountXl,
    couponCode: parsed.data.couponCode,
    referralCode: parsed.data.referralCode,
    affiliateCode: parsed.data.affiliateCode,
    expectedTotal: parsed.data.expectedTotal,
    idempotencyKey,
    // Mobil istemci dilini yalnizca bu baslikta bildiriyor.
    locale: resolveRequestLocale(req.headers.get("accept-language")),
    posterShopId: clientPosterAttribution(parsed.data.posterAttribution),
    analyticsSessionId: `user:${auth.user.id}`,
  });

  if (result.ok) return bookingResponse(result.booking);
  if (result.code in CHECKOUT_REJECTION_TO_HTTP) {
    const { status, error } = CHECKOUT_REJECTION_TO_HTTP[result.code as keyof typeof CHECKOUT_REJECTION_TO_HTTP];
    // Istemci yeni tutari 409 govdesinden gorur.
    return NextResponse.json(
      // `reason: coupon_unavailable`: istenen kupon dustu; eski istemci alani yok sayar.
      result.code === "PRICE_CHANGED"
        ? { error, totalPrice: result.totalPrice, ...(result.reason ? { reason: result.reason } : {}) }
        : { error },
      { status },
    );
  }
  const { status, error } = REJECTION_TO_HTTP[result.code as BookingRejectionCode];
  return NextResponse.json({ error }, { status });
}
