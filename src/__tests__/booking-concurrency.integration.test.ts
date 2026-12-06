/**
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.unmock("@/lib/db");
// Bildirim ve analitik yok: yalnizca kapasite kilidi ve kupon sayaci olculur.
vi.mock("@/services/NotificationService", () => ({
  notificationService: {
    notifyBookingSuccess: vi.fn(async () => undefined),
    notifyPartnerAndAdminsForNewPaidBooking: vi.fn(async () => undefined),
    notifyPartnerBookingChange: vi.fn(async () => undefined),
  },
}));
vi.mock("@/services/AnalyticsService", () => ({ analyticsService: { track: vi.fn() } }));

/**
 * Ortak rezervasyon govdesi (`createGuestBooking`) gercek Postgres'te, ES ZAMANLI:
 * dukkan kapasitesi asilmaz, reddedilenler `CAPACITY_EXCEEDED` alir, kupon sayaci
 * yariste ve basarisiz olusturmada dogru kalir (hak rezervasyonla ayni transaction'da).
 * CI'da (`CI=true` + `DATABASE_URL`) ya da `RUN_DB_TESTS=1` ile kosar.
 */
// QR token imzasi icin; testin kendi rastgele degeri.
process.env.AUTH_SECRET ??= crypto.randomUUID() + crypto.randomUUID();

const run =
  Boolean(process.env.DATABASE_URL) && (process.env.CI === "true" || process.env.RUN_DB_TESTS === "1");

