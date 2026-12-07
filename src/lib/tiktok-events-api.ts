import { createHash } from "node:crypto";
import { fetchWithTimeout } from "@/lib/async-timeout";
import { normalizeTrGsm10 } from "@/lib/netgsm";
import type { TikTokEventName, TikTokEventProps } from "@/lib/tiktok-pixel";

/**
 * TikTok Events API (sunucu tarafi, v1.3). Bicim TikTok'un `event/track` ucu:
 * `{ event_source: "web", event_source_id: <pixel>, test_event_code?, data: [...] }`,
 * `Access-Token` basligi. Kisisel veri YALNIZCA normallestirilip SHA-256 ile gider.
 */
export const TIKTOK_EVENTS_API_URL = "https://business-api.tiktok.com/open_api/v1.3/event/track/";
/** Rezervasyon yolunu bekletmez (ates-unut); bu sure isteği gercekten iptal eder. */
export const TIKTOK_EVENTS_TIMEOUT_MS = 3000;

export type TikTokServerConfig = {
  accessToken: string;
  pixelId: string;
  testEventCode: string | null;
};

/** Iki deger de doluysa yapilandirilmis; biri bossa hicbir istek atilmaz. */
export function tiktokServerConfig(env: NodeJS.ProcessEnv = process.env): TikTokServerConfig | null {
  const accessToken = env.TIKTOK_EVENTS_ACCESS_TOKEN?.trim();
  const pixelId = env.TIKTOK_PIXEL_ID?.trim();
  if (!accessToken || !pixelId) return null;
  return { accessToken, pixelId, testEventCode: env.TIKTOK_TEST_EVENT_CODE?.trim() || null };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  const v = raw?.trim().toLowerCase();
  return v && v.includes("@") ? v : null;
}

/**
 * E.164 (`+905551234567`). Numaralar 10 hane saklanir (`5XXXXXXXXX`, bkz. `phone-format.ts`);
 * TR cep numarasi +90 alir, `+` ile baslayan yabanci numara rakamlariyla kalir,
 * tanimadigimiz bicim gonderilmez (yanlis eslesme eslesmemekten kotu).
 */
export function normalizePhoneE164(raw: string | null | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  const tr = normalizeTrGsm10(v);
  if (tr) return `+90${tr}`;
  if (!v.startsWith("+")) return null;
  const digits = v.slice(1).replace(/[\s().-]/g, "");
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

export type TikTokUserInput = {
  userId?: string | null;
  email?: string | null;
  phone?: string | null;
  ttclid?: string | null;
  ttp?: string | null;
  ip?: string | null;
  userAgent?: string | null;
};

export type TikTokServerEvent = {
  event: TikTokEventName;
  eventId: string;
  eventTime: Date;
  user: TikTokUserInput;
  properties?: TikTokEventProps;
  page?: { url?: string | null; referrer?: string | null };
};

/** Kullanici alani: kimlikler hash'li, bos alan hic yazilmaz. */
export function buildTikTokUser(u: TikTokUserInput): Record<string, string> {
  const out: Record<string, string> = {};
  const email = normalizeEmail(u.email);
  if (email) out.email = sha256Hex(email);
  const phone = normalizePhoneE164(u.phone);
  if (phone) out.phone = sha256Hex(phone);
  if (u.userId) out.external_id = sha256Hex(u.userId.trim());
  if (u.ttclid) out.ttclid = u.ttclid;
  if (u.ttp) out.ttp = u.ttp;
  if (u.ip) out.ip = u.ip;
  if (u.userAgent) out.user_agent = u.userAgent;
  return out;
}

export function buildTikTokPayload(config: TikTokServerConfig, events: TikTokServerEvent[]) {
  return {
    event_source: "web",
    event_source_id: config.pixelId,
    ...(config.testEventCode ? { test_event_code: config.testEventCode } : {}),
    data: events.map((e) => ({
      event: e.event,
      event_time: Math.floor(e.eventTime.getTime() / 1000),
      event_id: e.eventId,
      user: buildTikTokUser(e.user),
      ...(e.properties ? { properties: e.properties } : {}),
      ...(e.page?.url
        ? { page: { url: e.page.url, ...(e.page.referrer ? { referrer: e.page.referrer } : {}) } }
        : {}),
    })),
  };
}

export type TikTokSendResult = { ok: true } | { ok: false; reason: string };

/**
 * Tek istek, yeniden deneme yok: kuyruk/outbox altyapisi yok ve olcum olayi icin
 * kurulmaya degmez. TikTok hatayi HTTP 200 + `code != 0` ile de bildirir.
 */
export async function sendTikTokEvents(
  config: TikTokServerConfig,
  events: TikTokServerEvent[],
): Promise<TikTokSendResult> {
  const res = await fetchWithTimeout(
    TIKTOK_EVENTS_API_URL,
    {
      method: "POST",
      headers: { "Access-Token": config.accessToken, "Content-Type": "application/json" },
      body: JSON.stringify(buildTikTokPayload(config, events)),
    },
    TIKTOK_EVENTS_TIMEOUT_MS,
    "tiktok_events_api",
  );
  if (!res.ok) return { ok: false, reason: `http_${res.status}` };
  const body = (await res.json().catch(() => null)) as { code?: number; message?: string } | null;
  if (body && typeof body.code === "number" && body.code !== 0) {
    return { ok: false, reason: `code_${body.code}` };
  }
  return { ok: true };
}
