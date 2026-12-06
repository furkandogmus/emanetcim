/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Deep Audit Fix Verification Tests
 * Tests for all 5 bugs found during the deep system audit.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ==================== MOCKS ====================

const { mockPrisma, mockAuth, mockBookingService, mockSealService } = vi.hoisted(() => {
  return {
    mockPrisma: {
      shop: { findUnique: vi.fn() },
      shopMember: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
      booking: {
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      coupon: {
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      review: { create: vi.fn() },
      user: { findUnique: vi.fn() },
      $transaction: vi.fn((fn: any) => {
        if (typeof fn === "function") return fn(mockPrisma);
        return Promise.all(fn);
      }),
    },
    mockAuth: vi.fn(),
    mockBookingService: {
      createInitialBooking: vi.fn(),
      getBookingDetails: vi.fn(),
      cancelBooking: vi.fn(),
      approveBooking: vi.fn(),
      rejectBooking: vi.fn(),
      checkIn: vi.fn(),
      checkOut: vi.fn(),
      modifyBooking: vi.fn(),
    },
    mockSealService: {
      getNextAvailableSeals: vi.fn(),
      markSealAsFaulty: vi.fn(),
    },
  };
});

vi.mock("@/auth", () => ({ auth: mockAuth }));
vi.mock("@/lib/db", () => ({ default: mockPrisma }));
vi.mock("@/services/BookingService", () => ({
  bookingService: mockBookingService,
  BookingCapacityExceededError: class extends Error { name = "BookingCapacityExceededError"; },
}));
vi.mock("@/services/SealService", () => ({ sealService: mockSealService }));
vi.mock("@/services/NotificationService", () => ({
  notificationService: {
    notifyPartnerAndAdminsForNewPaidBooking: vi.fn().mockResolvedValue(true),
    notifyBookingCancelled: vi.fn().mockResolvedValue(true),
    notifyBookingApproved: vi.fn().mockResolvedValue(true),
    notifyCheckIn: vi.fn().mockResolvedValue(true),
    notifyCheckOut: vi.fn().mockResolvedValue(true),
  },
}));
vi.mock("@/lib/revalidate-locales", () => ({ revalidatePathAllLocales: vi.fn() }));
vi.mock("@/lib/qr-token", () => ({
  verifyQrToken: vi.fn().mockResolvedValue(null),
  createQrToken: vi.fn().mockResolvedValue("token"),
}));
vi.mock("@/lib/platform-settings", () => ({
  getPricingRules: vi.fn().mockResolvedValue({
    maxStayDays: 30,
    maxBagsPerSlot: 50,
    insuranceFeeTry: 15,
    earlyRefundRatio: 0.9,
    cancelFixedFeeTry: 20,
    defaultShopCapacity: 10,
    defaultPricePerDay: 50,
    bagMultipliers: { S: 0.8, M: 1.0, XL: 1.5 },
    platformHolidayDates: [],
  }),
}));
vi.mock("@/lib/money", () => ({ moneyToNumber: (v: any) => Number(v) || 0 }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn().mockResolvedValue(true) }));
vi.mock("next/headers", () => ({
  headers: vi.fn().mockResolvedValue({
    get: () => "127.0.0.1",
  }),
  cookies: vi.fn().mockResolvedValue({ get: () => undefined }),
}));
vi.mock("next-intl/server", () => ({
  getLocale: vi.fn().mockResolvedValue("tr"),
}));
vi.mock("@/services/ReviewService", () => ({
  reviewService: { addReview: vi.fn().mockResolvedValue({ id: "r1" }) },
}));

// ==================== TESTS ====================

describe("Audit Fix #1: Coupon usedCount Increment", () => {
  beforeEach(() => vi.clearAllMocks());

  /*
    2026-12-06: hak artik rezervasyon transaction'inda aliniyor
    (`claimCouponWithinTx`); ayri `updateMany` + `catch`te geri verme kalkti.
    Carrier akisi `mobile-checkout-idempotency.test.ts`, gercek Postgres yarisi
    `booking-concurrency.integration.test.ts`.
  */
  it("transaction icinde kota kosuluyla tek ifadede artirir", async () => {
    const { claimCouponWithinTx } = await vi.importActual<typeof import("@/services/CouponService")>(
      "@/services/CouponService",
    );
    const tx = { $executeRaw: vi.fn().mockResolvedValue(1) };
    await claimCouponWithinTx(tx as any, "coupon-1");
    const sql = (tx.$executeRaw.mock.calls[0][0] as string[]).join("?");
    expect(sql).toMatch(/"usedCount" = "usedCount" \+ 1/);
    expect(sql).toMatch(/"maxUses" IS NULL OR "usedCount" < "maxUses"/);
    expect(sql).toMatch(/"isActive" = true/);
  });

  it("kota yarisi kaybedilirse (0 satir) firlatir: rezervasyon da yazilmaz (BULGU 9.1)", async () => {
    const { claimCouponWithinTx, CouponUnavailableError } = await vi.importActual<
      typeof import("@/services/CouponService")
    >("@/services/CouponService");
    const tx = { $executeRaw: vi.fn().mockResolvedValue(0) };
    await expect(claimCouponWithinTx(tx as any, "coupon-1")).rejects.toBeInstanceOf(CouponUnavailableError);
  });

  it("hazirlik kotasi dolmus kuponu secmez", async () => {
    const { prepareCouponClaim } = await vi.importActual<typeof import("@/services/CouponService")>(
      "@/services/CouponService",
    );
    const coupon = {
      id: "coupon-1", code: "TEST10", isActive: true, expiresAt: null,
      maxUses: 1, usedCount: 1, isPercent: false, discount: 10, minPrice: null,
    };
    mockPrisma.coupon.findUnique.mockResolvedValue(coupon);
    expect(await prepareCouponClaim("test10", 50)).toEqual({ ok: false });
    mockPrisma.coupon.findUnique.mockResolvedValue({ ...coupon, usedCount: 0 });
    expect(await prepareCouponClaim("test10", 50)).toEqual({
      ok: true,
      claimed: { couponId: "coupon-1", totalPrice: 40, code: "TEST10", discountAmount: 10 },
    });
    // Hazirlik yazmaz.
    expect(mockPrisma.coupon.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.coupon.update).not.toHaveBeenCalled();
  });
});

describe("Audit Fix #2: rejectBookingAction Status Guard", () => {
  beforeEach(() => vi.clearAllMocks());

  /**
   * Durum korumasi 2026-08-25'te SERVISE tasindi
   * (`src/services/booking/partner-review.ts`): ayni kural web action'inda ve
   * mobil ucta iki kez yaziliydi ve mobil kopya iadeyi/slot temizligini
   * atliyordu. Kuralin KENDISI artik `PartnerReview.test.ts`'te sinaniyor;
   * burada action'in ham prisma yazmadigi ve sonucu dogru cevirdigi kaliyor.
   */
  it("durum çakışmasını kullanıcıya çeviri anahtarı olarak döner", async () => {
    mockAuth.mockResolvedValue({ user: { id: "owner-1", role: "PARTNER" } });
    mockBookingService.rejectBooking.mockResolvedValue({ ok: false, code: "INVALID_STATUS" });

    const { rejectBookingAction } = await import("@/actions/partner");
    const result = await rejectBookingAction("b1");

    expect(result.success).toBe(false);
    expect(result.error).toBe("Errors.bookingStateConflict");
    expect(mockPrisma.booking.update).not.toHaveBeenCalled();
    expect(mockPrisma.booking.updateMany).not.toHaveBeenCalled();
  });

  it("reddi ham prisma yerine servise devreder", async () => {
    mockAuth.mockResolvedValue({ user: { id: "owner-1", role: "PARTNER" } });
    mockBookingService.rejectBooking.mockResolvedValue({ ok: true });

    const { rejectBookingAction } = await import("@/actions/partner");
    const result = await rejectBookingAction("b2");

    expect(result.success).toBe(true);
    expect(mockBookingService.rejectBooking).toHaveBeenCalledWith(
      "b2",
      { id: "owner-1", role: "PARTNER" },
      expect.objectContaining({ locale: expect.any(String) }),
    );
    expect(mockPrisma.booking.update).not.toHaveBeenCalled();
  });
});

describe("Audit Fix #3: Zero-Bag Booking Prevention", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should reject booking with all bag counts = 0", async () => {
    mockAuth.mockResolvedValue({ user: { id: "guest-1", role: "GUEST" } });
    mockPrisma.shop.findUnique.mockResolvedValue({
      id: "shop-1",
      isActive: true,
      pricePerDay: 50,
      owner: { phone: "555" },
    });

    const { createBookingAction } = await import("@/actions/booking");
    const checkIn = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const checkOut = new Date(Date.now() + 48 * 60 * 60 * 1000);

    const result = await createBookingAction({
      shopId: "shop-1",
      bagCountS: 0,
      bagCountM: 0,
      bagCountXl: 0,
      unitPrice: 50,
      totalPrice: 0,
      checkInTime: checkIn,
      checkOutTime: checkOut,
    });

    expect(result.success).toBe(false);
    expect(mockBookingService.createInitialBooking).not.toHaveBeenCalled();
  });
});

