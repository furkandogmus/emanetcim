import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Teslim alma / teslim etme: alici, denetim izi ve yetki SERVISTE (2026-12-06).
 *
 * Bulgular: (1) mobil uclar rezervasyonu `guest` iliskisi olmadan seciyordu, hesapli
 * misafir e-posta almiyordu; (2) web check-out aktor gecmiyordu, `CHECKED_OUT`
 * olayi `actorId: null` yaziliyordu; (3) dukkan yetkisi cagirandaydi. Burada gercek
 * uclar ve gercek servisler kosar; yalnizca veritabani, bildirim ve odeme sahte.
 */

const m = vi.hoisted(() => {
  const row = {
    id: "b1",
    status: "PAID",
    shopId: "s1",
    guestId: "guest-1",
    // Hesapli misafir: `guestEmail` YALNIZCA walk-in'de dolu.
    guestEmail: null as string | null,
    guest: { email: "uye@ornek.com" } as { email: string | null } | null,
    locale: "de",
    bagCountS: 1,
    bagCountM: 0,
    bagCountXl: 0,
    totalPrice: 100,
    bookingRowVersion: 0,
    checkOutTime: new Date(Date.now() + 3600_000),
    affiliateId: null,
    shop: {
      id: "s1",
      ownerId: "owner-1",
      open247: true,
      openingTime: "09:00",
      closingTime: "20:00",
      timezone: "Europe/Istanbul",
    },
    seals: [],
  };
  const tx = { booking: { updateMany: vi.fn() }, $executeRaw: vi.fn().mockResolvedValue(1) };
  return {
    row,
    tx,
    findUnique: vi.fn(),
    shopMember: vi.fn(),
    record: vi.fn(),
    notify: { notifyCheckIn: vi.fn(), notifyCheckOut: vi.fn(), pushGuestOnly: vi.fn() },
    requireMobileUser: vi.fn(),
    assertUser: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({
  default: {
    booking: { findUnique: m.findUnique },
    shopMember: { findUnique: m.shopMember },
    $transaction: async (f: (t: unknown) => unknown) => f(m.tx),
  },
}));
vi.mock("@/lib/logger", () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/platform-settings", () => ({
  getPricingRules: vi.fn(async () => ({
    checkInGraceMin: 30,
    requireSealsOnCheckIn: false,
    latePickupGraceMin: 15,
    latePickupFeeTry: 0,
  })),
}));
vi.mock("@/lib/shop-schedule", () => ({ isOpenForHandover: () => true }));
vi.mock("@/services/ShopScheduleService", () => ({ loadScheduleParts: vi.fn(async () => new Map()) }));
vi.mock("@/services/PaymentService", () => ({
  paymentService: { capabilities: { capturesOnline: false }, hasCapturedPayment: vi.fn(async () => true) },
}));
vi.mock("@/services/PricingService", () => ({ pricingService: { calculateEarlyRefund: () => 0 } }));
vi.mock("@/services/SealService", () => ({
  sealService: {
    assertCheckInSealsUsable: vi.fn(),
    applyCheckInWithinTx: vi.fn(),
    applyCheckOutReturnSealsWithinTx: vi.fn(),
    uploadSealPhoto: vi.fn(),
  },
}));
vi.mock("@/services/AffiliateService", () => ({ affiliateService: { recordCommissionWithinTx: vi.fn() } }));
vi.mock("@/services/BookingEventService", () => ({ bookingEventService: { record: m.record } }));
vi.mock("@/services/NotificationService", () => ({ notificationService: m.notify }));
vi.mock("@/lib/mobile-auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/mobile-auth")>()),
  requireMobileUser: m.requireMobileUser,
}));
vi.mock("@/lib/action-auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/action-auth")>()),
  assertUser: m.assertUser,
}));
vi.mock("@/lib/qr-token", () => ({ verifyQrToken: vi.fn(async () => null) }));
vi.mock("@/lib/revalidate-locales", () => ({ revalidatePathAllLocales: vi.fn() }));

