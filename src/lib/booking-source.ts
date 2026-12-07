import { createHmac, timingSafeEqual } from "node:crypto";
import {
  MARKETING_CONSENT_COOKIE,
  TIKTOK_BROWSER_ID_COOKIE,
  TIKTOK_CLICK_ID_COOKIE,
  sanitizeTikTokId,
} from "@/lib/marketing-consent";

/**
 * Rezervasyon kanali (`Booking.source`). Yalnizca istatistik: fiyat, indirim, komisyon
 * ve bonus bu degeri OKUMAZ (sahip karari 2026-11-25). Bu yuzden istemciden gelen atif
 * dogrulanir ama "guvenilir" sayilmasi gereken bir para yolu yoktur.
 */
export const BOOKING_SOURCES = ["web", "app", "walk_in", "poster"] as const;
export type BookingSource = (typeof BOOKING_SOURCES)[number];

/** Afis atif penceresi: QR okutulduktan sonra bu sure icinde baslayan rezervasyon (son dokunus). */
export const POSTER_ATTRIBUTION_WINDOW_MS = 30 * 60 * 1000;
/** Istemci saati kayabilir; gelecekteki damga bu kadar tolere edilir. */
const CLOCK_SKEW_MS = 2 * 60 * 1000;

export const POSTER_COOKIE = "bp_poster";
export const POSTER_COOKIE_MAX_AGE_S = POSTER_ATTRIBUTION_WINDOW_MS / 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/app?kaynak=afis-<dukkanId>` etiketinden dukkan kimligi; bicim tutmazsa null. */
export function posterShopIdFromAppLinkSource(source: string | null | undefined): string | null {
  const m = /^afis-(.+)$/.exec(source ?? "");
  return m && UUID_RE.test(m[1]) ? m[1].toLowerCase() : null;
}

function secret(): string {
  const s = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!s?.trim()) throw new Error("AUTH_SECRET is required for poster attribution");
  return s;
}

function mac(payload: string): string {
  return createHmac("sha256", secret()).update(`poster-attr:${payload}`).digest("base64url");
}

/** Cerez degeri `<dukkanId>.<ms>.<imza>`: elle yazilan deger istatistigi sisirmesin. */
export function signPosterAttribution(shopId: string, now: Date = new Date()): string {
  const payload = `${shopId.toLowerCase()}.${now.getTime()}`;
  return `${payload}.${mac(payload)}`;
}

function withinWindow(atMs: number, nowMs: number): boolean {
  return Number.isFinite(atMs) && atMs <= nowMs + CLOCK_SKEW_MS && nowMs - atMs <= POSTER_ATTRIBUTION_WINDOW_MS;
}

/** Imzali ve pencere icindeyse dukkan kimligi. */
export function verifyPosterAttribution(raw: string | null | undefined, now: Date = new Date()): string | null {
  const parts = (raw ?? "").split(".");
  if (parts.length !== 3) return null;
  const [shopId, at, sig] = parts;
  if (!UUID_RE.test(shopId) || !/^\d{10,16}$/.test(at)) return null;
  const expected = Buffer.from(mac(`${shopId}.${at}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return withinWindow(Number(at), now.getTime()) ? shopId.toLowerCase() : null;
}

export type ClientPosterAttribution = { shopId?: unknown; capturedAt?: unknown };

/**
 * Uygulamanin gonderdigi atif (`/shop/<id>?kaynak=afis-<id>` derin baglantisi). Imza yok:
 * damga istemcinin; yalniz bicim ve pencere denetlenir. Dukkanin varligini servis bakar.
 */
export function clientPosterAttribution(
  input: ClientPosterAttribution | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!input || typeof input.shopId !== "string" || !UUID_RE.test(input.shopId)) return null;
  if (typeof input.capturedAt !== "string") return null;
  const at = Date.parse(input.capturedAt);
  return withinWindow(at, now.getTime()) ? input.shopId.toLowerCase() : null;
}

/**
 * TikTok pazarlama atfi (2026-12-07). Yalnizca istatistik/olcum: fiyat ve komisyon
 * okumaz. Onay cerezi yoksa HICBIR alan donmez, ttclid cerezi orada dursa bile.
 */
export type MarketingAttribution = {
  consentAt: Date;
  tiktokClickId: string | null;
  tiktokBrowserId: string | null;
  /** Events API eslestirmesi icin; veritabanina yazilmaz. */
  ip: string | null;
  userAgent: string | null;
  pageUrl: string | null;
  referrer: string | null;
};

/** Istemciden gelen adres: yalnizca http(s), makul uzunlukta; digeri dusurulur. */
function sanitizeHttpUrl(raw: string | null | undefined): string | null {
  const v = raw?.trim();
  if (!v || v.length > 2048) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function marketingAttributionFromCookies(
  getCookie: (name: string) => string | undefined,
  request: {
    ip: string | null;
    userAgent: string | null;
    pageUrl?: string | null;
    referrer?: string | null;
  },
  now: Date = new Date(),
): MarketingAttribution | null {
  if (getCookie(MARKETING_CONSENT_COOKIE) !== "1") return null;
  return {
    consentAt: now,
    tiktokClickId: sanitizeTikTokId(getCookie(TIKTOK_CLICK_ID_COOKIE)),
    tiktokBrowserId: sanitizeTikTokId(getCookie(TIKTOK_BROWSER_ID_COOKIE)),
    ip: request.ip,
    userAgent: request.userAgent?.slice(0, 512) || null,
    pageUrl: sanitizeHttpUrl(request.pageUrl),
    referrer: sanitizeHttpUrl(request.referrer),
  };
}
