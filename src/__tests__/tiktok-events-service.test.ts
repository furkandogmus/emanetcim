import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  booking: { findUnique: vi.fn() },
  featureFlag: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ default: db }));
vi.mock("@/lib/logger", () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { invalidateFeatureFlagsCache } from "@/services/FeatureFlagService";
import { isTikTokTrackingEnabled, tiktokEventsService } from "@/services/TikTokEventsService";
import { placeOrderEventId } from "@/lib/marketing-consent";

const booking = { id: "b1", shopId: "shop-1", guestId: "u1", totalPrice: 240 };
const guest = { id: "u1", email: "test@example.com" };
const marketing = {
  consentAt: new Date(),
  tiktokClickId: "CLICK_ID_123",
  tiktokBrowserId: "TTP_ID_1234",
  ip: "203.0.113.5",
  userAgent: "UA/1",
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

describe("PlaceAnOrder (sunucu)", () => {
  it("bayrak + onay + anahtar: olay gider, event_id tarayiciyla ayni", async () => {
    await tiktokEventsService.trackPlaceAnOrder(booking, guest, marketing);
    expect(fetchMock).toHaveBeenCalledOnce();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.data[0].event).toBe("PlaceAnOrder");
    // Tarayici `CheckoutClient` ayni yardimciyla uretir: TikTok ikisini tek olay sayar.
    expect(body.data[0].event_id).toBe(placeOrderEventId("b1"));
    expect(body.data[0].properties).toEqual({ value: 240, currency: "TRY", content_id: "shop-1", content_type: "product" });
    expect(body.data[0].user.ttclid).toBe("CLICK_ID_123");
    expect(body.data[0].user.ip).toBe("203.0.113.5");
    expect(body.data[0].user.phone).toHaveLength(64);
  });

  it("bayrak kapaliyken onay ve anahtar olsa da gitmez", async () => {
    flag(false);
    await tiktokEventsService.trackPlaceAnOrder(booking, guest, marketing);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("onay yoksa gitmez", async () => {
    await tiktokEventsService.trackPlaceAnOrder(booking, guest, null);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("anahtar yoksa gitmez", async () => {
    vi.stubEnv("TIKTOK_EVENTS_ACCESS_TOKEN", "");
    await tiktokEventsService.trackPlaceAnOrder(booking, guest, marketing);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("TikTok hatasi firlatmaz", async () => {
    fetchMock.mockRejectedValue(new Error("tiktok_events_api_timeout_after_3000ms"));
    await expect(tiktokEventsService.trackPlaceAnOrder(booking, guest, marketing)).resolves.toBeUndefined();
  });
});

describe("CompletePayment (yalnizca sunucu)", () => {
  const row = {
    ...booking,
    marketingConsentAt: new Date(),
    tiktokClickId: "CLICK_ID_123",
    tiktokBrowserId: null,
    guest: { email: "test@example.com", phone: "5551234567" },
  };

  it("onayli rezervasyonda gider", async () => {
    db.booking.findUnique.mockResolvedValue(row);
    await tiktokEventsService.trackCompletePayment("b1");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.data[0]).toMatchObject({ event: "CompletePayment", event_id: "complete-payment-b1" });
    expect(body.data[0].properties.value).toBe(240);
    // Tezgahtaki IP/tarayici esnafin: gonderilmez.
    expect(body.data[0].user).not.toHaveProperty("ip");
  });

  it("onaysiz rezervasyonda gitmez", async () => {
    db.booking.findUnique.mockResolvedValue({ ...row, marketingConsentAt: null });
    await tiktokEventsService.trackCompletePayment("b1");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("bayrak kapaliyken veritabanina bile bakmaz", async () => {
    flag(false);
    await tiktokEventsService.trackCompletePayment("b1");
    expect(db.booking.findUnique).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
