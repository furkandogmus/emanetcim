"use server";

import { asImpersonationRead } from "@/lib/impersonation-read-scope";
import { cookies } from "next/headers";
import { z } from "zod";
import { actionSession } from "@/lib/action-auth";
import { getClientIp } from "@/lib/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { AFFILIATE_COOKIE } from "@/services/AffiliateService";
import { quoteCheckout } from "@/services/booking/checkout-quote";

const previewSchema = z.object({
  shopId: z.string().uuid(),
  bagCountS: z.number().int().min(0).max(20),
  bagCountM: z.number().int().min(0).max(20),
  bagCountXl: z.number().int().min(0).max(20),
  checkInTime: z.date(),
  checkOutTime: z.date(),
  couponCode: z.string().trim().max(64).optional(),
  referralCode: z.string().trim().max(32).optional(),
});

export type CheckoutPreview =
  | {
      ok: true;
      subtotal: number;
      total: number;
      discount: { kind: "coupon" | "referral" | "affiliate"; code: string; amount: number } | null;
      codeStatus: string | null;
      minPrice: number | null;
      affiliatePct: number | null;
    }
  | { ok: false; error: string };

/**
 * Web odeme ekraninin sunucu fiyati: mobil `checkout/quote` ile ayni govde
 * (`quoteCheckout`). Ekranda gosterilen toplam bu; rezervasyon `expectedTotal`
 * olarak geri gonderir ve sunucu farkli hesaplarsa yazmaz.
 */
async function previewCheckoutActionImpl(input: unknown): Promise<CheckoutPreview> {
  const parsed = previewSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Errors.invalidData" };
  const d = parsed.data;
  const session = await actionSession();
  const userId = session?.user?.id ?? null;
  // Kupon kodu tahminine karsi; her sepet degisikligi bir onizleme oldugu icin mobilden genis.
  const key = userId ? `checkout_preview:user:${userId}` : `checkout_preview:ip:${await getClientIp()}`;
  if (!(await rateLimit(key, 120, 10 * 60_000))) return { ok: false, error: "Errors.tooManyRequests" };

  const q = await quoteCheckout({
    ...d,
    couponCode: d.couponCode || undefined,
    referralCode: d.referralCode || undefined,
    // Araci kodu `/r/<kod>` cerezinden; rezervasyon da ayni cerezi okur.
    affiliateCode: (await cookies()).get(AFFILIATE_COOKIE)?.value ?? null,
    guestId: userId,
  });
  if (!q.ok) {
    return {
      ok: false,
      error:
        q.code === "SHOP_CLOSED_AT_TIME"
          ? "Errors.shopClosedOnDate"
          : q.code === "SHOP_NOT_FOUND"
            ? "Errors.shopNotFound"
            : "Errors.invalidData",
    };
  }
  const aff = q.discount.affiliate;
  return {
    ok: true,
    subtotal: q.subtotal,
    total: q.discount.total,
    discount: q.discount.discount,
    codeStatus: q.discount.codeStatus,
    minPrice: q.discount.minPrice,
    affiliatePct: aff && aff.status === "applied" ? aff.ratePct : null,
  };
}

/** Goruntuleme oturumunda da hedefin gozuyle calisan salt okuma action'i. */
export async function previewCheckoutAction(...args: Parameters<typeof previewCheckoutActionImpl>) {
  return asImpersonationRead(() => previewCheckoutActionImpl(...args));
}
