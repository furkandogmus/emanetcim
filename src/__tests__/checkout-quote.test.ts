import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Web ve mobil odeme onizlemesinin tek govdesi (`quoteCheckout`, 2026-12-08).
 * Onizleme rezervasyonla AYNI oturtma ve fiyattan gecer; web kuponu ayri alan
 * oldugu icin kupon girilince davet kodu aday olmaz (rezervasyondaki kural).
 */
const m = vi.hoisted(() => ({
  shop: vi.fn(),
  user: vi.fn(),
  preview: vi.fn(),
  rate: vi.fn(),
  session: vi.fn(),
  cookie: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ default: { shop: { findUnique: m.shop }, user: { findUnique: m.user } } }));
vi.mock("@/services/ShopScheduleService", () => ({ loadScheduleParts: vi.fn().mockResolvedValue(new Map()) }));
vi.mock("@/lib/platform-settings", () => ({
  getPricingRules: vi.fn().mockResolvedValue({ maxBagsPerSlot: 10 }),
}));
vi.mock("@/lib/booking-server-price", () => ({
  bagCountsFitRules: (c: { bagCountM: number }, max: number) => c.bagCountM <= max,
  computeAuthoritativeCheckoutTotals: () => ({ subtotalBeforeCoupon: 300, stayDays: 1, insuranceFee: 0 }),
}));
vi.mock("@/services/CheckoutDiscountService", () => ({ checkoutDiscountService: { preview: m.preview } }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: m.rate }));
vi.mock("@/lib/action-auth", () => ({ actionSession: () => m.session() }));
vi.mock("@/lib/client-ip", () => ({ getClientIp: vi.fn().mockResolvedValue("203.0.113.7") }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ get: m.cookie })) }));

import { quoteCheckout } from "@/services/booking/checkout-quote";
import { previewCheckoutAction } from "@/actions/checkout-quote";

const SHOP = {
  id: "11111111-1111-4111-8111-111111111111",
  pricePerDay: 100,
  isActive: true,
  isTest: false,
  isPrelaunch: false,
  open247: true,
  openingTime: null,
  closingTime: null,
  timezone: "Europe/Istanbul",
};
const BASE = {
  shopId: SHOP.id,
  checkInTime: new Date("2030-01-01T10:00:00Z"),
  checkOutTime: new Date("2030-01-01T18:00:00Z"),
  bagCountS: 0,
  bagCountM: 1,
  bagCountXl: 0,
};
const Q = {
  total: 270,
  appDiscount: null,
  discount: { kind: "coupon", code: "YAZ10", amount: 30 },
  codeStatus: "applied",
  minPrice: null,
  affiliate: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.shop.mockResolvedValue(SHOP);
  m.user.mockResolvedValue({ reviewSandbox: false });
  m.preview.mockResolvedValue(Q);
  m.rate.mockResolvedValue(true);
  m.session.mockResolvedValue({ user: { id: "guest-1" } });
  m.cookie.mockReturnValue(undefined);
});

describe("quoteCheckout", () => {
  it("kupon girildiyse davet kodu indirim secicisine gitmez", async () => {
    const q = await quoteCheckout({ ...BASE, couponCode: "YAZ10", referralCode: "ABCD2345", guestId: "guest-1" });
    expect(q).toMatchObject({ ok: true, subtotal: 300 });
    expect(m.preview).toHaveBeenCalledWith(
      expect.objectContaining({ subtotal: 300, couponCode: "YAZ10", referralCode: undefined, guest: { userId: "guest-1" } }),
    );
  });

  it("valizsiz, sinir ustu ve kapali dukkan fiyatlanmaz", async () => {
    expect(await quoteCheckout({ ...BASE, bagCountM: 0 })).toEqual({ ok: false, code: "NO_BAGS" });
    expect(await quoteCheckout({ ...BASE, bagCountM: 11 })).toEqual({ ok: false, code: "INVALID_INPUT" });
    m.shop.mockResolvedValue({ ...SHOP, isActive: false });
    expect(await quoteCheckout(BASE)).toEqual({ ok: false, code: "SHOP_NOT_FOUND" });
    expect(m.preview).not.toHaveBeenCalled();
  });

  it("test dukkanini yalniz kum havuzu hesabi fiyatlar (bayrak veritabanindan)", async () => {
    m.shop.mockResolvedValue({ ...SHOP, isTest: true });
    expect(await quoteCheckout({ ...BASE, guestId: "guest-1" })).toEqual({ ok: false, code: "SHOP_NOT_FOUND" });
    m.user.mockResolvedValue({ reviewSandbox: true });
    expect((await quoteCheckout({ ...BASE, guestId: "guest-1" })).ok).toBe(true);
  });
});

describe("previewCheckoutAction (web)", () => {
  it("araci cerezi servise gider; kupon satiri ve toplam sunucudan", async () => {
    m.cookie.mockImplementation((k: string) => (k === "bp_aff" ? { value: "AHMET-EV" } : undefined));
    const r = await previewCheckoutAction({ ...BASE, couponCode: "YAZ10" });
    expect(r).toEqual({
      ok: true,
      subtotal: 300,
      total: 270,
      discount: { kind: "coupon", code: "YAZ10", amount: 30 },
      codeStatus: "applied",
      minPrice: null,
      affiliatePct: null,
    });
    expect(m.preview).toHaveBeenCalledWith(expect.objectContaining({ affiliateCode: "AHMET-EV" }));
    expect(m.rate).toHaveBeenCalledWith("checkout_preview:user:guest-1", 120, 600_000);
  });

  it("girissiz misafir IP ile sinirlanir; sinir asilinca fiyat verilmez", async () => {
    m.session.mockResolvedValue(null);
    m.rate.mockResolvedValue(false);
    expect(await previewCheckoutAction(BASE)).toEqual({ ok: false, error: "Errors.tooManyRequests" });
    expect(m.rate).toHaveBeenCalledWith("checkout_preview:ip:203.0.113.7", 120, 600_000);
    expect(m.preview).not.toHaveBeenCalled();
  });

  it("gecersiz govde: fiyat yok", async () => {
    expect(await previewCheckoutAction({ ...BASE, shopId: "x" })).toEqual({ ok: false, error: "Errors.invalidData" });
  });
});
