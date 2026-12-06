/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { BookingService } from "../services/BookingService";

/**
 * Rezervasyon kapasitesi: TEK muhasebe, ortusen `Booking` satirlari.
 *
 * P1-2'de iki yol iki ayri dogruluk kullaniyordu (slot yolu `ReservationSlot`
 * sayiyordu, prod'da bos). Slot yolu 2026-12-06'da kaldirildi; el yapimi bir
 * istek `slotIds` gonderse de ayni kapidan gecer ve istenen pencere yazilir.
 */

const { mockTx, mockPrisma } = vi.hoisted(() => {
  const mockTx = {
    shop: { findUnique: vi.fn() },
    booking: {
      create: vi.fn().mockResolvedValue({ id: "new-booking" }),
      update: vi.fn().mockResolvedValue({ id: "new-booking" }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    $executeRaw: vi.fn().mockResolvedValue(0),
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
  };
  return {
    mockTx,
    mockPrisma: {
      $transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<any>) => fn(mockTx)),
      ...mockTx,
    },
  };
});

vi.mock("@/lib/db", () => ({ default: mockPrisma }));
vi.mock("@/services/ShopScheduleService", () => ({
  findClosedStayDay: vi.fn().mockResolvedValue(null),
  isClosedAtStayTimes: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/platform-settings", () => ({
  getPricingRules: vi.fn().mockResolvedValue({
    maxStayDays: 30,
    maxBagsPerSlot: 50,
    insuranceFeeTry: 0,
    earlyRefundRatio: 1,
    cancelFixedFeeTry: 0,
    latePickupFeeTry: 0,
    latePickupGraceMin: 15,
    defaultShopCapacity: 10,
    defaultPricePerDay: 50,
    bagMultipliers: { S: 0.8, M: 1, XL: 1.5 },
    platformHolidayDates: [],
  }),
  getPricingRulesCached: vi.fn(),
}));
vi.mock("@/lib/qr-token", () => ({
  createQrToken: vi.fn().mockResolvedValue("token"),
  verifyQrToken: vi.fn(),
}));
vi.mock("@/services/SealService", () => ({ sealService: {} }));

const IN = new Date(Date.now() + 3 * 60 * 60 * 1000);
const OUT = new Date(Date.now() + 9 * 60 * 60 * 1000);

function input(bags: number, slotIds?: string[]) {
  return {
    // Oturumlu misafir: yeni rezervasyon hesap ister (`LOGIN_REQUIRED`), bu test kapasiteyi olcer.
    guestId: "guest-1",
    shopId: "shop-1",
    totalPrice: 100,
    bagCountS: 0,
    bagCountM: bags,
    bagCountXl: 0,
    checkInTime: IN,
    checkOutTime: OUT,
    ...(slotIds ? { slotIds } : {}),
  };
}

/** Dükkanda `bags` valizlik yer kaplayan, legacy yolla yapılmış bir rezervasyon. */
function legacyBooking(bags: number) {
  return { bagCountS: 0, bagCountM: bags, bagCountXl: 0 };
}

describe("kapasite: fiziksel sınır", () => {
  const service = new BookingService();

  beforeEach(() => {
    vi.clearAllMocks();
    mockTx.shop.findUnique.mockResolvedValue({
      id: "shop-1",
      capacity: 10,
      pricePerDay: 50,
      pricePerHour: 10,
    });
    mockTx.booking.findMany.mockResolvedValue([]);
    mockTx.booking.create.mockResolvedValue({ id: "new-booking" });
    mockTx.booking.update.mockResolvedValue({ id: "new-booking" });
  });

  it("dükkan kapasitesini aşmaya izin vermez", async () => {
    mockTx.booking.findMany.mockResolvedValue([legacyBooking(8)]);
    await expect(service.createInitialBooking(input(5) as any)).rejects.toThrow(/kapasite/i);
    expect(mockTx.booking.create).not.toHaveBeenCalled();
  });

  it("tam kapasitede kabul edilir, bir fazlasında reddedilir", async () => {
    mockTx.booking.findMany.mockResolvedValue([legacyBooking(7)]);
    await expect(service.createInitialBooking(input(3) as any)).resolves.toBeTruthy();
    mockTx.booking.findMany.mockResolvedValue([legacyBooking(7)]);
    await expect(service.createInitialBooking(input(4) as any)).rejects.toThrow(/kapasite/i);
  });

  it("el yapimi `slotIds` ayni kapidan gecer, istenen pencere sorgulanir ve yazilir", async () => {
    mockTx.booking.findMany.mockResolvedValue([legacyBooking(8)]);
    await expect(service.createInitialBooking(input(5, ["slot-1"]) as any)).rejects.toThrow(/kapasite/i);

    mockTx.booking.findMany.mockResolvedValue([]);
    await service.createInitialBooking(input(2, ["slot-1"]) as any);
    const capacityQuery = mockTx.booking.findMany.mock.calls.at(-1)![0];
    const and = capacityQuery.where.AND;
    expect(and).toContainEqual({ checkInTime: { lt: OUT } });
    const overlap = and.find((c: { OR?: unknown[] }) => Array.isArray(c.OR));
    expect(overlap.OR).toContainEqual({ checkOutTime: { gt: IN } });
    const created = mockTx.booking.create.mock.calls.at(-1)![0].data;
    expect(created).toMatchObject({ checkInTime: IN, checkOutTime: OUT });
    expect(created).not.toHaveProperty("reservationSlots");
  });
});
