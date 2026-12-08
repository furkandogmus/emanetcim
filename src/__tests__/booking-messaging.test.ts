/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  fetch: vi.fn(),
  user: { id: "u1", role: "GUEST" } as { id: string; role: string; impersonatedBy?: string },
  svc: {
    getThread: vi.fn(),
    send: vi.fn(),
    unreadCounts: vi.fn(),
    isEnabledAnywhere: vi.fn(async () => true),
  },
  findMany: vi.fn(async () => [] as unknown[]),
  createMany: vi.fn(async () => ({ count: 0 })),
  updateMany: vi.fn(async () => ({ count: 0 })),
  aggregate: vi.fn(async () => ({ _sum: { chars: 0 } })),
  logError: vi.fn(),
}));

vi.mock("@/lib/async-timeout", () => ({ fetchWithTimeout: m.fetch }));
vi.mock("@/lib/mobile-auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/mobile-auth")>()),
  requireMobileUser: vi.fn(async () => ({ user: m.user })),
}));
vi.mock("@/services/BookingMessageService", () => ({ bookingMessageService: m.svc }));
vi.mock("@/lib/db", () => ({
  default: {
    bookingMessageTranslation: { findMany: m.findMany, createMany: m.createMany, aggregate: m.aggregate },
    bookingMessage: { updateMany: m.updateMany },
  },
}));
vi.mock("@/lib/logger", () => ({ default: { error: m.logError, warn: vi.fn(), info: vi.fn() } }));

import { GoogleTranslationProvider, GOOGLE_TRANSLATE_URL } from "@/lib/translation/google";
import { TranslationAccessDeniedError, __setTranslationProviderForTests } from "@/lib/translation";
import { BookingMessageTranslationService, __resetTranslationPause } from "@/services/BookingMessageTranslationService";
import {
  messageWindowClosesAt,
  messageWindowOpen,
  sameLanguage,
  messagePreview,
  normalizeMessageBody,
  looksTurkish,
  messageTranslationTarget,
  SHOP_MESSAGE_LANG,
} from "@/lib/booking-messaging";
import { toMobileBookingThread, toMobileMessageUnread } from "@/lib/mobile-dto";
import * as threadRoute from "@/app/api/mobile/bookings/[id]/messages/route";
import * as unreadRoute from "@/app/api/mobile/messages/unread/route";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  vi.clearAllMocks();
  __resetTranslationPause();
  __setTranslationProviderForTests(null);
  m.user = { id: "u1", role: "GUEST" };
  m.findMany.mockResolvedValue([]);
  m.aggregate.mockResolvedValue({ _sum: { chars: 0 } });
  delete process.env.TRANSLATE_MONTHLY_CHAR_BUDGET;
});

describe("Google Translate v2 adaptoru", () => {
  it("istek: POST, anahtar baslikta (URL'de degil), q dizi, format text", async () => {
    m.fetch.mockResolvedValue(json(200, { data: { translations: [{ translatedText: "Is my suitcase ready?", detectedSourceLanguage: "tr" }] } }));
    const out = await new GoogleTranslationProvider("k-123").translate(["Valizim hazır mı?"], "en");
    expect(out).toEqual([{ text: "Is my suitcase ready?", detectedLang: "tr" }]);
    const [url, init] = m.fetch.mock.calls[0];
    expect(url).toBe(GOOGLE_TRANSLATE_URL);
    expect(url).not.toContain("k-123");
    expect(init.method).toBe("POST");
    expect(init.headers["x-goog-api-key"]).toBe("k-123");
    expect(JSON.parse(init.body)).toMatchObject({ q: ["Valizim hazır mı?"], target: "en", format: "text" });
    expect(JSON.parse(init.body)).not.toHaveProperty("source");
  });

  it("403 (IP/API kisiti) ayri hata turu; diger hatalar genel", async () => {
    m.fetch.mockResolvedValue(json(403, { error: { status: "PERMISSION_DENIED", details: [{ reason: "ACCESS_DENIED" }] } }));
    await expect(new GoogleTranslationProvider("k").translate(["a"], "en")).rejects.toBeInstanceOf(TranslationAccessDeniedError);
    m.fetch.mockResolvedValue(json(500, {}));
    await expect(new GoogleTranslationProvider("k").translate(["a"], "en")).rejects.toThrow("google_translate_http_500");
    m.fetch.mockResolvedValue(json(200, { data: { translations: [] } }));
    await expect(new GoogleTranslationProvider("k").translate(["a"], "en")).rejects.toThrow("bad_response");
  });
});

