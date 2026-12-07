import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { rateLimit } from "@/lib/rate-limit";
import { requireMobileUser } from "@/lib/mobile-auth";
import { checkoutLineItems } from "@/lib/booking-server-price";
import { toMobileCheckoutDiscount } from "@/lib/mobile-dto";
import { quoteCheckout, type CheckoutQuoteRejection } from "@/services/booking/checkout-quote";

/**
 * Odeme ekrani fiyat ONIZLEMESI (2026-11-18).
 *
 * Mobil odeme ekraninda indirim kodu girilemiyordu; sunucu `couponCode` ve
 * `referralCode` alanlarini `/checkout/intent`te zaten isliyordu. Misafir tek
 * bir "indirim kodu" alanina yazar, bu uc onun kupon mu davet kodu mu oldugunu
 * ve indirimli tutari soyler. Kural ve aritmetik `intent` ile AYNI servislerden
 * gelir; tek fark burada kupon kotasi ALINMAZ (`preview`).
 *
 * Baglayici degil: rezervasyon aninda `intent` yeniden karar verir.
 */
const schema = z.object({
  shopId: z.string().uuid(),
  checkInTime: z.string().datetime(),
  checkOutTime: z.string().datetime(),
  bagCountS: z.number().int().min(0).max(20),
  bagCountM: z.number().int().min(0).max(20),
  bagCountXl: z.number().int().min(0).max(20),
  code: z.string().trim().min(1).max(64).optional(),
  affiliateCode: z.string().trim().min(1).max(40).optional(),
});

const QUOTE_REJECTION: Record<CheckoutQuoteRejection, [number, string]> = {
  NO_BAGS: [400, "no_bags"],
  INVALID_INPUT: [400, "invalid_data"],
  SHOP_NOT_FOUND: [404, "shop_not_found"],
  SHOP_CLOSED_AT_TIME: [409, "shop_closed_at_time"],
};

export async function POST(req: NextRequest) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;

  // Kupon kodu tahminine karsi: kullanici basina 10 dakikada 30 onizleme.
  if (!(await rateLimit(`checkout_quote:user:${auth.user.id}`, 30, 10 * 60_000))) {
    return NextResponse.json({ error: "too_many_requests" }, { status: 429 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_data" }, { status: 400 });
  const d = parsed.data;

  // Govde `quoteCheckout`ta: web onizlemesi ve rezervasyon ayni oturtma ve fiyattan gecer.
  const q = await quoteCheckout({
    shopId: d.shopId,
    checkInTime: new Date(d.checkInTime),
    checkOutTime: new Date(d.checkOutTime),
    bagCountS: d.bagCountS,
    bagCountM: d.bagCountM,
    bagCountXl: d.bagCountXl,
    code: d.code,
    affiliateCode: d.affiliateCode,
    guestId: auth.user.id,
    viewer: auth.user,
    // `intent` ile ayni kanal: onizlenen tutar uygulama fiyatidir.
    channel: "app",
  });
  if (!q.ok) {
    const [status, error] = QUOTE_REJECTION[q.code];
    return NextResponse.json({ error }, { status });
  }
  const { stay, subtotal } = q;

  // Odeme ekrani fiyati KENDISI hesaplamaz: satirlar, gun ve sigorta buradan.
  return NextResponse.json({
    days: stay.totals.stayDays,
    lines: checkoutLineItems(stay.totals, stay.rules),
    insuranceFee: stay.totals.insuranceFee,
    subtotal,
    ...toMobileCheckoutDiscount(q.discount),
    checkInTime: stay.checkIn.toISOString(),
    checkOutTime: stay.checkOut.toISOString(),
    hoursNotice: stay.drop || stay.pickup ? { drop: stay.drop ?? null, pickup: stay.pickup ?? null } : null,
  });
}
