import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * TikTok rezervasyonu ASLA dusurmez ya da bekletmez: olay rezervasyon yazildiktan
 * sonra ates-unut gider. Ag hatasi, asili istek, veritabani hatasi -- hepsinde
 * `createGuestBooking` ayni sonucu hemen dondurur.
 */
const db = vi.hoisted(() => ({
  shop: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  featureFlag: { findMany: vi.fn() },
}));
const createInitialBooking = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({ default: db }));
vi.mock("@/lib/logger", () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/stay-days", () => ({
  snapStayToShopHours: (_s: unknown, checkIn: Date, checkOut: Date) => ({ checkIn, checkOut }),
}));
vi.mock("@/lib/public-shop-filter", () => ({ isShopBookableBy: () => true }));
vi.mock("@/services/ShopScheduleService", () => ({ loadScheduleParts: async () => new Map() }));
vi.mock("@/lib/platform-settings", () => ({ getPricingRules: async () => ({ maxBagsPerSlot: 10 }) }));
vi.mock("@/lib/booking-server-price", () => ({
  bagCountsFitRules: () => true,
  computeAuthoritativeCheckoutTotals: () => ({
    subtotalBeforeCoupon: 240,
    unitPrice: 120,
    insuranceFee: 0,
    bagCountS: 0,
    bagCountM: 2,
    bagCountXl: 0,
  }),
}));
vi.mock("@/services/CheckoutDiscountService", () => ({
  checkoutDiscountService: {
    select: async () => ({
      totalPrice: 240,
      couponDiscountAmount: 0,
      couponCode: null,
      referralDiscountAmount: 0,
      referredByCode: null,
      affiliateCode: null,
      affiliateDiscountAmount: 0,
      appDiscountAmount: 0,
      appDiscountPct: 0,
      couponId: undefined,
    }),
  },
}));
vi.mock("@/services/BookingSourceService", () => ({
  bookingSourceService: { resolvePosterShop: async () => null },
}));
vi.mock("@/services/NotificationService", () => ({
  notificationService: {
    notifyBookingSuccess: vi.fn().mockResolvedValue(undefined),
    notifyPartnerAndAdminsForNewPaidBooking: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("@/services/AnalyticsService", () => ({ analyticsService: { track: vi.fn() } }));
vi.mock("@/services/BookingService", () => ({
  bookingService: { createInitialBooking, findBookingByIdempotencyKey: vi.fn() },
}));

import { createGuestBooking, type GuestCheckoutInput } from "@/services/booking/guest-checkout";
import { invalidateFeatureFlagsCache } from "@/services/FeatureFlagService";

const marketing = {
  consentAt: new Date(),
  tiktokClickId: "CLICK_ID_123",
  tiktokBrowserId: null,
  ip: "203.0.113.5",
  userAgent: "UA/1",
  pageUrl: null,
  referrer: null,
};

function input(overrides: Partial<GuestCheckoutInput> = {}): GuestCheckoutInput {
  return {
    carrier: "web",
    guest: { id: "u1", email: "test@example.com" },
    shopId: "shop-1",
    checkInTime: new Date("2026-12-08T09:00:00Z"),
    checkOutTime: new Date("2026-12-08T18:00:00Z"),
    bagCountS: 0,
    bagCountM: 2,
    bagCountXl: 0,
    locale: "tr",
    posterShopId: null,
    analyticsSessionId: "s1",
    marketing,
    ...overrides,
  };
}

function flag(enabled: boolean) {
  db.featureFlag.findMany.mockResolvedValue([{ key: "tiktok_tracking", enabled, rolloutPct: 100, allowedUserIds: null }]);
}

beforeEach(() => {
  invalidateFeatureFlagsCache();
  vi.stubEnv("TIKTOK_EVENTS_ACCESS_TOKEN", "tok");
  vi.stubEnv("TIKTOK_PIXEL_ID", "CPIXEL123");
  db.shop.findUnique.mockResolvedValue({
    id: "shop-1",
    name: "Dukkan",
    pricePerDay: 120,
    open247: true,
    openingTime: null,
    closingTime: null,
    timezone: "Europe/Istanbul",
    owner: { phone: null },
  });
  db.user.findUnique.mockResolvedValue({ reviewSandbox: false, phone: "5551234567" });
  createInitialBooking.mockResolvedValue({ id: "b1", shopId: "shop-1", guestId: "u1", totalPrice: 240 });
  flag(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("createGuestBooking + TikTok", () => {
  it("TikTok istegi asili kalsa da rezervasyon hemen doner", async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createGuestBooking(input());
    expect(result).toMatchObject({ ok: true, replay: false });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  });

  it("TikTok firlatsa da rezervasyon basarili", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("tiktok_events_api_timeout_after_3000ms"));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createGuestBooking(input());
    expect(result).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  });

  it("bayrak veritabani hatasi rezervasyonu dusurmez; atif yazilmaz", async () => {
    db.featureFlag.findMany.mockRejectedValue(new Error("db down"));
    vi.stubGlobal("fetch", vi.fn());
    const result = await createGuestBooking(input());
    expect(result).toMatchObject({ ok: true });
    expect(createInitialBooking.mock.calls[0][0].marketing).toBeNull();
  });

  it("onay + bayrak: atif kayda yazilir", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
    await createGuestBooking(input());
    expect(createInitialBooking.mock.calls[0][0].marketing).toMatchObject({ tiktokClickId: "CLICK_ID_123" });
  });

  it("bayrak kapaliyken ne atif yazilir ne istek gider", async () => {
    flag(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await createGuestBooking(input());
    expect(createInitialBooking.mock.calls[0][0].marketing).toBeNull();
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