describe("ceviri servisi", () => {
  const msg = { id: "m1", body: "merhaba", sourceLang: "tr", sourceLangDetected: false };

  it("dili algilanmis ve hedefle ayni mesajda saglayici da DB de sorulmaz", async () => {
    const translate = vi.fn();
    __setTranslationProviderForTests({ id: "fake", enabled: true, translate });
    const out = await new BookingMessageTranslationService().translationsFor([{ ...msg, sourceLangDetected: true }], "tr");
    expect(out.size).toBe(0);
    expect(translate).not.toHaveBeenCalled();
    expect(m.findMany).not.toHaveBeenCalled();
    expect(sameLanguage("tr-TR", "tr")).toBe(true);
  });

  it("Turkce uygulamayla Ingilizce yazilan mesaj Turk esnafa cevrilir (gonderenin diline guvenilmez)", async () => {
    const translate = vi.fn(async () => [{ text: "Bavulumu 18:00'de alabilir miyim?", detectedLang: "en" }]);
    __setTranslationProviderForTests({ id: "fake", enabled: true, translate });
    const out = await new BookingMessageTranslationService().translationsFor(
      [{ id: "m1", body: "Can I pick up my bag at 6pm?", sourceLang: "tr", sourceLangDetected: false }],
      "tr",
    );
    expect(translate).toHaveBeenCalledWith(["Can I pick up my bag at 6pm?"], "tr");
    expect(out.get("m1")?.text).toBe("Bavulumu 18:00'de alabilir miyim?");
    expect(m.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["m1"] } }, data: { sourceLang: "en", sourceLangDetected: true } });
  });

  it("ayni dilde oldugu anlasilan mesajin onbellek satiri 'cevrildi' gosterilmez", async () => {
    const translate = vi.fn();
    __setTranslationProviderForTests({ id: "fake", enabled: true, translate });
    m.findMany.mockResolvedValue([{ messageId: "m1", text: "merhaba", provider: "fake" }]);
    const out = await new BookingMessageTranslationService().translationsFor([msg], "tr");
    expect(out.size).toBe(0);
    expect(translate).not.toHaveBeenCalled();
  });

  it("onbellekteki ceviri saglayiciya gitmez", async () => {
    const translate = vi.fn();
    __setTranslationProviderForTests({ id: "fake", enabled: true, translate });
    m.findMany.mockResolvedValue([{ messageId: "m1", text: "hello", provider: "fake" }]);
    const out = await new BookingMessageTranslationService().translationsFor([msg], "en");
    expect(out.get("m1")?.text).toBe("hello");
    expect(translate).not.toHaveBeenCalled();
  });

  it("reddedilen anahtar: bir kez error loglanir, orijinal gosterilir, saglayici dinlenir", async () => {
    const translate = vi.fn(async () => {
      throw new TranslationAccessDeniedError("ACCESS_DENIED");
    });
    __setTranslationProviderForTests({ id: "google", enabled: true, translate });
    const svc = new BookingMessageTranslationService();
    const now = new Date();
    expect((await svc.translationsFor([msg], "en", now)).size).toBe(0);
    expect((await svc.translationsFor([msg], "en", new Date(now.getTime() + 1000))).size).toBe(0);
    expect(translate).toHaveBeenCalledTimes(1);
    // Dinlenme bitince yeniden dener ama ayni sebebi ikinci kez loglamaz.
    await svc.translationsFor([msg], "en", new Date(now.getTime() + 11 * 60_000));
    expect(translate).toHaveBeenCalledTimes(2);
    expect(m.logError).toHaveBeenCalledTimes(1);
    expect(String(m.logError.mock.calls[0][1])).toContain("booking_message_translate_key_denied");
    expect(m.createMany).not.toHaveBeenCalled();
  });

  it("algilanan dil hedefle ayniysa satir maliyet icin yazilir ama 'cevrildi' gosterilmez", async () => {
    __setTranslationProviderForTests({
      id: "fake",
      enabled: true,
      translate: vi.fn(async () => [{ text: "hello", detectedLang: "en" }]),
    });
    const out = await new BookingMessageTranslationService().translationsFor([{ ...msg, body: "hello" }], "en");
    // sourceLang tr (gonderenin dili) ama metin aslinda Ingilizce.
    expect(out.size).toBe(0);
    expect(m.createMany).toHaveBeenCalledWith({
      data: [{ messageId: "m1", targetLang: "en", text: "hello", provider: "fake", chars: 5 }],
      skipDuplicates: true,
    });
    expect(m.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["m1"] } }, data: { sourceLang: "en", sourceLangDetected: true } });
  });
});