import { POST as mobileCheckIn } from "@/app/api/mobile/bookings/[id]/check-in/route";
import { POST as mobileCheckOut } from "@/app/api/mobile/bookings/[id]/check-out/route";
import { checkInAction, checkOutAction } from "@/actions/partner";
import { checkIn } from "@/services/booking/check-in";
import { checkOut } from "@/services/booking/check-out";

const OWNER = { id: "owner-1", role: "PARTNER" as const };
const STRANGER = { id: "other-1", role: "PARTNER" as const };
const params = { params: Promise.resolve({ id: "b1" }) };
const post = (path: string, body: unknown = {}) =>
  new NextRequest(`https://bagajpark.com/api/mobile${path}`, { method: "POST", body: JSON.stringify(body) });

/** Sorgu `guest` iliskisini secmediyse sahte DB de vermez: gercek Prisma gibi davranir. */
function bookingFor(status: string) {
  return async (args: { include?: Record<string, unknown>; select?: Record<string, unknown> }) => {
    const wantsGuest = Boolean(args.include?.guest ?? args.select?.guest);
    const { guest, ...rest } = { ...m.row, status };
    return wantsGuest ? { ...rest, guest } : rest;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.row.guestEmail = null;
  m.row.guest = { email: "uye@ornek.com" };
  m.tx.booking.updateMany.mockResolvedValue({ count: 1 });
  m.shopMember.mockResolvedValue(null);
  m.record.mockResolvedValue(undefined);
  m.notify.notifyCheckIn.mockResolvedValue(undefined);
  m.notify.notifyCheckOut.mockResolvedValue(undefined);
  m.requireMobileUser.mockResolvedValue({ user: OWNER });
  m.assertUser.mockResolvedValue(OWNER);
});

describe("bulgu 1: mobil teslim hesapli misafire e-posta gonderir", () => {
  it("mobil check-in: hesap adresine, misafirin dilinde", async () => {
    m.findUnique.mockImplementation(bookingFor("PAID"));
    const res = (await mobileCheckIn(post("/bookings/b1/check-in"), params))!;
    expect(res.status).toBe(200);
    expect(m.notify.notifyCheckIn).toHaveBeenCalledWith("uye@ornek.com", "b1", "de");
    expect(m.notify.pushGuestOnly).not.toHaveBeenCalled();
  });

  it("mobil check-out: hesap adresine, misafirin dilinde", async () => {
    m.findUnique.mockImplementation(bookingFor("CHECKED_IN"));
    const res = (await mobileCheckOut(post("/bookings/b1/check-out"), params))!;
    expect(res.status).toBe(200);
    expect(m.notify.notifyCheckOut).toHaveBeenCalledWith("uye@ornek.com", "b1", "de");
  });

  it("hesapsiz (walk-in) misafir: guestEmail'e", async () => {
    m.row.guest = null;
    m.row.guestEmail = "misafir@ornek.com";
    m.findUnique.mockImplementation(bookingFor("CHECKED_IN"));
    await mobileCheckOut(post("/bookings/b1/check-out"), params);
    expect(m.notify.notifyCheckOut).toHaveBeenCalledWith("misafir@ornek.com", "b1", "de");
  });

  it("adres yoksa yalniz push", async () => {
    m.row.guest = { email: null };
    m.findUnique.mockImplementation(bookingFor("PAID"));
    await mobileCheckIn(post("/bookings/b1/check-in"), params);
    expect(m.notify.notifyCheckIn).not.toHaveBeenCalled();
    expect(m.notify.pushGuestOnly).toHaveBeenCalledWith("b1", "checkIn", "de");
  });

  it("web ve mobil ayni alici: web check-in/check-out da tek bildirim", async () => {
    m.findUnique.mockImplementation(bookingFor("PAID"));
    expect((await checkInAction("b1")).success).toBe(true);
    m.findUnique.mockImplementation(bookingFor("CHECKED_IN"));
    expect((await checkOutAction("b1")).success).toBe(true);
    expect(m.notify.notifyCheckIn).toHaveBeenCalledTimes(1);
    expect(m.notify.notifyCheckIn).toHaveBeenCalledWith("uye@ornek.com", "b1", "de");
    expect(m.notify.notifyCheckOut).toHaveBeenCalledTimes(1);
  });

  it("walk-in check-in bildirim gondermez (kendi onay e-postasi var)", async () => {
    m.findUnique.mockImplementation(bookingFor("PAID"));
    expect((await checkIn("b1", undefined, OWNER, { notifyGuest: false })).ok).toBe(true);
    expect(m.notify.notifyCheckIn).not.toHaveBeenCalled();
    expect(m.notify.pushGuestOnly).not.toHaveBeenCalled();
  });

  it("admin zorla teslimi de misafire tek bildirim gonderir", async () => {
    // Ileride `forced` icin bildirimi atlayan bir dal eklenirse bu test kirilir.
    m.findUnique.mockImplementation(bookingFor("CHECKED_IN"));
    const admin = { id: "admin-1", role: "ADMIN" as const };
    expect((await checkOut("b1", { actor: admin, forced: { note: "dukkan kapali" } })).ok).toBe(true);
    expect(m.notify.notifyCheckOut).toHaveBeenCalledTimes(1);
    expect(m.notify.notifyCheckOut).toHaveBeenCalledWith("uye@ornek.com", "b1", "de");
  });

  it("bildirim hatasi teslimi basarisiz gostermez", async () => {
    m.findUnique.mockImplementation(bookingFor("CHECKED_IN"));
    m.notify.notifyCheckOut.mockImplementation(() => {
      throw new Error("resend down");
    });
    expect((await checkOut("b1", { actor: OWNER })).ok).toBe(true);
  });
});

