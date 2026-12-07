/**
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

vi.unmock("@/lib/db");

const h = vi.hoisted(() => ({
  flagOn: true,
  allowRate: true,
  audit: vi.fn((_x: { action: string; actorUserId: string; entityId: string }) => undefined),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  notify: vi.fn(async (_x: any) => undefined),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  digest: vi.fn(async (_x: any) => undefined),
}));

vi.mock("@/services/FeatureFlagService", () => ({
  featureFlagService: { isEnabled: vi.fn(async () => h.flagOn) },
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => h.allowRate) }));
vi.mock("@/lib/audit-log", () => ({ writeAuditLog: h.audit }));
vi.mock("@/services/NotificationService", () => ({
  notificationService: { notifyBookingMessage: h.notify, sendBookingMessageDigest: h.digest },
}));

/**
 * Rezervasyon mesajlasmasi gercek Postgres'te: yetki, okuma penceresi, bayrak, ceviri
 * onbellegi, okunmamis sayilari (ham SQL), sikayet/engel/gizleme ve hesap silme.
 * Ceviri saglayicisi taklittir: gercek Google API'si testte ASLA cagrilmaz.
 * CI'da (`CI=true` + `DATABASE_URL`) ya da `RUN_DB_TESTS=1` ile kosar.
 */
const run =
  Boolean(process.env.DATABASE_URL) && (process.env.CI === "true" || process.env.RUN_DB_TESTS === "1");