describe.skipIf(!run)("rezervasyon es zamanliligi (gercek DB)", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let createGuestBooking: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let modifyBooking: any;
  const suf = `cc-${Date.now()}`;
  const userIds: string[] = [];
  const shopIds: string[] = [];
  const couponIds: string[] = [];
  let ownerId = "";

  // Yarin 10:00-14:00 (UTC); dukkan 7/24 acik, saat oturtmasi pencereyi degistirmez.
  const checkIn = new Date(Date.now() + 26 * 3600_000);
  const checkOut = new Date(checkIn.getTime() + 4 * 3600_000);

  const guests = async (n: number) => {
    const rows = await Promise.all(
      Array.from({ length: n }, (_, i) =>
        prisma.user.create({ data: { email: `g${i}-${suf}-${Math.random()}@test.local`, role: "GUEST" } }),
      ),
    );
    for (const r of rows) userIds.push(r.id);
    return rows.map((r: { id: string }) => r.id);
  };
  const shop = async (capacity: number) => {
    const s = await prisma.shop.create({
      data: { ownerId, name: `Ornek ${suf}`, open247: true, isActive: true, capacity, pricePerDay: 100 },
    });
    shopIds.push(s.id);
    return s.id as string;
  };
  const book = (guestId: string, shopId: string, over: Record<string, unknown> = {}) =>
    createGuestBooking({
      carrier: "app",
      guest: { id: guestId, email: null },
      shopId,
      checkInTime: checkIn,
      checkOutTime: checkOut,
      bagCountS: 0,
      bagCountM: 1,
      bagCountXl: 0,
      locale: "tr",
      posterShopId: null,
      analyticsSessionId: `user:${guestId}`,
      ...over,
    });
  const bagsAt = async (shopId: string) => {
    const rows = await prisma.booking.findMany({ where: { shopId }, select: { bagCountS: true, bagCountM: true, bagCountXl: true } });
    return rows.reduce((n: number, b: { bagCountS: number; bagCountM: number; bagCountXl: number }) => n + b.bagCountS + b.bagCountM + b.bagCountXl, 0);
  };
  const coupon = async (maxUses: number) => {
    const c = await prisma.coupon.create({
      data: { code: `CC${suf}${couponIds.length}`.toUpperCase().replace(/-/g, ""), discount: 10, isPercent: true, maxUses, minPrice: 0 },
    });
    couponIds.push(c.id);
    return c;
  };

  beforeAll(async () => {
    prisma = (await import("@/lib/db")).default;
    ({ createGuestBooking } = await import("@/services/booking/guest-checkout"));
    ({ modifyBooking } = await import("@/services/booking/lifecycle"));
    ownerId = (await prisma.user.create({ data: { email: `o-${suf}@test.local`, role: "PARTNER" } })).id;
    userIds.push(ownerId);
  });

  afterAll(async () => {
    if (!prisma) return;
    const bookings = await prisma.booking.findMany({ where: { shopId: { in: shopIds } }, select: { id: true } });
    const ids = bookings.map((b: { id: string }) => b.id);
    await prisma.bookingEvent.deleteMany({ where: { bookingId: { in: ids } } });
    await prisma.booking.deleteMany({ where: { id: { in: ids } } });
    await prisma.coupon.deleteMany({ where: { id: { in: couponIds } } });
    await prisma.shop.deleteMany({ where: { id: { in: shopIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("16 es zamanli istek, kapasite 5: tam 5 kabul, kalanlar CAPACITY_EXCEEDED", async () => {
    const shopId = await shop(5);
    const ids = await guests(16);
    const results = await Promise.all(ids.map((g: string) => book(g, shopId)));
    const ok = results.filter((r: { ok: boolean }) => r.ok);
    const rejected = results.filter((r: { ok: boolean }) => !r.ok);
    expect(ok).toHaveLength(5);
    expect(rejected).toHaveLength(11);
    for (const r of rejected) expect(r).toEqual({ ok: false, code: "CAPACITY_EXCEEDED" });
    expect(await bagsAt(shopId)).toBe(5);
  }, 60_000);

  it("farkli valiz sayilariyla da sinir asilmaz", async () => {
    const shopId = await shop(7);
    const ids = await guests(12);
    const results = await Promise.all(
      ids.map((g: string, i: number) => book(g, shopId, { bagCountM: (i % 3) + 1 })),
    );
    expect(results.every((r: { ok: boolean; code?: string }) => r.ok || r.code === "CAPACITY_EXCEEDED")).toBe(true);
    const used = await bagsAt(shopId);
    expect(used).toBeLessThanOrEqual(7);
    // Yer kalmadiysa reddedilmistir: kalan bos yer en kucuk istekten (1) az olmali ya da herkes sigmistir.
    const okBags = results
      .map((r: { ok: boolean }, i: number) => (r.ok ? (i % 3) + 1 : 0))
      .reduce((a: number, b: number) => a + b, 0);
    expect(okBags).toBe(used);
  }, 60_000);

  it("kupon kotasi 3, 10 es zamanli istek: tam 3 indirimli rezervasyon, sayac 3", async () => {
    const shopId = await shop(50);
    const c = await coupon(3);
    const ids = await guests(10);
    const results = await Promise.all(ids.map((g: string) => book(g, shopId, { couponCode: c.code })));
    expect(results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    const discounted = await prisma.booking.count({ where: { shopId, couponCode: c.code } });
    expect(discounted).toBe(3);
    expect((await prisma.coupon.findUnique({ where: { id: c.id } })).usedCount).toBe(3);
  }, 60_000);

  it("dolu dukkanda kupon hakki yanmaz", async () => {
    const shopId = await shop(1);
    const [a, b] = await guests(2);
    expect((await book(a, shopId)).ok).toBe(true);
    const c = await coupon(5);
    expect(await book(b, shopId, { couponCode: c.code })).toEqual({ ok: false, code: "CAPACITY_EXCEEDED" });
    expect((await prisma.coupon.findUnique({ where: { id: c.id } })).usedCount).toBe(0);
  }, 30_000);

  it("ayni Idempotency-Key ile 6 es zamanli istek: tek rezervasyon, kupon bir kez sayilir", async () => {
    /*
      Hepsi on-sorguyu gecer; biri yazar, digerleri benzersiz indekse takilir.
      Kaybedenin transaction'i kupon hakkiyla birlikte geri sarilir -- eski
      "once al, catch'te geri ver" akisinda bunu `catch` yapiyordu.
    */
    const shopId = await shop(10);
    const c = await coupon(10);
    const [g] = await guests(1);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => book(g, shopId, { couponCode: c.code, idempotencyKey: `key-${suf}` })),
    );
    expect(results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    const bookingIds = new Set(results.map((r: { booking: { id: string } }) => r.booking.id));
    expect(bookingIds.size).toBe(1);
    expect(await prisma.booking.count({ where: { shopId } })).toBe(1);
    expect((await prisma.coupon.findUnique({ where: { id: c.id } })).usedCount).toBe(1);
  }, 60_000);

  it("kupon kotasi 3, 10 ayri dukkanda es zamanli: dukkan kilidi olmadan da tam 3 (kosullu UPDATE)", async () => {
    // Her istek baska dukkanda: kupon satirini yalnizca `usedCount < maxUses` kosulu korur.
    const c = await coupon(3);
    const ids = await guests(10);
    const shops = await Promise.all(ids.map(() => shop(5)));
    const results = await Promise.all(ids.map((g: string, i: number) => book(g, shops[i], { couponCode: c.code })));
    expect(results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    expect(await prisma.booking.count({ where: { shopId: { in: shops }, couponCode: c.code } })).toBe(3);
    expect((await prisma.coupon.findUnique({ where: { id: c.id } })).usedCount).toBe(3);
  }, 60_000);

  it("degistirme, kilidi beklerken commit eden olusturmayi sayar: kapasite asilmaz", async () => {
    /*
      Siralama zorlanir: ayri bir baglanti dukkan kilidini tutar, once
      olusturma sonra degistirme kilit sirasina girer, kilit birakilir.
      Olusturma commit eder, degistirme kilidi sonra alir. `Serializable`
      degistirmenin anlik goruntusu kilit beklenirken alinmis olurdu ve
      kapasite 5'e 6 valiz yazilirdi (capacity-lock.ts).
    */
    const { Client } = await import("pg");
    const shopId = await shop(5);
    const [owner, other, late] = await guests(3);
    const first = await book(owner, shopId);
    expect(first.ok).toBe(true);
    expect((await book(other, shopId, { bagCountM: 3 })).ok).toBe(true);

    const holder = new Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    // Sorgu metni hazir ifadelerde eski kalabiliyor; kilit bekleyen her baglanti sayilir.
    const waiters = async () =>
      (
        await holder.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`,
        )
      ).rows[0].n as number;
    const waitFor = async (n: number) => {
      for (let i = 0; i < 200 && (await waiters()) < n; i++) await new Promise((r) => setTimeout(r, 25));
      expect(await waiters()).toBe(n);
    };
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT 1 FROM "Shop" WHERE id = $1 FOR UPDATE`, [shopId]);
      const create = book(late, shopId);
      await waitFor(1);
      const modify = modifyBooking(first.booking.id, owner, {
        checkInTime: checkIn,
        checkOutTime: checkOut,
        bagCountS: 0,
        bagCountM: 2,
        bagCountXl: 0,
      });
      await waitFor(2);
      await holder.query("COMMIT");

      expect((await create).ok).toBe(true);
      expect(await modify).toMatchObject({ ok: false, code: "CAPACITY" });
      expect(await bagsAt(shopId)).toBe(5);
    } finally {
      await holder.end();
    }
  }, 60_000);
});

