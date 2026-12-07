import { describe, it, expect, vi, afterEach } from "vitest";
import {
  TIKTOK_EVENTS_API_URL,
  buildTikTokUser,
  normalizeEmail,
  normalizePhoneE164,
  sendTikTokEvents,
  sha256Hex,
  tiktokServerConfig,
} from "@/lib/tiktok-events-api";

/*
  Bilinen SHA-256 vektorleri (`printf '%s' <deger> | shasum -a 256` ile uretildi).
  "abc" FIPS 180-2 ornegidir; digerleri normallestirmenin sonucunu sabitler.
*/
const SHA_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const SHA_EMAIL = "973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b"; // test@example.com
const SHA_PHONE = "55f5bd874b90b8fb553a33719645d894260cc2fe78aad018135d6b85bdd8db5f"; // +905551234567
const SHA_USER = "6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090"; // abc123

const config = { accessToken: "tok", pixelId: "CPIXEL123", testEventCode: null };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PII hash'leme", () => {
  it("SHA-256 bilinen vektorleri", () => {
    expect(sha256Hex("abc")).toBe(SHA_ABC);
    expect(sha256Hex("+905551234567")).toBe(SHA_PHONE);
    expect(sha256Hex("test@example.com")).toBe(SHA_EMAIL);
    expect(sha256Hex("abc123")).toBe(SHA_USER);
  });

  it("e-posta kirpilir ve kucuk harfe cekilir", () => {
    expect(normalizeEmail("  Test@Example.COM ")).toBe("test@example.com");
    expect(buildTikTokUser({ email: "  Test@Example.COM " }).email).toBe(SHA_EMAIL);
    expect(normalizeEmail("bozuk")).toBeNull();
  });

  it("telefon E.164: 10 haneli TR, 0'li TR, +90'li ve yabanci", () => {
    expect(normalizePhoneE164("5551234567")).toBe("+905551234567");
    expect(normalizePhoneE164("0555 123 45 67")).toBe("+905551234567");
    expect(normalizePhoneE164("+90 555 123 45 67")).toBe("+905551234567");
    expect(normalizePhoneE164("+44 20 7946 0958")).toBe("+442079460958");
    expect(normalizePhoneE164("12345")).toBeNull();
    expect(buildTikTokUser({ phone: "5551234567" }).phone).toBe(SHA_PHONE);
    expect(buildTikTokUser({ phone: "+90 555 123 45 67" }).phone).toBe(SHA_PHONE);
  });

  it("ham e-posta, telefon ya da kullanici kimligi govdede gecmez", () => {
    const user = buildTikTokUser({ userId: "abc123", email: "test@example.com", phone: "5551234567" });
    expect(user.external_id).toBe(SHA_USER);
    const json = JSON.stringify(user);
    expect(json).not.toContain("test@example.com");
    expect(json).not.toContain("5551234567");
    expect(json).not.toContain("abc123");
  });

  it("bos alan yazilmaz", () => {
    expect(buildTikTokUser({ email: null, phone: undefined, ttclid: null })).toEqual({});
  });
});

describe("yapilandirma", () => {
  it("anahtar ya da pixel bossa null", () => {
    expect(tiktokServerConfig({} as NodeJS.ProcessEnv)).toBeNull();
    expect(tiktokServerConfig({ TIKTOK_EVENTS_ACCESS_TOKEN: "x" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(tiktokServerConfig({ TIKTOK_PIXEL_ID: "P" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(
      tiktokServerConfig({ TIKTOK_EVENTS_ACCESS_TOKEN: "x", TIKTOK_PIXEL_ID: "P", TIKTOK_TEST_EVENT_CODE: " T1 " } as unknown as NodeJS.ProcessEnv),
    ).toEqual({ accessToken: "x", pixelId: "P", testEventCode: "T1" });
  });
});

describe("sendTikTokEvents", () => {
  it("v1.3 ucuna dogru basliklar ve govde bicimiyle gider", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, message: "OK" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendTikTokEvents({ ...config, testEventCode: "TEST123" }, [
      {
        event: "Purchase",
        eventId: "purchase-b1",
        eventTime: new Date("2026-12-07T10:00:00Z"),
        user: { userId: "abc123", email: "Test@Example.com", ttclid: "CLICK_ID_123", ttp: "TTP_ID_1234", ip: "203.0.113.5", userAgent: "UA/1" },
        properties: {
          value: 240,
          currency: "TRY",
          content_type: "product",
          contents: [{ content_id: "shop-1", content_type: "product" }],
        },
        page: { url: "https://bagajpark.com/tr/checkout/shop-1", referrer: "https://www.tiktok.com/" },
      },
    ]);

    expect(res).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(TIKTOK_EVENTS_API_URL);
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "Access-Token": "tok", "Content-Type": "application/json" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body)).toEqual({
      event_source: "web",
      event_source_id: "CPIXEL123",
      test_event_code: "TEST123",
      data: [
        {
          event: "Purchase",
          event_time: 1796637600,
          event_id: "purchase-b1",
          user: {
            email: SHA_EMAIL,
            external_id: SHA_USER,
            ttclid: "CLICK_ID_123",
            ttp: "TTP_ID_1234",
            ip: "203.0.113.5",
            user_agent: "UA/1",
          },
          properties: {
            value: 240,
            currency: "TRY",
            content_type: "product",
            contents: [{ content_id: "shop-1", content_type: "product" }],
          },
          page: { url: "https://bagajpark.com/tr/checkout/shop-1", referrer: "https://www.tiktok.com/" },
        },
      ],
    });
  });

  it("test kodu yoksa alan hic yazilmaz", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await sendTikTokEvents(config, [
      { event: "Purchase", eventId: "e", eventTime: new Date(0), user: {} },
    ]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty("test_event_code");
  });

  it("HTTP 200 + code != 0 red sayilir", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 40001 }), { status: 200 })));
    const res = await sendTikTokEvents(config, [{ event: "Search", eventId: "e", eventTime: new Date(0), user: {} }]);
    expect(res).toEqual({ ok: false, reason: "code_40001" });
  });
});

describe("marketingAttributionFromCookies", () => {
  const req = { ip: "203.0.113.5", userAgent: "UA/1" };

  it("onay cerezi yoksa ttclid cerezi olsa da null", async () => {
    const { marketingAttributionFromCookies } = await import("@/lib/booking-source");
    const jar: Record<string, string> = { bp_ttclid: "CLICK_ID_123" };
    expect(marketingAttributionFromCookies((n) => jar[n], req)).toBeNull();
  });

  it("onayla ttclid ve _ttp okunur, bozuk deger dusurulur", async () => {
    const { marketingAttributionFromCookies } = await import("@/lib/booking-source");
    const jar: Record<string, string> = { bp_mkt: "1", bp_ttclid: "CLICK_ID_123", _ttp: "<script>" };
    expect(
      marketingAttributionFromCookies((n) => jar[n], {
        ...req,
        pageUrl: "https://bagajpark.com/tr/checkout/shop-1",
        referrer: "javascript:alert(1)",
      }),
    ).toMatchObject({
      tiktokClickId: "CLICK_ID_123",
      tiktokBrowserId: null,
      ip: "203.0.113.5",
      userAgent: "UA/1",
      pageUrl: "https://bagajpark.com/tr/checkout/shop-1",
      referrer: null,
    });
  });
});
