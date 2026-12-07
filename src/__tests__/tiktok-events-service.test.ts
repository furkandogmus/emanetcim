import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  featureFlag: { findMany: vi.fn() },
}));
const logger = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/db", () => ({ default: db }));
vi.mock("@/lib/logger", () => ({ default: logger }));

import { featureFlagService, invalidateFeatureFlagsCache } from "@/services/FeatureFlagService";
import {
  isTikTokTrackingEnabled,
  tiktokEventsService,
  warnOnPixelIdMismatch,
} from "@/services/TikTokEventsService";
import { purchaseEventId } from "@/lib/marketing-consent";

const booking = { id: "b1", shopId: "shop-1", totalPrice: 240 };
const guest = { id: "u1", email: "test@example.com" };
const marketing = {
  consentAt: new Date(),
  tiktokClickId: "CLICK_ID_123",
  tiktokBrowserId: "TTP_ID_1234",
  ip: "203.0.113.5",
  userAgent: "UA/1",
  pageUrl: "https://bagajpark.com/tr/checkout/shop-1",
  referrer: "https://www.tiktok.com/",
};

let fetchMock: ReturnType<typeof vi.fn>;

function flag(enabled: boolean | null) {
  db.featureFlag.findMany.mockResolvedValue(
    enabled === null ? [] : [{ key: "tiktok_tracking", enabled, rolloutPct: 100, allowedUserIds: null }],
  );
}

beforeEach(() => {
  invalidateFeatureFlagsCache();
  vi.stubEnv("TIKTOK_EVENTS_ACCESS_TOKEN", "tok");
  vi.stubEnv("TIKTOK_PIXEL_ID", "CPIXEL123");
  fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0 }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  db.user.findUnique.mockResolvedValue({ phone: "5551234567" });
  flag(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("tiktok_tracking bayragi", () => {
  it("satir yoksa KAPALI", async () => {
    flag(null);
    expect(await isTikTokTrackingEnabled()).toBe(false);
  });

  it("veritabani hatasinda firlatmaz, kapali doner", async () => {
    db.featureFlag.findMany.mockRejectedValue(new Error("no db"));
    expect(await isTikTokTrackingEnabled()).toBe(false);
  });
});

describe("FeatureFlagService basarisiz okuma onbellegi", () => {
  it("hata kisa sure onbellekte: ayni hata yeniden firlar, veritabani tekrar sorulmaz", async () => {
    vi.useFakeTimers();
    db.featureFlag.findMany.mockRejectedValueOnce(new Error("db down"));
    await expect(featureFlagService.isEnabled("x", {})).rejects.toThrow("db down");
    await expect(featureFlagService.isEnabled("x", {})).rejects.toThrow("db down");
    expect(db.featureFlag.findMany).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_001);
    await expect(featureFlagService.isEnabled("tiktok_tracking", {})).resolves.toBe(true);
    expect(db.featureFlag.findMany).toHaveBeenCalledTimes(2);
  });
});

describe("Purchase (sunucu)", () => {
  it("bayrak + onay + anahtar: olay gider, event_id tarayiciyla ayni, contents[] bicimi", async () => {
    await tiktokEventsService.trackPurchase(booking, guest, marketing, "Dukkan");
    expect(fetchMock).toHaveBeenCalledOnce();
    const ev = JSON.parse(fetchMock.mock.calls[0][1].body).data[0];
    expect(ev.event).toBe("Purchase");
    // Tarayici `CheckoutClient` ayni yardimciyla uretir: TikTok ikisini tek olay sayar.
    expect(ev.event_id).toBe(purchaseEventId("b1"));
    expect(ev.event_id).toBe("purchase-b1");
    expect(ev.properties).toEqual({
      value: 240,
      currency: "TRY",
      content_type: "product",
      contents: [{ content_id: "shop-1", content_type: "product", content_name: "Dukkan" }],
    });
    expect(ev.properties).not.toHaveProperty("content_id");
    expect(ev.page).toEqual({ url: marketing.pageUrl, referrer: marketing.referrer });
    expect(ev.user.ttclid).toBe("CLICK_ID_123");
    expect(ev.user.ip).toBe("203.0.113.5");
    expect(ev.user.phone).toHaveLength(64);
  });

  it("bayrak kapaliyken onay ve anahtar olsa da gitmez", async () => {
    flag(false);
    await tiktokEventsService.trackPurchase(booking, guest, marketing);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("onay yoksa gitmez", async () => {
    await tiktokEventsService.trackPurchase(booking, guest, null);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("anahtar yoksa gitmez", async () => {
    vi.stubEnv("TIKTOK_EVENTS_ACCESS_TOKEN", "");
    await tiktokEventsService.trackPurchase(booking, guest, marketing);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("TikTok hatasi firlatmaz", async () => {
    fetchMock.mockRejectedValue(new Error("tiktok_events_api_timeout_after_3000ms"));
    await expect(tiktokEventsService.trackPurchase(booking, guest, marketing)).resolves.toBeUndefined();
  });

  it("teslim icin ikinci bir olay metodu yok", () => {
    expect("trackCompletePayment" in tiktokEventsService).toBe(false);
  });
});

describe("pixel kimligi uyusmazligi", () => {
  const config = { accessToken: "tok", pixelId: "CPIXEL123", testEventCode: null };

  it("tarayici ve sunucu pixel'i farkliysa uyarir", () => {
    expect(warnOnPixelIdMismatch(config, { NEXT_PUBLIC_TIKTOK_PIXEL_ID: "COTHER999" } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      { browserPixel: "COTHER999", serverPixel: "CPIXEL123" },
      "tiktok_pixel_id_mismatch",
    );
  });

  it("ayni ya da tarayici bossa uyarmaz", () => {
    expect(warnOnPixelIdMismatch(config, { NEXT_PUBLIC_TIKTOK_PIXEL_ID: "CPIXEL123" } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(warnOnPixelIdMismatch(config, {} as NodeJS.ProcessEnv)).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
