/**
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.unmock("@/lib/db");

const m = vi.hoisted(() => ({
  notify: {
    notifyCheckIn: vi.fn(async () => undefined),
    notifyCheckOut: vi.fn(async () => undefined),
    pushGuestOnly: vi.fn(),
  },
  requireMobileUser: vi.fn(),
  assertUser: vi.fn(),
}));
vi.mock("@/services/NotificationService", () => ({ notificationService: m.notify }));
vi.mock("@/lib/mobile-auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/mobile-auth")>()),
  requireMobileUser: m.requireMobileUser,
}));
vi.mock("@/lib/action-auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/action-auth")>()),
  assertUser: m.assertUser,
}));
vi.mock("@/lib/revalidate-locales", () => ({ revalidatePathAllLocales: vi.fn() }));

/**
 * Teslim alma / teslim etme gercek Postgres'te: hesapli misafire mobil uctan
 * e-posta gider (rezervasyonun `guestEmail`i bos), web check-out denetim izine
 * aktoru yazar, baska dukkanin esnafi servis kapisinda durur.
 * CI'da (`CI=true` + `DATABASE_URL`) ya da `RUN_DB_TESTS=1` ile kosar.
 */
const run =
  Boolean(process.env.DATABASE_URL) && (process.env.CI === "true" || process.env.RUN_DB_TESTS === "1");

describe.skipIf(!run)("teslim: alici, denetim izi, yetki (gercek DB)", () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let prisma: any;
  let mobileCheckIn: any;
  let checkOutAction: any;
  let checkIn: any;
  let checkOut: any;
  const suf = `handover-${Date.now()}`;
  const userIds: string[] = [];
  const bookingIds: string[] = [];
  let shopId = "";
  let owner: { id: string; role: "PARTNER" };
  let stranger: { id: string; role: "PARTNER" };
  let guestId = "";
  const guestEmail = `uye-${suf}@test.local`;

  const newBooking = async (status: string) => {
    const now = Date.now();
    const b = await prisma.booking.create({
      data: {
        shopId,
        guestId,
        status,
        locale: "de",
        checkInTime: new Date(now - 10 * 60_000),
        checkOutTime: new Date(now + 3 * 3600_000),
        bagCountS: 1,
        totalPrice: 100,
      },
    });
    bookingIds.push(b.id);
    return b.id as string;
  };

  beforeAll(async () => {
    prisma = (await import("@/lib/db")).default;
    ({ POST: mobileCheckIn } = await import("@/app/api/mobile/bookings/[id]/check-in/route"));
    ({ checkOutAction } = await import("@/actions/partner"));
    ({ checkIn } = await import("@/services/booking/check-in"));
    ({ checkOut } = await import("@/services/booking/check-out"));
    const mk = async (email: string, role: string) =>
      (await prisma.user.create({ data: { email, role } })).id as string;
    owner = { id: await mk(`o-${suf}@test.local`, "PARTNER"), role: "PARTNER" };
    stranger = { id: await mk(`x-${suf}@test.local`, "PARTNER"), role: "PARTNER" };
    guestId = await mk(guestEmail, "GUEST");
    userIds.push(owner.id, stranger.id, guestId);
    shopId = (await prisma.shop.create({ data: { ownerId: owner.id, name: "Ornek", open247: true, isActive: true } })).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.bookingEvent.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.paymentLog.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
    await prisma.shop.deleteMany({ where: { id: shopId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("mobil check-in hesapli misafire hesap adresinden, misafirin dilinde haber verir", async () => {
    const id = await newBooking("PAID");
    m.requireMobileUser.mockResolvedValue({ user: owner });
    const res = (await mobileCheckIn(
      new NextRequest(`https://bagajpark.com/api/mobile/bookings/${id}/check-in`, { method: "POST", body: "{}" }),
      { params: Promise.resolve({ id }) },
    ))!;
    expect(res.status).toBe(200);
    expect((await prisma.booking.findUnique({ where: { id } })).status).toBe("CHECKED_IN");
    expect(m.notify.notifyCheckIn).toHaveBeenCalledWith(guestEmail, id, "de");
  });

  it("web check-out CHECKED_OUT olayina aktoru yazar ve misafire bir kez haber verir", async () => {
    const id = await newBooking("CHECKED_IN");
    m.assertUser.mockResolvedValue(owner);
    expect((await checkOutAction(id)).success).toBe(true);
    // Olay kaydi atesle-unut: yazilmasini bekle.
    let ev: any = null;
    for (let i = 0; i < 50 && !ev; i++) {
      ev = await prisma.bookingEvent.findFirst({ where: { bookingId: id, event: "CHECKED_OUT" } });
      if (!ev) await new Promise((r) => setTimeout(r, 20));
    }
    expect(ev).toMatchObject({ actorId: owner.id, actorRole: "PARTNER" });
    expect(m.notify.notifyCheckOut).toHaveBeenCalledTimes(1);
    expect(m.notify.notifyCheckOut).toHaveBeenCalledWith(guestEmail, id, "de");
  });

  it("baska dukkanin esnafi teslim alamaz ve teslim edemez; satir degismez", async () => {
    const paid = await newBooking("PAID");
    const held = await newBooking("CHECKED_IN");
    expect(await checkIn(paid, undefined, stranger)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(await checkOut(held, { actor: stranger })).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect((await prisma.booking.findUnique({ where: { id: paid } })).status).toBe("PAID");
    expect((await prisma.booking.findUnique({ where: { id: held } })).status).toBe("CHECKED_IN");
    expect(await prisma.paymentLog.count({ where: { bookingId: paid } })).toBe(0);
  });

  it("dukkan personeli (ShopMember) teslim edebilir", async () => {
    const staffId = (await prisma.user.create({ data: { email: `s-${suf}@test.local`, role: "GUEST" } })).id;
    userIds.push(staffId);
    await prisma.shopMember.create({ data: { shopId, userId: staffId } });
    try {
      const id = await newBooking("CHECKED_IN");
      expect((await checkOut(id, { actor: { id: staffId, role: "GUEST" } })).ok).toBe(true);
    } finally {
      await prisma.shopMember.deleteMany({ where: { shopId } });
    }
  });
});