describe("esnaf tarafi Turkce ve yerel dil kontrolu", () => {
  it("esnaf ekibi icin hedef dukkan dili (tr), misafir ve yonetici icin kendi dili", () => {
    expect(SHOP_MESSAGE_LANG).toBe("tr");
    expect(messageTranslationTarget("partner", "en")).toBe("tr");
    expect(messageTranslationTarget("guest", "de")).toBe("de");
    expect(messageTranslationTarget("admin", "en")).toBe("en");
  });

  it("looksTurkish: Turkce harf ya da sik kelimeler evet, Ingilizce ve kararsiz kisa metin hayir", () => {
    expect(looksTurkish("Bavulumu saat 6'da alabilir miyim?")).toBe(true);
    expect(looksTurkish("tamam tesekkurler")).toBe(true);
    expect(looksTurkish("Iyi günler, şimdi geliyorum")).toBe(true);
    expect(looksTurkish("merhaba")).toBe(true);
    expect(looksTurkish("Can I pick up my bag at 6pm?")).toBe(false);
    expect(looksTurkish("Hello, is the shop open?")).toBe(false);
    expect(looksTurkish("ok")).toBe(false);
    expect(looksTurkish("Danke schön")).toBe(false);
  });

  it("Turkce oldugu yerelde anlasilan mesaj esnafa saglayiciya gitmeden orijinal gosterilir", async () => {
    const translate = vi.fn();
    __setTranslationProviderForTests({ id: "fake", enabled: true, translate });
    const msg = { id: "m9", body: "Bavulumu saat 6'da alabilir miyim?", sourceLang: "en", sourceLangDetected: false };
    const out = await new BookingMessageTranslationService().translationsFor([msg], "tr");
    expect(out.size).toBe(0);
    expect(translate).not.toHaveBeenCalled();
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["m9"] }, sourceLangDetected: false },
      data: { sourceLang: "tr", sourceLangDetected: true },
    });
  });

  it("saglayici metni aynen dondururse (ok, kod, emoji) 'cevrildi' gosterilmez", async () => {
    __setTranslationProviderForTests({ id: "fake", enabled: true, translate: vi.fn(async () => [{ text: "m4", detectedLang: "en" }]) });
    const out = await new BookingMessageTranslationService().translationsFor(
      [{ id: "m7", body: "m4", sourceLang: "tr", sourceLangDetected: false }],
      "tr",
    );
    expect(out.size).toBe(0);
  });

  it("ayni dil cikan mesajin onbellek satirina orijinal yazilir (es zamanli okuyucu 'cevrildi' gormez)", async () => {
    __setTranslationProviderForTests({ id: "fake", enabled: true, translate: vi.fn(async () => [{ text: "[tr] gec", detectedLang: "tr" }]) });
    await new BookingMessageTranslationService().translationsFor([{ id: "m6", body: "gec", sourceLang: "en", sourceLangDetected: false }], "tr");
    expect(m.createMany).toHaveBeenCalledWith({
      data: [{ messageId: "m6", targetLang: "tr", text: "gec", provider: "fake", chars: 3 }],
      skipDuplicates: true,
    });
  });

  it("Turkce mesaj Ingilizce okuyan misafire yine cevrilir", async () => {
    const translate = vi.fn(async () => [{ text: "Can I pick up my bag at 6?", detectedLang: "tr" }]);
    __setTranslationProviderForTests({ id: "fake", enabled: true, translate });
    const msg = { id: "m8", body: "Bavulumu saat 6'da alabilir miyim?", sourceLang: "tr", sourceLangDetected: false };
    const out = await new BookingMessageTranslationService().translationsFor([msg], "en");
    expect(out.get("m8")?.text).toBe("Can I pick up my bag at 6?");
  });
});