describe("Audit Fix #4: Seal Action Ownership Check", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should block partner from accessing another shop's seals", async () => {
    mockAuth.mockResolvedValue({ user: { id: "owner-A", role: "PARTNER" } });
    mockPrisma.shop.findUnique.mockResolvedValue({
      ownerId: "owner-B", // Different owner
    });

    const { getNextAvailableSealsAction } = await import("@/actions/partner");
    const result = await getNextAvailableSealsAction("shop-B", 5);

    expect(result.success).toBe(false);
    expect(result.error).toBe("Errors.unauthorized");
    expect(mockSealService.getNextAvailableSeals).not.toHaveBeenCalled();
  });

  it("should allow partner to access own shop's seals", async () => {
    mockAuth.mockResolvedValue({ user: { id: "owner-A", role: "PARTNER" } });
    mockPrisma.shop.findUnique.mockResolvedValue({
      ownerId: "owner-A", // Same owner
    });
    mockSealService.getNextAvailableSeals.mockResolvedValue([
      { serialNumber: 1001 },
    ]);

    const { getNextAvailableSealsAction } = await import("@/actions/partner");
    const result = await getNextAvailableSealsAction("shop-A", 1);

    expect(result.success).toBe(true);
  });
});

describe("Audit Fix #5: Review Rating Integer Check", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should reject fractional rating (3.7)", async () => {
    mockAuth.mockResolvedValue({ user: { id: "guest-1" } });

    const { addReviewAction } = await import("@/actions/review");
    const result = await addReviewAction({
      bookingId: "b1",
      guestId: "guest-1",
      shopId: "s1",
      rating: 3.7,
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe("Errors.invalidData");
  });

  it("should accept valid integer rating (4)", async () => {
    mockAuth.mockResolvedValue({ user: { id: "guest-1" } });
    mockPrisma.booking.findUnique.mockResolvedValue({
      id: "b1",
      guestId: "guest-1",
      status: "CHECKED_OUT",
    });

    const { addReviewAction } = await import("@/actions/review");
    const result = await addReviewAction({
      bookingId: "b1",
      guestId: "guest-1",
      shopId: "s1",
      rating: 4,
    });

    expect(result.success).toBe(true);
  });

  it("ignores client-supplied shopId and reviews the booking's real shop", async () => {
    // bkz. 2026-08-23 kod taramasi (docs/KOD_TARAMA_2026-08-23.md, git gecmisinde), BULGU 10.1: istemci `shopId`'yi başka bir
    // dükkana ayarlayıp o dükkana sahte yorum bırakabiliyordu.
    mockAuth.mockResolvedValue({ user: { id: "guest-1" } });
    mockPrisma.booking.findUnique.mockResolvedValue({
      id: "b1",
      guestId: "guest-1",
      shopId: "real-shop",
      status: "CHECKED_OUT",
    });
    const { reviewService } = await import("@/services/ReviewService");

    const { addReviewAction } = await import("@/actions/review");
    const result = await addReviewAction({
      bookingId: "b1",
      guestId: "guest-1",
      shopId: "attacker-controlled-shop",
      rating: 1,
    });

    expect(result.success).toBe(true);
    expect(reviewService.addReview).toHaveBeenCalledWith(
      expect.objectContaining({ shopId: "real-shop" }),
    );
  });
});