describe.skipIf(!run)("rezervasyon mesajlasmasi (gercek DB)", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let svc: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let translation: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let setProvider: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let privacy: any;
  const suf = `bm-${Date.now()}`;
  const users: Record<string, string> = {};
  const shopIds: string[] = [];
  const bookingIds: string[] = [];
  let shopA = "";
  const calls: { texts: string[]; target: string }[] = [];
  let fail: Error | null = null;

  const provider = {
    id: "fake",
    enabled: true,
    async translate(texts: string[], target: string) {
      calls.push({ texts, target });
      if (fail) throw fail;
      return texts.map((t) => ({ text: `[${target}] ${t}`, detectedLang: "tr" }));
    },
  };

  const actor = (k: string, role = "GUEST") => ({ id: users[k], role });
  const booking = async (data: Record<string, unknown> = {}) => {
    const b = await prisma.booking.create({
      data: {
        shopId: shopA,
        guestId: users.guestA,
        status: "PAID",
        checkInTime: new Date(Date.now() - 3600_000),
        checkOutTime: new Date(Date.now() + 86_400_000),
        bagCountS: 1,
        ...data,
      },
    });
    bookingIds.push(b.id);
    return b.id as string;
  };
  const flush = () => new Promise((r) => setTimeout(r, 150));

  beforeAll(async () => {
    prisma = (await import("@/lib/db")).default;
    ({ bookingMessageService: svc } = await import("@/services/BookingMessageService"));
    ({ bookingMessageTranslationService: translation } = await import("@/services/BookingMessageTranslationService"));
    ({ __setTranslationProviderForTests: setProvider } = await import("@/lib/translation"));
    ({ accountPrivacyService: privacy } = await import("@/services/AccountPrivacyService"));
    for (const [k, role] of [
      ["guestA", "GUEST"],
      ["guestB", "GUEST"],
      ["ownerA", "PARTNER"],
      ["staffA", "GUEST"],
      ["ownerB", "PARTNER"],
      ["staffB", "GUEST"],
      ["admin", "ADMIN"],
    ] as const) {
      users[k] = (await prisma.user.create({ data: { email: `${k}-${suf}@test.local`, role, name: `${k} Test` } })).id;
    }
    shopA = (await prisma.shop.create({ data: { ownerId: users.ownerA, name: "Dukkan A", open247: true, isActive: true } })).id;
    const shopB = (await prisma.shop.create({ data: { ownerId: users.ownerB, name: "Dukkan B", open247: true, isActive: true } })).id;
    shopIds.push(shopA, shopB);
    await prisma.shopMember.create({ data: { shopId: shopA, userId: users.staffA } });
    await prisma.shopMember.create({ data: { shopId: shopB, userId: users.staffB } });
    setProvider(provider);
  });

  beforeEach(async () => {
    h.flagOn = true;
    h.allowRate = true;
    fail = null;
    calls.length = 0;
    h.audit.mockClear();
    h.notify.mockClear();
    h.digest.mockClear();
    (await import("@/services/BookingMessageTranslationService")).__resetTranslationPause();
  });

  afterAll(async () => {
    if (!prisma) return;
    setProvider?.(null);
    await flush();
    await prisma.bookingThread.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await prisma.bookingMessageBlock.deleteMany({ where: { shopId: { in: shopIds } } });
    await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
    await prisma.shopMember.deleteMany({ where: { shopId: { in: shopIds } } });
    await prisma.shop.deleteMany({ where: { id: { in: shopIds } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
  });

  it("yetki: baska misafir ve baska dukkanin personeli not_found; sahip, personel ve misafir okur", async () => {
    const id = await booking();
    expect((await svc.getThread(actor("guestB"), id, { lang: "tr" })).reason).toBe("not_found");
    expect((await svc.getThread(actor("staffB"), id, { lang: "tr" })).reason).toBe("not_found");
    expect((await svc.getThread(actor("ownerB", "PARTNER"), id, { lang: "tr" })).reason).toBe("not_found");
    expect((await svc.send(actor("guestB"), id, "merhaba", { lang: "tr" })).reason).toBe("not_found");
    for (const k of ["guestA", "staffA"]) {
      const r = await svc.getThread(actor(k), id, { lang: "tr" });
      expect(r.ok).toBe(true);
      expect(r.canSend).toBe(true);
    }
    expect((await svc.getThread(actor("ownerA", "PARTNER"), id, { lang: "tr" })).relation).toBe("operator");
  });

  it("yonetici okur, yazamaz; her okuma ayri denetim kaydi (bayrak kapaliyken de)", async () => {
    const id = await booking();
    await svc.send(actor("guestA"), id, "valizim hazir mi", { lang: "tr" });
    h.flagOn = false;
    const a = actor("admin", "ADMIN");
    const r1 = await svc.getThread(a, id, { lang: "tr" });
    const r2 = await svc.getThread(a, id, { lang: "tr" });
    expect(r1).toMatchObject({ ok: true, relation: "admin", canSend: false, readOnlyReason: "admin" });
    expect(r2.messages).toHaveLength(1);
    const reads = h.audit.mock.calls.filter(([x]) => x.action === "booking_message.admin_read");
    expect(reads).toHaveLength(2);
    expect(reads[0][0]).toMatchObject({ actorUserId: users.admin, entityId: id });
    expect((await svc.send(a, id, "x", { lang: "tr" })).reason).toBe("forbidden");
  });

  it("taklit oturumu: okur, denetime yazilir, gonderemez", async () => {
    const id = await booking();
    const r = await svc.getThread({ ...actor("guestA"), impersonatedBy: users.admin }, id, { lang: "tr" });
    expect(r).toMatchObject({ ok: true, canSend: false, readOnlyReason: "impersonation" });
    expect(h.audit.mock.calls.some(([x]) => x.action === "booking_message.admin_read" && x.actorUserId === users.admin)).toBe(true);
    expect((await svc.send({ ...actor("guestA"), impersonatedBy: users.admin }, id, "x", { lang: "tr" })).reason).toBe("forbidden");
  });

  it("check-out'tan 14 gun sonra konusma salt okunur, gecmis okunur kalir", async () => {
    const out = new Date(Date.now() - 20 * 86_400_000);
    const id = await booking({ status: "CHECKED_OUT", checkInTime: new Date(out.getTime() - 86_400_000), checkOutTime: out, checkedOutAt: out });
    const r = await svc.getThread(actor("guestA"), id, { lang: "tr" });
    expect(r).toMatchObject({ ok: true, canSend: false, readOnlyReason: "window_closed" });
    expect((await svc.send(actor("guestA"), id, "selam", { lang: "tr" })).reason).toBe("read_only");
    // 13. gunde hala yazilabilir.
    const recent = new Date(Date.now() - 13 * 86_400_000);
    const id2 = await booking({ status: "CHECKED_OUT", checkInTime: new Date(recent.getTime() - 86_400_000), checkOutTime: recent, checkedOutAt: recent });
    expect((await svc.send(actor("guestA"), id2, "tesekkurler", { lang: "tr" })).ok).toBe(true);
  });

  it("hesapsiz (kapidan) rezervasyonda konusma yok", async () => {
    const id = await booking({ guestId: null, guestEmail: `walkin-${suf}@test.local` });
    const r = await svc.getThread(actor("ownerA", "PARTNER"), id, { lang: "tr" });
    expect(r).toMatchObject({ ok: true, guestAccount: false, canSend: false, readOnlyReason: "no_guest_account" });
    expect((await svc.send(actor("ownerA", "PARTNER"), id, "merhaba", { lang: "tr" })).reason).toBe("no_thread");
  });

  it("bayrak kapali: feature_disabled, bildirim yok, rozet bos, e-posta isi atlar", async () => {
    const id = await booking();
    await svc.send(actor("ownerA", "PARTNER"), id, "hazir", { lang: "tr" });
    await flush();
    h.notify.mockClear();
    h.flagOn = false;
    expect((await svc.getThread(actor("guestA"), id, { lang: "tr" })).reason).toBe("feature_disabled");
    expect((await svc.send(actor("guestA"), id, "x", { lang: "tr" })).reason).toBe("feature_disabled");
    expect(await svc.unreadCounts(actor("guestA"), "guest")).toEqual({});
    expect(await svc.runEmailDigest()).toMatchObject({ skipped: true });
    const msg = await prisma.bookingMessage.findFirst({ where: { thread: { bookingId: id } } });
    await svc.notifyNewMessage(msg.id);
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.digest).not.toHaveBeenCalled();
  });

  it("hiz siniri asilinca rate_limited ve mesaj yazilmaz; uzunluk ve bos govde", async () => {
    const id = await booking();
    h.allowRate = false;
    expect((await svc.send(actor("guestA"), id, "x", { lang: "tr" })).reason).toBe("rate_limited");
    expect(await prisma.bookingThread.count({ where: { bookingId: id } })).toBe(0);
    h.allowRate = true;
    expect((await svc.send(actor("guestA"), id, "a".repeat(2001), { lang: "tr" })).reason).toBe("too_long");
    expect((await svc.send(actor("guestA"), id, "   ", { lang: "tr" })).reason).toBe("empty");
  });

  it("gonderim karsi tarafa bildirir: misafir yazinca sahip + personel, alicinin dilinde", async () => {
    const id = await booking();
    await svc.send(actor("guestA"), id, "geliyorum", { lang: "tr" });
    await vi.waitFor(() => expect(h.notify).toHaveBeenCalled());
    const arg = h.notify.mock.calls[0][0];
    expect(arg).toMatchObject({ bookingId: id, audience: "partner", locale: "tr", preview: "geliyorum" });
    expect([...arg.userIds].sort()).toEqual([users.ownerA, users.staffA].sort());
  });

  it("ceviri: (mesaj, dil) basina bir kez; ayni dilde saglayici cagrilmaz", async () => {
    const id = await booking();
    await svc.send(actor("guestA"), id, "valizim nerede", { lang: "tr" });
    await flush();
    calls.length = 0;
    // Ayni dil: ceviri yok.
    const tr = await svc.getThread(actor("ownerA", "PARTNER"), id, { lang: "tr" });
    expect(tr.messages[0]).toMatchObject({ translated: false, text: "valizim nerede" });
    expect(calls).toHaveLength(0);
    // Farkli dil: bir kez cevrilir, ikinci okuma onbellekten.
    const en1 = await svc.getThread(actor("staffA"), id, { lang: "en" });
    expect(en1.messages[0]).toMatchObject({ translated: true, text: "[en] valizim nerede", original: "valizim nerede" });
    const en2 = await svc.getThread(actor("ownerA", "PARTNER"), id, { lang: "en" });
    expect(en2.messages[0].text).toBe("[en] valizim nerede");
    expect(calls).toHaveLength(1);
    const msgId = en1.messages[0].id;
    expect(await prisma.bookingMessageTranslation.count({ where: { messageId: msgId } })).toBe(1);
    const row = await prisma.bookingMessage.findUnique({ where: { id: msgId } });
    expect(row).toMatchObject({ sourceLang: "tr", sourceLangDetected: true });
    expect((await translation.monthlyUsage()).thisMonth).toBeGreaterThanOrEqual("valizim nerede".length);
  });

  it("ceviri hatasi: gonderim basarili, okuma orijinali gosterir", async () => {
    const id = await booking();
    fail = new Error("google down");
    const sent = await svc.send(actor("guestA"), id, "kapida bekliyorum", { lang: "tr" });
    expect(sent.ok).toBe(true);
    const r = await svc.getThread(actor("ownerA", "PARTNER"), id, { lang: "de" });
    expect(r.ok).toBe(true);
    expect(r.messages[0]).toMatchObject({ translated: false, text: "kapida bekliyorum" });
  });

  it("okunmamis sayilari: kisi basina, kendi mesaji ve gizli mesaj sayilmaz", async () => {
    const id = await booking();
    // Yazan taraf konusmayi okumus sayilir: once misafir, sonra dukkan yazar.
    const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000);
    await svc.send(actor("guestA"), id, "bir", { lang: "tr", now: at(0) });
    await svc.send(actor("ownerA", "PARTNER"), id, "iki", { lang: "tr", now: at(1) });
    await svc.send(actor("ownerA", "PARTNER"), id, "uc", { lang: "tr", now: at(2) });
    expect((await svc.unreadCounts(actor("guestA"), "guest"))[id]).toBe(2);
    // Personel okumadi; sahibin okumasi personelin sayisini dusurmez.
    expect((await svc.unreadCounts(actor("staffA"), "partner", { bookingIds: [id] }))[id]).toBe(1);
    await svc.getThread(actor("ownerA", "PARTNER"), id, { lang: "tr" });
    expect((await svc.unreadCounts(actor("ownerA", "PARTNER"), "partner", { bookingIds: [id] }))[id]).toBeUndefined();
    expect((await svc.unreadCounts(actor("staffA"), "partner", { bookingIds: [id] }))[id]).toBe(1);
    expect((await svc.unreadCounts(actor("staffB"), "partner", { bookingIds: [id] }))[id]).toBeUndefined();
    await svc.getThread(actor("guestA"), id, { lang: "tr" });
    expect((await svc.unreadCounts(actor("guestA"), "guest"))[id]).toBeUndefined();
  });

  it("sikayet: bir kisi bir kez sayilir, kendi mesajini bildiremez; yonetici gizler ve kuyruk temizlenir", async () => {
    const id = await booking();
    const sent = await svc.send(actor("ownerA", "PARTNER"), id, "kaba bir soz", { lang: "tr" });
    const mid = sent.message.id;
    expect((await svc.report(actor("ownerA", "PARTNER"), mid, { reason: "SPAM" })).reason).toBe("forbidden");
    expect((await svc.report(actor("guestA"), mid, { reason: "NOPE" })).reason).toBe("invalid_reason");
    expect((await svc.report(actor("guestB"), mid, { reason: "SPAM" })).reason).toBe("not_found");
    expect((await svc.report(actor("guestA"), mid, { reason: "OFFENSIVE", note: "hakaret" })).ok).toBe(true);
    expect((await svc.report(actor("guestA"), mid, { reason: "OFFENSIVE" })).ok).toBe(true);
    expect((await prisma.bookingMessage.findUnique({ where: { id: mid } })).openReportCount).toBe(1);
    const queue = await svc.listForAdmin("reported");
    expect(queue.find((q: { id: string }) => q.id === mid)).toMatchObject({ openReportCount: 1, reports: [{ reason: "OFFENSIVE", note: "hakaret" }] });

    expect((await svc.moderate(actor("guestA"), mid, { action: "hide" })).reason).toBe("forbidden");
    expect((await svc.moderate({ id: users.admin, role: "ADMIN" }, mid, { action: "hide", reason: "hakaret" })).ok).toBe(true);
    expect(h.audit.mock.calls.some(([x]) => x.action === "booking_message.hide" && x.entityId === mid)).toBe(true);
    const guestView = await svc.getThread(actor("guestA"), id, { lang: "tr" });
    expect(guestView.messages[0]).toMatchObject({ hidden: true, text: null, canReport: false });
    const adminView = await svc.getThread(actor("admin", "ADMIN"), id, { lang: "tr" });
    expect(adminView.messages[0]).toMatchObject({ hidden: true, text: "kaba bir soz" });
    expect((await svc.listForAdmin("reported")).some((q: { id: string }) => q.id === mid)).toBe(false);
    expect((await svc.listForAdmin("hidden")).some((q: { id: string }) => q.id === mid)).toBe(true);
    expect(await prisma.bookingMessageReport.count({ where: { messageId: mid, resolvedAt: null } })).toBe(0);
  });

  it("engel: misafir-dukkan ciftinin tum rezervasyonlarinda iki taraf da yazamaz; yalniz engelleyen kaldirir", async () => {
    const id1 = await booking();
    const id2 = await booking();
    await svc.send(actor("ownerA", "PARTNER"), id1, "merhaba", { lang: "tr" });
    await flush();
    h.notify.mockClear();
    expect((await svc.setBlock(actor("guestA"), id1, true)).ok).toBe(true);
    expect((await svc.send(actor("staffA"), id2, "x", { lang: "tr" })).reason).toBe("blocked");
    expect((await svc.send(actor("guestA"), id2, "x", { lang: "tr" })).reason).toBe("blocked");
    const partnerView = await svc.getThread(actor("ownerA", "PARTNER"), id1, { lang: "tr" });
    expect(partnerView).toMatchObject({ readOnlyReason: "blocked", blockedByOther: true, blockedByMe: false });
    expect(partnerView.messages).toHaveLength(1);
    // Dukkanin "kaldir"i misafirin engelini kaldirmaz.
    await svc.setBlock(actor("ownerA", "PARTNER"), id1, false);
    expect((await svc.send(actor("ownerA", "PARTNER"), id1, "x", { lang: "tr" })).reason).toBe("blocked");
    const msg = await prisma.bookingMessage.findFirst({ where: { thread: { bookingId: id1 } } });
    await svc.notifyNewMessage(msg.id);
    expect(h.notify).not.toHaveBeenCalled();
    expect((await svc.setBlock(actor("guestA"), id1, false)).ok).toBe(true);
    expect((await svc.send(actor("ownerA", "PARTNER"), id1, "tekrar merhaba", { lang: "tr" })).ok).toBe(true);
  });

  it("e-posta ozeti: 15 dk okunmamis mesaj icin konusma basina tek e-posta, ikinci turda yeniden yok", async () => {
    const id = await booking();
    const t0 = new Date(Date.now() - 30 * 60_000);
    await svc.send(actor("ownerA", "PARTNER"), id, "valiziniz hazir", { lang: "tr", now: t0 });
    await svc.send(actor("ownerA", "PARTNER"), id, "kapi 22'de kapanir", { lang: "tr", now: new Date(t0.getTime() + 60_000) });
    await flush();
    await svc.runEmailDigest();
    const mine = h.digest.mock.calls.filter(([x]) => x.bookingId === id);
    expect(mine).toHaveLength(1);
    expect(mine[0][0]).toMatchObject({ email: `guestA-${suf}@test.local`, audience: "guest", count: 2 });
    h.digest.mockClear();
    await svc.runEmailDigest();
    expect(h.digest.mock.calls.filter(([x]) => x.bookingId === id)).toHaveLength(0);
  });

  it("hesap silme: mesajlar kalir (gonderen anonim), katilimci/sikayet/engel satirlari silinir", async () => {
    const guest = (await prisma.user.create({ data: { email: `erase-${suf}@test.local`, role: "GUEST", name: "Silinecek" } })).id;
    users.erase = guest;
    const id = await booking({ guestId: guest, status: "CHECKED_OUT", checkedOutAt: new Date() });
    await svc.send({ id: guest, role: "GUEST" }, id, "gorusuruz", { lang: "tr" });
    const p = await svc.send(actor("ownerA", "PARTNER"), id, "iyi yolculuklar", { lang: "tr" });
    await svc.report({ id: guest, role: "GUEST" }, p.message.id, { reason: "OTHER" });
    await svc.setBlock({ id: guest, role: "GUEST" }, id, true);
    await flush();
    expect(await privacy.anonymizeSelf({ userId: guest, role: "GUEST", ip: null })).toEqual({ ok: true });
    expect(await prisma.bookingThreadParticipant.count({ where: { userId: guest } })).toBe(0);
    expect(await prisma.bookingMessageReport.count({ where: { userId: guest } })).toBe(0);
    expect(await prisma.bookingMessageBlock.count({ where: { guestId: guest } })).toBe(0);
    const kept = await prisma.bookingMessage.findMany({ where: { thread: { bookingId: id } }, include: { sender: true } });
    expect(kept).toHaveLength(2);
    const own = kept.find((m: { senderRole: string }) => m.senderRole === "GUEST");
    expect(own.sender?.name ?? null).not.toBe("Silinecek");
  });
});