describe("aylik ceviri butcesi", () => {
  const msg = { id: "m1", body: "merhaba dunya", sourceLang: "tr", sourceLangDetected: false };

  it("ay toplami + istek butceyi asarsa saglayici cagrilmaz; ayda bir kez loglanir", async () => {
    process.env.TRANSLATE_MONTHLY_CHAR_BUDGET = "100";
    m.aggregate.mockResolvedValue({ _sum: { chars: 95 } });
    const translate = vi.fn();
    __setTranslationProviderForTests({ id: "google", enabled: true, translate });
    const svc = new BookingMessageTranslationService();
    expect((await svc.translationsFor([msg], "en")).size).toBe(0);
    expect((await svc.translationsFor([{ ...msg, id: "m2" }], "en")).size).toBe(0);
    expect(translate).not.toHaveBeenCalled();
    expect(m.logError).toHaveBeenCalledTimes(1);
    expect(String(m.logError.mock.calls[0][1])).toContain("budget_exhausted");
  });

  it("butce altinda cevrilir; varsayilan 400.000 ve yonetici ozetinde gorunur", async () => {
    const translate = vi.fn(async (texts: string[]) => texts.map((t) => ({ text: `en:${t}`, detectedLang: "tr" })));
    __setTranslationProviderForTests({ id: "google", enabled: true, translate });
    const svc = new BookingMessageTranslationService();
    expect((await svc.translationsFor([msg], "en")).get("m1")?.text).toBe("en:merhaba dunya");
    expect((await svc.monthlyUsage()).budget).toBe(400_000);
  });
});

describe("yazma penceresi", () => {
  const base = { checkOutTime: new Date("2026-12-01T10:00:00Z"), checkedOutAt: null, cancelledAt: null };
  it("teslim: teslim anindan 14 gun; suren rezervasyon acik; iptal: iptal olayi + 14 gun (yoksa rezerve bitis)", () => {
    const out = { ...base, status: "CHECKED_OUT", checkedOutAt: new Date("2026-12-02T10:00:00Z") };
    expect(messageWindowClosesAt(out)?.toISOString()).toBe("2026-12-16T10:00:00.000Z");
    expect(messageWindowOpen(out, new Date("2026-12-16T09:59:00Z"))).toBe(true);
    expect(messageWindowOpen(out, new Date("2026-12-16T10:00:00Z"))).toBe(false);
    expect(messageWindowClosesAt({ ...base, status: "CHECKED_IN" }, new Date("2026-12-10T00:00:00Z"))).toBeNull();
    const cancelled = { ...base, status: "CANCELLED", cancelledAt: new Date("2026-11-20T10:00:00Z") };
    expect(messageWindowClosesAt(cancelled)?.toISOString()).toBe("2026-12-04T10:00:00.000Z");
    expect(messageWindowClosesAt({ ...base, status: "CANCELLED" })?.toISOString()).toBe("2026-12-15T10:00:00.000Z");
  });
  it("yalniz gorunmez karakterden olusan govde bos sayilir", () => {
    expect(normalizeMessageBody(" \u200B\u200D\uFEFF\u2060 ")).toBe("");
    expect(normalizeMessageBody("  merhaba\u200B ")).toBe("merhaba\u200B");
    expect(normalizeMessageBody(42)).toBe("");
  });
  it("onizleme tek satir ve kirpik", () => {
    expect(messagePreview("a\n\n b", 10)).toBe("a b");
    expect(messagePreview("x".repeat(200), 10)).toHaveLength(10);
  });
});

