/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Bayat `APPROVED` check-in'i kapasiteye geri sokar (BACKLOG §2, 2026-12-08).
 * Dolu dukkanda onaysiz istek TAHSILATTAN ONCE reddedilir; esnaf onayiyla gecer
 * ve asim olaya + denetim kaydina yazilir. Gercek kilit sirasi
 * `capacity-reentry.integration.test.ts`te.
 */

const m = vi.hoisted(() => {
  const tx = {
    booking: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
  };
  return {
    tx,
    record: vi.fn().mockResolvedValue(undefined),
    audit: vi.fn(),
    reentry: vi.fn(),
    pay: {
      capabilities: { capturesOnline: false },
      hasCapturedPayment: vi.fn().mockResolvedValue(false),
      openIntent: vi.fn().mockResolvedValue({ ok: true, value: {} }),
      markCaptured: vi.fn().mockResolvedValue({ ok: true, value: { transactionId: null } }),
    },
    prisma: {
      booking: { findUnique: vi.fn() },
      shopMember: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ default: m.prisma }));
vi.mock("@/lib/shop-schedule", () => ({ isOpenForHandover: () => true }));
vi.mock("@/services/ShopScheduleService", () => ({ loadScheduleParts: vi.fn().mockResolvedValue(new Map()) }));
vi.mock("@/lib/platform-settings", () => ({
  getPricingRules: vi.fn().mockResolvedValue({ checkInGraceMin: 30, requireSealsOnCheckIn: false }),
}));
vi.mock("@/services/SealService", () => ({ sealService: { assertCheckInSealsUsable: vi.fn(), applyCheckInWithinTx: vi.fn() } }));
vi.mock("@/services/PaymentService", () => ({ paymentService: m.pay }));
vi.mock("@/services/BookingEventService", () => ({ bookingEventService: { record: m.record } }));
vi.mock("@/lib/audit-log", () => ({ writeAuditLog: m.audit }));
vi.mock("@/services/booking/capacity-reentry", () => ({ checkCapacityReentryTx: m.reentry }));

import { checkIn } from "@/services/booking/check-in";

const OWNER = { id: "owner-1", role: "PARTNER" as const };
const STAFF = { id: "staff-1", role: "GUEST" as const };
const FULL = { ok: false, message: "dolu" };
const stale = (status = "APPROVED") => ({
  id: "b1",
  status,
  shopId: "s1",
  checkInTime: new Date(Date.now() - 48 * 3600_000),
  checkOutTime: new Date(Date.now() + 24 * 3600_000),
  bagCountS: 0,
  bagCountM: 1,
  bagCountXl: 0,
  totalPrice: 100,
  bookingRowVersion: 0,
  shop: { id: "s1", ownerId: OWNER.id, open247: true, openingTime: null, closingTime: null, timezone: "Europe/Istanbul" },
  seals: [],
});

describe("bayat check-in ve kapasite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.prisma.booking.findUnique.mockResolvedValue(stale() as any);
    m.tx.booking.updateMany.mockResolvedValue({ count: 1 });
    m.reentry.mockResolvedValue({ ok: true, checked: true });
  });

  it("dolu dukkanda onaysiz: CAPACITY_FULL, tahsilat ve yazim yok", async () => {
    m.reentry.mockResolvedValue(FULL);
    const res = await checkIn("b1", undefined, OWNER, { notifyGuest: false });
    expect(res).toMatchObject({ ok: false, code: "CAPACITY_FULL" });
    expect(m.pay.openIntent).not.toHaveBeenCalled();
    expect(m.pay.markCaptured).not.toHaveBeenCalled();
    expect(m.tx.booking.updateMany).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("onayla teslim alinir: olay over_capacity, denetim kaydi, tahsilat onayli", async () => {
    m.reentry.mockResolvedValue(FULL);
    const res = await checkIn("b1", undefined, OWNER, { notifyGuest: false, overCapacity: true });
    expect(res).toEqual({ ok: true });
    expect(m.pay.markCaptured).toHaveBeenCalledWith(expect.objectContaining({ capacityOverride: true }));
    expect(m.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: "CHECKED_IN", metadata: { previousStatus: "APPROVED", over_capacity: true } }),
    );
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "booking.checkin_over_capacity", entityId: "b1", actorUserId: OWNER.id }),
    );
  });

  it("calisan da onay verebilir (valiz tezgahta; saat onayindan farkli)", async () => {
    m.prisma.shopMember.findUnique.mockResolvedValueOnce({ id: "m1" });
    m.reentry.mockResolvedValue(FULL);
    const res = await checkIn("b1", undefined, STAFF, { notifyGuest: false, overCapacity: true });
    expect(res).toEqual({ ok: true });
  });

  it("on kontrol gecer ama kilitli kontrol doluysa (yaris) onaysiz istek yazilmaz", async () => {
    m.reentry.mockResolvedValueOnce({ ok: true, checked: true }).mockResolvedValueOnce(FULL);
    const res = await checkIn("b1", undefined, OWNER, { notifyGuest: false });
    expect(res).toMatchObject({ ok: false, code: "CAPACITY_FULL" });
    expect(m.tx.booking.updateMany).not.toHaveBeenCalled();
  });

  it("yer varsa olaya bayrak yazilmaz", async () => {
    const res = await checkIn("b1", undefined, OWNER, { notifyGuest: false });
    expect(res).toEqual({ ok: true });
    expect(m.record).toHaveBeenCalledWith(expect.objectContaining({ metadata: { previousStatus: "APPROVED" } }));
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("taze ya da odenmis rezervasyonda kapasite hic sorulmaz", async () => {
    m.prisma.booking.findUnique.mockResolvedValue({ ...stale("PAID") } as any);
    m.pay.hasCapturedPayment.mockResolvedValueOnce(true);
    expect(await checkIn("b1", undefined, OWNER, { notifyGuest: false })).toEqual({ ok: true });
    m.prisma.booking.findUnique.mockResolvedValue({ ...stale(), checkInTime: new Date() } as any);
    expect(await checkIn("b1", undefined, OWNER, { notifyGuest: false })).toEqual({ ok: true });
    expect(m.reentry).not.toHaveBeenCalled();
  });
});