describe("bulgu 2: web check-out denetim izine aktoru yazar", () => {
  it("CHECKED_OUT olayi actorId/actorRole tasir", async () => {
    m.findUnique.mockImplementation(bookingFor("CHECKED_IN"));
    expect((await checkOutAction("b1")).success).toBe(true);
    expect(m.record).toHaveBeenCalledWith(
      expect.objectContaining({ event: "CHECKED_OUT", actorId: "owner-1", actorRole: "PARTNER" }),
    );
  });
});

describe("bulgu 3: dukkan yetkisi serviste", () => {
  it.each([
    ["check-in", () => checkIn("b1", undefined, STRANGER), "PAID"],
    ["check-out", () => checkOut("b1", { actor: STRANGER }), "CHECKED_IN"],
  ] as const)("%s: baska dukkanin esnafi FORBIDDEN alir, hicbir sey yazilmaz", async (_n, run, status) => {
    m.findUnique.mockImplementation(bookingFor(status));
    expect(await run()).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(m.tx.booking.updateMany).not.toHaveBeenCalled();
    expect(m.record).not.toHaveBeenCalled();
    expect(m.notify.notifyCheckIn).not.toHaveBeenCalled();
    expect(m.notify.notifyCheckOut).not.toHaveBeenCalled();
  });

  it("personel (ShopMember) teslim edebilir", async () => {
    m.shopMember.mockResolvedValue({ id: "m1" });
    m.findUnique.mockImplementation(bookingFor("CHECKED_IN"));
    expect((await checkOut("b1", { actor: { id: "staff-1", role: "GUEST" } })).ok).toBe(true);
  });

  it("mobil uclar servisin kodunu eski istemci sozlesmesine cevirir", async () => {
    m.requireMobileUser.mockResolvedValue({ user: STRANGER });
    m.findUnique.mockImplementation(bookingFor("CHECKED_IN"));
    const forbidden = (await mobileCheckOut(post("/bookings/b1/check-out"), params))!;
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: "forbidden" });

    m.findUnique.mockResolvedValue(null);
    const missing = (await mobileCheckIn(post("/bookings/b1/check-in"), params))!;
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
  });
});