describe("mobil DTO ve uclar", () => {
  const thread = {
    ok: true,
    bookingId: "b1",
    relation: "guest",
    guestAccount: true,
    canSend: true,
    readOnlyReason: null,
    closesAt: null,
    blockedByMe: false,
    blockedByOther: false,
    canBlock: true,
    counterpartName: "Dukkan",
    shopName: "Dukkan",
    serverTime: "2026-12-07T10:00:00.000Z",
    nextAfter: "2026-12-07T09:59:30.000Z",
    hasMore: false,
    pollIntervalMs: 5000,
    maxLength: 2000,
    messages: [
      { id: "m1", senderRole: "PARTNER", mine: false, text: "hello", original: "merhaba", translated: true, sourceLang: "tr", hidden: false, canReport: true, createdAt: "2026-12-07T09:00:00.000Z" },
    ],
  };

  it("thread govdesi: anahtar listesi sabit, 'ok' sizmaz, mesajda openReportCount yalniz yoneticide", () => {
    const dto = toMobileBookingThread(thread as never);
    expect(Object.keys(dto).sort()).toEqual(
      ["blockedByMe", "blockedByOther", "bookingId", "canBlock", "canSend", "closesAt", "counterpartName", "guestAccount", "hasMore", "maxLength", "messages", "nextAfter", "pollIntervalMs", "readOnlyReason", "relation", "serverTime", "shopName"].sort(),
    );
    expect(Object.keys(dto.messages[0]).sort()).toEqual(
      ["canReport", "createdAt", "hidden", "id", "mine", "original", "senderRole", "sourceLang", "text", "translated"].sort(),
    );
    expect(toMobileMessageUnread({ b1: 2, b2: 3 })).toEqual({ total: 5, bookings: [{ bookingId: "b1", unread: 2 }, { bookingId: "b2", unread: 3 }] });
  });

  const req = (url: string, init?: RequestInit) => new NextRequest(`https://bagajpark.com${url}`, init as never);
  const ctx = { params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) };

  it("GET: 200 + no-store; feature_disabled 404; gecersiz after 400", async () => {
    m.svc.getThread.mockResolvedValue(thread);
    const ok = (await threadRoute.GET(req("/api/mobile/bookings/x/messages?lang=en"), ctx))!;
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toBe("private, no-store");
    expect(m.svc.getThread.mock.calls[0][2]).toMatchObject({ lang: "en", after: null });
    m.svc.getThread.mockResolvedValue({ ok: false, reason: "feature_disabled" });
    const off = (await threadRoute.GET(req("/api/mobile/bookings/x/messages"), ctx))!;
    expect(off.status).toBe(404);
    expect(await off.json()).toEqual({ error: "feature_disabled" });
    const bad = (await threadRoute.GET(req("/api/mobile/bookings/x/messages?after=nope"), ctx))!;
    expect(bad.status).toBe(400);
    expect(((await threadRoute.GET(req("/api/mobile/bookings/x/messages?before=nope"), ctx))!).status).toBe(400);
    m.svc.getThread.mockResolvedValue(thread);
    await threadRoute.GET(req("/api/mobile/bookings/x/messages?before=2026-12-07T09:00:00.000Z"), ctx);
    expect(m.svc.getThread.mock.lastCall?.[2].before?.toISOString()).toBe("2026-12-07T09:00:00.000Z");
  });

  it("POST: 201; rate_limited 429; read_only 409; taklit oturumunda 403", async () => {
    const post = (body: unknown) => threadRoute.POST(req("/api/mobile/bookings/x/messages", { method: "POST", body: JSON.stringify(body) }), ctx);
    m.svc.send.mockResolvedValue({ ok: true, message: thread.messages[0] });
    expect((await post({ body: "selam" }))!.status).toBe(201);
    m.svc.send.mockResolvedValue({ ok: false, reason: "rate_limited" });
    expect((await post({ body: "selam" }))!.status).toBe(429);
    m.svc.send.mockResolvedValue({ ok: false, reason: "read_only" });
    expect((await post({ body: "selam" }))!.status).toBe(409);
    expect((await post({ nope: 1 }))!.status).toBe(400);
    // Idempotency-Key basligi servise gider; tekrar (replayed) 200 doner.
    m.svc.send.mockResolvedValue({ ok: true, replayed: true, message: thread.messages[0] });
    const replay = await threadRoute.POST(
      req("/api/mobile/bookings/x/messages", { method: "POST", body: JSON.stringify({ body: "selam" }), headers: { "Idempotency-Key": "abc12345-key" } }),
      ctx,
    );
    expect(replay!.status).toBe(200);
    expect(m.svc.send.mock.lastCall?.[3]).toMatchObject({ idempotencyKey: "abc12345-key" });
    m.svc.send.mockResolvedValue({ ok: false, reason: "invalid_data" });
    expect((await post({ body: "selam" }))!.status).toBe(400);
    m.user = { id: "u1", role: "GUEST", impersonatedBy: "admin1" };
    m.svc.send.mockClear();
    expect((await post({ body: "selam" }))!.status).toBe(403);
    expect(m.svc.send).not.toHaveBeenCalled();
  });

  it("okunmamis: bayrak kapaliysa 404 feature_disabled", async () => {
    m.svc.isEnabledAnywhere.mockResolvedValueOnce(false);
    const r = (await unreadRoute.GET(req("/api/mobile/messages/unread?side=guest")))!;
    expect(r.status).toBe(404);
    m.svc.unreadCounts.mockResolvedValue({ b1: 1 });
    const ok = (await unreadRoute.GET(req("/api/mobile/messages/unread?side=guest")))!;
    expect(await ok.json()).toEqual({ total: 1, bookings: [{ bookingId: "b1", unread: 1 }] });
  });
});
