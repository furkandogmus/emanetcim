/**
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.unmock("@/lib/db");
vi.mock("@/services/NotificationService", () => ({
  notificationService: {
    notifyBookingSuccess: vi.fn(async () => undefined),
    notifyPartnerAndAdminsForNewPaidBooking: vi.fn(async () => undefined),
    notifyPartnerBookingChange: vi.fn(async () => undefined),
  },
}));
vi.mock("@/services/AnalyticsService", () => ({ analyticsService: { track: vi.fn() } }));

/**
 * Bayat rezervasyonun kapasiteye geri donusu gercek Postgres'te (BACKLOG §2,
 * 2026-12-08): 24 saatten eski `APPROVED` check-in'de, `PENDING` tahsilatta
 * sayima geri girer. Gecisler dukkan kilidi altinda kapasiteyi sorar; sira
 * ayri bir baglantinin tuttugu kilitle zorlanir.
 * CI'da (`CI=true` + `DATABASE_URL`) ya da `RUN_DB_TESTS=1` ile kosar.
 */
process.env.AUTH_SECRET ??= crypto.randomUUID() + crypto.randomUUID();

const run =
  Boolean(process.env.DATABASE_URL) && (process.env.CI === "true" || process.env.RUN_DB_TESTS === "1");

describe.skipIf(!run)("bayat rezervasyon kapasiteye geri doner (gercek DB)", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let createGuestBooking: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let checkIn: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let paymentService: any;
  const suf = `cr-${Date.now()}`;
  const userIds: string[] = [];
  const shopIds: string[] = [];
  let ownerId = "";
  let guestN = 0;

  // Bayat pencere: iki gun once baslamis, yarin biten konaklama (sayilmiyor ama raf donemi suruyor).
  const staleIn = new Date(Date.now() - 48 * 3600_000);
  const until = new Date(Date.now() + 24 * 3600_000);
  // Simdiden yarina, taze rezervasyon penceresi.
  const freshIn = new Date(Date.now() + 3600_000);

  const guest = async () => {
    const g = await prisma.user.create({ data: { email: `g${guestN++}-${suf}@test.local`, role: "GUEST" } });
    userIds.push(g.id);
    return g.id as string;
  };
  const shop = async (capacity: number) => {
    const s = await prisma.shop.create({
      data: { ownerId, name: `Ornek ${suf}`, open247: true, isActive: true, capacity, pricePerDay: 100 },
    });
    shopIds.push(s.id);
    return s.id as string;
  };
  /** Servisi atlayan tohum: bayat durumlar `createInitialBooking` ile kurulamaz (gecmis pencere). */
  const seedStale = async (shopId: string, status: "APPROVED" | "PENDING", bags = 1) =>
    prisma.booking.create({
      data: {
        guestId: await guest(),
        shopId,
        status,
        checkInTime: staleIn,
        checkOutTime: until,
        bagCountS: 0,
        bagCountM: bags,
        bagCountXl: 0,
        totalPrice: 100,
      },
    });
  const book = async (shopId: string, bags: number) =>
    createGuestBooking({
      carrier: "app",
      guest: { id: await guest(), email: null },
      shopId,
      checkInTime: freshIn,
      checkOutTime: until,
      bagCountS: 0,
      bagCountM: bags,
      bagCountXl: 0,
      locale: "tr",
      posterShopId: null,
      analyticsSessionId: `cr:${Math.random()}`,
    });
  const owner = () => ({ id: ownerId, role: "PARTNER" as const });

  const lockHolder = async (shopId: string) => {
    const { Client } = await import("pg");
    const holder = new Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    const pid = (holder as unknown as { processID: number }).processID;
    const waiters = async () =>
      (
        await holder.query(
          `WITH RECURSIVE w(pid) AS (
             SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))
             UNION SELECT a.pid FROM pg_stat_activity a JOIN w ON w.pid = ANY(pg_blocking_pids(a.pid))
           ) SELECT count(*)::int AS n FROM w`,
          [pid],
        )
      ).rows[0].n as number;
    await holder.query("BEGIN");
    await holder.query(`SELECT 1 FROM "Shop" WHERE id = $1 FOR UPDATE`, [shopId]);
    return {
      waitFor: async (n: number) => {
        for (let i = 0; i < 200 && (await waiters()) < n; i++) await new Promise((r) => setTimeout(r, 25));
        expect(await waiters()).toBe(n);
      },
      release: () => holder.query("COMMIT"),
      end: () => holder.end(),
    };
  };

  beforeAll(async () => {
    prisma = (await import("@/lib/db")).default;
    ({ createGuestBooking } = await import("@/services/booking/guest-checkout"));
    ({ checkIn } = await import("@/services/booking/check-in"));
    ({ paymentService } = await import("@/services/PaymentService"));
    ownerId = (await prisma.user.create({ data: { email: `o-${suf}@test.local`, role: "PARTNER" } })).id;
    userIds.push(ownerId);
  });

  afterAll(async () => {
    if (!prisma) return;
    const bookings = await prisma.booking.findMany({ where: { shopId: { in: shopIds } }, select: { id: true } });
    const ids = bookings.map((b: { id: string }) => b.id);
    await prisma.auditLog.deleteMany({ where: { entityId: { in: ids } } });
    await prisma.bookingEvent.deleteMany({ where: { bookingId: { in: ids } } });
    await prisma.paymentSplit.deleteMany({ where: { shopId: { in: shopIds } } });
    await prisma.paymentLog.deleteMany({ where: { bookingId: { in: ids } } });
    await prisma.booking.deleteMany({ where: { id: { in: ids } } });
    await prisma.shop.deleteMany({ where: { id: { in: shopIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  const eventsOf = async (bookingId: string, event: string) => {
    // Olay kaydi atesle-unut: yazilmasini kisaca bekle.
    for (let i = 0; i < 40; i++) {
      const rows = await prisma.bookingEvent.findMany({ where: { bookingId, event } });
      if (rows.length) return rows;
      await new Promise((r) => setTimeout(r, 25));
    }
    return [];
  };
  const auditOf = async (bookingId: string, action: string) => {
    for (let i = 0; i < 40; i++) {
      const rows = await prisma.auditLog.findMany({ where: { entityId: bookingId, action } });
      if (rows.length) return rows;
      await new Promise((r) => setTimeout(r, 25));
    }
    return [];
  };

  it("dolu dukkanda bayat check-in onaysiz reddedilir; tahsilat da yapilmaz", async () => {
    const shopId = await shop(2);
    const stale = await seedStale(shopId, "APPROVED");
    expect((await book(shopId, 2)).ok).toBe(true);

    const r = await checkIn(stale.id, undefined, owner(), { notifyGuest: false });
    expect(r).toMatchObject({ ok: false, code: "CAPACITY_FULL" });
    expect((await prisma.booking.findUnique({ where: { id: stale.id } })).status).toBe("APPROVED");
    // Kontrol tahsilattan ONCE: para "alindi" yazilmadi.
    expect(await prisma.paymentLog.count({ where: { bookingId: stale.id } })).toBe(0);
  }, 30_000);

  it("esnaf onayiyla teslim alinir; asim olaya ve denetim kaydina yazilir", async () => {
    const shopId = await shop(2);
    const stale = await seedStale(shopId, "APPROVED");
    expect((await book(shopId, 2)).ok).toBe(true);

    const r = await checkIn(stale.id, undefined, owner(), { notifyGuest: false, overCapacity: true });
    expect(r).toEqual({ ok: true });
    expect((await prisma.booking.findUnique({ where: { id: stale.id } })).status).toBe("CHECKED_IN");
    const [ev] = await eventsOf(stale.id, "CHECKED_IN");
    expect(ev.metadata).toMatchObject({ over_capacity: true, previousStatus: "APPROVED" });
    expect(await auditOf(stale.id, "booking.checkin_over_capacity")).toHaveLength(1);
    // Onayli asimda odeme ayrica yonetici bayragi kaldirmaz.
    expect(await prisma.auditLog.count({ where: { entityId: stale.id, action: "booking.capacity_exceeded_on_payment" } })).toBe(0);
  }, 30_000);

  it("yer varsa bayat check-in onay istemez", async () => {
    const shopId = await shop(3);
    const stale = await seedStale(shopId, "APPROVED");
    expect((await book(shopId, 2)).ok).toBe(true);
    expect(await checkIn(stale.id, undefined, owner(), { notifyGuest: false })).toEqual({ ok: true });
    const [ev] = await eventsOf(stale.id, "CHECKED_IN");
    expect(ev.metadata).not.toHaveProperty("over_capacity");
  }, 30_000);

  it("on kontrolden sonra dolan raf kilitli son kontrolde gorunur", async () => {
    /*
      Sira: check-in'in on kontrolu kuyrukta once (raf bos, gecer), olusturma
      sonra (yazar). Check-in tahsilattan sonra yazmadan once kilit altinda
      yeniden sorar ve dolu rafi gorur. Yalnizca on kontrol olsaydi kapasite
      2'ye 3 valiz CHECKED_IN olurdu. Tahsilat ayni kilitte asimi gorup odemeyi
      tutar ve yoneticiye bayrak yazar. (Yavas taraf once kuyruga girer: kilit
      bekleyen transaction'in 5 sn zaman asimi CI'da asilmasin.)
    */
    const shopId = await shop(2);
    const stale = await seedStale(shopId, "APPROVED");
    const lock = await lockHolder(shopId);
    try {
      const ci = checkIn(stale.id, undefined, owner(), { notifyGuest: false });
      await lock.waitFor(1);
      const create = book(shopId, 2);
      await lock.waitFor(2);
      await lock.release();
      expect((await create).ok).toBe(true);
      expect(await ci).toMatchObject({ ok: false, code: "CAPACITY_FULL" });
      const after = await prisma.booking.findUnique({ where: { id: stale.id } });
      expect(after.status).toBe("PAID");
      expect(await auditOf(stale.id, "booking.capacity_exceeded_on_payment")).toHaveLength(1);
    } finally {
      await lock.end();
    }
  }, 60_000);

  it("PSP tahsilati (PENDING -> PAID) dolu dukkanda odemeyi dusurmez, yoneticiye bayrak yazar", async () => {
    const shopId = await shop(2);
    const stale = await seedStale(shopId, "PENDING");
    expect((await paymentService.openIntent({ bookingId: stale.id, amount: 100 })).ok).toBe(true);
    expect((await book(shopId, 2)).ok).toBe(true);

    const r = await paymentService.markCaptured({ bookingId: stale.id });
    expect(r.ok).toBe(true);
    expect((await prisma.booking.findUnique({ where: { id: stale.id } })).status).toBe("PAID");
    const [ev] = await eventsOf(stale.id, "PAID");
    expect(ev.metadata).toMatchObject({ capacity_exceeded: true });
    expect(await auditOf(stale.id, "booking.capacity_exceeded_on_payment")).toHaveLength(1);
  }, 30_000);

  it("kilidi once alan tahsilat sayilir: arkadan gelen rezervasyon CAPACITY_EXCEEDED", async () => {
    const shopId = await shop(2);
    const stale = await seedStale(shopId, "PENDING");
    expect((await paymentService.openIntent({ bookingId: stale.id, amount: 100 })).ok).toBe(true);
    const lock = await lockHolder(shopId);
    try {
      const pay = paymentService.markCaptured({ bookingId: stale.id });
      await lock.waitFor(1);
      const create = book(shopId, 2);
      await lock.waitFor(2);
      await lock.release();
      expect((await pay).ok).toBe(true);
      expect(await create).toEqual({ ok: false, code: "CAPACITY_EXCEEDED" });
      // Tahsilat anindaki raf bostu: bayrak yok.
      const [ev] = await eventsOf(stale.id, "PAID");
      expect(ev.metadata).not.toHaveProperty("capacity_exceeded");
    } finally {
      await lock.end();
    }
  }, 60_000);
});
