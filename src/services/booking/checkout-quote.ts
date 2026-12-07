/**
 * Odeme ekrani fiyat onizlemesi: mobil `checkout/quote` ve web
 * `previewCheckoutAction`in TEK govdesi. Saat oturtma ve tutar rezervasyonu yazan
 * `createGuestBooking` ile ayni fonksiyondan (`priceCheckoutStay`) gelir; boylece
 * onizlenen toplam, `expectedTotal` olarak geri geldiginde birebir tutar.
 * Kupon kotasi ALINMAZ.
 */
import prisma from '@/lib/db';
import { snapStayToShopHours } from '@/lib/stay-days';
import { toDatetimeLocalValueInTimeZone } from '@/lib/datetime-local';
import { bagCountsFitRules, computeAuthoritativeCheckoutTotals } from '@/lib/booking-server-price';
import { getPricingRules } from '@/lib/platform-settings';
import type { PricingRules } from '@/lib/pricing-rules';
import { moneyToNumber } from '@/lib/money';
import { isShopBookableBy, type ShopViewer } from '@/lib/public-shop-filter';
import type { CheckoutChannel } from '@/lib/app-discount';
import { loadScheduleParts } from '@/services/ShopScheduleService';
import { checkoutDiscountService } from '@/services/CheckoutDiscountService';

type StayShop = {
  id: string;
  pricePerDay: Parameters<typeof moneyToNumber>[0];
  open247: boolean;
  openingTime: string | null;
  closingTime: string | null;
  timezone: string | null;
};

type BagCounts = { bagCountS: number; bagCountM: number; bagCountXl: number };

export type PricedStay = NonNullable<ReturnType<typeof snapStayToShopHours>> & {
  rules: PricingRules;
  totals: ReturnType<typeof computeAuthoritativeCheckoutTotals>;
};

/**
 * Pencereyi dukkanin saatine oturtur ve OTURTULMUS pencereden fiyatlar.
 * Onizleme ve rezervasyon bunu cagirir: ikisi ayri yazilirsa gosterilen ve
 * odenen tutar ayrisir.
 */
export async function priceCheckoutStay(
  shop: StayShop,
  checkInTime: Date,
  checkOutTime: Date,
  counts: BagCounts,
): Promise<{ ok: true; stay: PricedStay } | { ok: false; code: 'SHOP_CLOSED_AT_TIME' | 'INVALID_INPUT' }> {
  const schedule = (
    await loadScheduleParts([shop.id], toDatetimeLocalValueInTimeZone(checkInTime).slice(0, 10))
  ).get(shop.id);
  const snapped = snapStayToShopHours(
    {
      open247: shop.open247,
      openingTime: shop.openingTime,
      closingTime: shop.closingTime,
      timeZone: shop.timezone,
      ...schedule,
    },
    checkInTime,
    checkOutTime,
  );
  if (!snapped) return { ok: false, code: 'SHOP_CLOSED_AT_TIME' };
  const rules = await getPricingRules();
  // Kirpilacak sayi (negatif, kesirli, sinir ustu) fiyatlanmaz.
  if (!bagCountsFitRules(counts, rules.maxBagsPerSlot)) return { ok: false, code: 'INVALID_INPUT' };
  const totals = computeAuthoritativeCheckoutTotals(
    moneyToNumber(shop.pricePerDay),
    counts.bagCountS,
    counts.bagCountM,
    counts.bagCountXl,
    snapped.checkIn,
    snapped.checkOut,
    rules,
  );
  return { ok: true, stay: { ...snapped, rules, totals } };
}

export type CheckoutQuoteInput = BagCounts & {
  shopId: string;
  checkInTime: Date;
  checkOutTime: Date;
  /** Mobil tek alan: kod hem kupon hem davet kodu olarak denenir. */
  code?: string;
  /** Web ayri alanlar: kupon girildiyse davet kodu aday olmaz (rezervasyonla ayni). */
  couponCode?: string;
  referralCode?: string;
  affiliateCode?: string | null;
  guestId?: string | null;
  /** Kum havuzu bayragi; verilmezse ve `guestId` varsa veritabanindan okunur. */
  viewer?: ShopViewer;
  channel?: CheckoutChannel;
};

export type CheckoutQuoteRejection = 'NO_BAGS' | 'SHOP_NOT_FOUND' | 'SHOP_CLOSED_AT_TIME' | 'INVALID_INPUT';

export async function quoteCheckout(input: CheckoutQuoteInput) {
  if (input.bagCountS + input.bagCountM + input.bagCountXl < 1) {
    return { ok: false as const, code: 'NO_BAGS' as CheckoutQuoteRejection };
  }
  const [shop, viewer] = await Promise.all([
    prisma.shop.findUnique({
      where: { id: input.shopId },
      select: {
        id: true,
        pricePerDay: true,
        isActive: true,
        isTest: true,
        isPrelaunch: true,
        open247: true,
        openingTime: true,
        closingTime: true,
        timezone: true,
      },
    }),
    input.viewer !== undefined || !input.guestId
      ? Promise.resolve(input.viewer ?? null)
      : prisma.user.findUnique({ where: { id: input.guestId }, select: { reviewSandbox: true } }),
  ]);
  // Pasif, prelaunch ve (kum havuzu hesabi disinda) test dukkani. Kural `public-shop-filter.ts`te.
  if (!shop || !isShopBookableBy(shop, viewer)) {
    return { ok: false as const, code: 'SHOP_NOT_FOUND' as CheckoutQuoteRejection };
  }
  const priced = await priceCheckoutStay(shop, input.checkInTime, input.checkOutTime, input);
  if (!priced.ok) return { ok: false as const, code: priced.code as CheckoutQuoteRejection };
  const { stay } = priced;
  const subtotal = stay.totals.subtotalBeforeCoupon;
  // Kural (tek indirim, buyuk olan) `CheckoutDiscountService`te; rezervasyon ayni secicidan gecer.
  const discount = await checkoutDiscountService.preview({
    subtotal,
    code: input.code,
    couponCode: input.couponCode,
    referralCode: input.couponCode ? undefined : input.referralCode,
    affiliateCode: input.affiliateCode ?? null,
    guest: { userId: input.guestId ?? undefined },
    channel: input.channel,
  });
  return { ok: true as const, stay, subtotal, discount };
}
