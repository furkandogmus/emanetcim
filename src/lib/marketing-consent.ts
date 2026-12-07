/**
 * Pazarlama (TikTok) onayi -- analitik onayindan AYRI bir kategori (2026-12-07).
 *
 * Eski `bagajpark-cookie-consent` degeri (`all` | `essential`) analitik demek olarak
 * kalir; `all` pazarlama onayi SAYILMAZ. KVKK yurt disina aktarim icin acik riza ister,
 * eski seritte TikTok hic gecmiyordu. Bu yuzden pazarlama ayri bir anahtarda ve yalnizca
 * acikca isaretlenince `granted` olur.
 *
 * Sunucu localStorage okuyamaz: onay ayni zamanda `bp_mkt` cerezine yazilir, rezervasyon
 * aninda Events API kapisi odur. Bu dosya istemci ve sunucuda yuklenir (node importu yok).
 */

export const MARKETING_CONSENT_STORAGE_KEY = "bagajpark-marketing-consent";
export type MarketingConsentValue = "granted" | "denied";

/** Sunucunun okudugu onay cerezi; yalnizca `1` onay demektir. */
export const MARKETING_CONSENT_COOKIE = "bp_mkt";
/** Reklam tiklamasindan gelen `ttclid`; yalnizca onayla yazilir. TikTok penceresi 7 gun. */
export const TIKTOK_CLICK_ID_COOKIE = "bp_ttclid";
/** TikTok pixel'in kendi tarayici kimligi cerezi (pixel yazar, biz yalnizca okuruz). */
export const TIKTOK_BROWSER_ID_COOKIE = "_ttp";

const CONSENT_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;
const CLICK_ID_COOKIE_MAX_AGE_S = 7 * 24 * 60 * 60;
/** Onay verilmeden once ttclid YALNIZCA bu sekmede bekler; hicbir yere gonderilmez. */
const PENDING_CLICK_ID_SESSION_KEY = "bagajpark-pending-ttclid";

/** TikTok kimlikleri: bicimsiz ya da asiri uzun deger cereze / veritabanina girmez. */
const TIKTOK_ID_RE = /^[A-Za-z0-9._~-]{8,512}$/;

export function sanitizeTikTokId(raw: string | null | undefined): string | null {
  const v = raw?.trim();
  return v && TIKTOK_ID_RE.test(v) ? v : null;
}

/** Pixel kimligi derlemede gomulur; bossa serit pazarlama secenegini hic gostermez. */
export function tiktokPixelIdFromEnv(raw: string | undefined): string | null {
  const v = raw?.trim();
  return v && /^[A-Z0-9]{8,40}$/i.test(v) ? v : null;
}

export function readMarketingConsent(): MarketingConsentValue | null {
  if (typeof window === "undefined") return null;
  try {
    const v = window.localStorage.getItem(MARKETING_CONSENT_STORAGE_KEY);
    return v === "granted" || v === "denied" ? v : null;
  } catch {
    return null;
  }
}

export function hasMarketingConsent(): boolean {
  return readMarketingConsent() === "granted";
}

function writeCookie(name: string, value: string, maxAgeS: number, domain?: string): void {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  const scope = domain ? `; domain=${domain}` : "";
  document.cookie = `${name}=${value}; path=/; max-age=${maxAgeS}; SameSite=Lax${scope}${secure}`;
}

/*
  Ikinci seviye kamu son ekleri (`com.tr`, `co.uk`): bunlarda kayitli alan uc etikettir.
  Tam Public Suffix List gerekmez; site tek bir alan adinda calisiyor.
*/
const SECOND_LEVEL_SUFFIXES = new Set(["com", "co", "org", "net", "gov", "edu", "ac", "gen", "bel"]);

/**
 * Cerez silmek icin kayitli alan (`.bagajpark.com`). `localhost`, IP ve tek etiketli
 * adlarda null: oralarda yalnizca host'a ozel cerez vardir.
 */
export function registrableCookieDomain(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":")) return null;
  const labels = host.split(".");
  const take =
    labels.length >= 3 && labels[labels.length - 1].length === 2 && SECOND_LEVEL_SUFFIXES.has(labels[labels.length - 2])
      ? 3
      : 2;
  return `.${labels.slice(-take).join(".")}`;
}

type RevocableTtq = { revokeConsent?: () => void; disableCookie?: () => void };

/**
 * Onay geri alma (KVKK). Pixel `_ttp`yi kayitli alana (`.bagajpark.com`) yazabildigi
 * icin cerezler hem host'a ozel hem alan genelinde silinir. Yuklenmis `events.js` ve
 * gecmis gozlemcisi sayfadan sokulemez: tam yeniden yukleme onlari kaldirir.
 */
function revokeMarketingTracking(): void {
  const ttq = (window as unknown as { ttq?: RevocableTtq }).ttq;
  try {
    ttq?.revokeConsent?.();
    ttq?.disableCookie?.();
  } catch {
    /* pixel hatasi geri almayi durdurmaz */
  }
  const domain = registrableCookieDomain(window.location.hostname);
  for (const name of [MARKETING_CONSENT_COOKIE, TIKTOK_CLICK_ID_COOKIE, TIKTOK_BROWSER_ID_COOKIE]) {
    writeCookie(name, "", 0);
    if (domain) writeCookie(name, "", 0, domain);
  }
  try {
    window.sessionStorage.removeItem(PENDING_CLICK_ID_SESSION_KEY);
  } catch {
    /* yoksay */
  }
}

/**
 * Secimi saklar. Red cerezleri siler; daha once VERILMIS onay geri alindiysa sayfa
 * yeniden yuklenir ki calisan pixel gitsin (ilk ziyaretteki redde gerek yok).
 */
export function persistMarketingConsent(granted: boolean): void {
  const wasGranted = readMarketingConsent() === "granted";
  try {
    window.localStorage.setItem(MARKETING_CONSENT_STORAGE_KEY, granted ? "granted" : "denied");
  } catch {
    /* storage kapali: cerez yine yazilir */
  }
  if (granted) {
    writeCookie(MARKETING_CONSENT_COOKIE, "1", CONSENT_COOKIE_MAX_AGE_S);
    flushPendingTikTokClickId();
    return;
  }
  revokeMarketingTracking();
  if (wasGranted) consentRuntime.reload();
}

/** Testlerin degistirebildigi tek yan etki: jsdom `location.reload`u taklit ettirmez. */
export const consentRuntime = {
  reload: () => window.location.reload(),
};

/**
 * Inis adresindeki `ttclid`: onay varsa hemen cereze, yoksa sekme belleginde bekler ve
 * onay o sekmede verilirse cereze gecer. Serit inis sayfasinda (ornegin `/shop/`)
 * gizli olabildigi icin adres onay anina kadar korunmali.
 */
export function captureTikTokClickId(search: string): void {
  const id = sanitizeTikTokId(new URLSearchParams(search).get("ttclid"));
  if (!id) return;
  if (hasMarketingConsent()) {
    writeCookie(TIKTOK_CLICK_ID_COOKIE, id, CLICK_ID_COOKIE_MAX_AGE_S);
    return;
  }
  try {
    window.sessionStorage.setItem(PENDING_CLICK_ID_SESSION_KEY, id);
  } catch {
    /* yoksay */
  }
}

function flushPendingTikTokClickId(): void {
  try {
    const id = sanitizeTikTokId(window.sessionStorage.getItem(PENDING_CLICK_ID_SESSION_KEY));
    window.sessionStorage.removeItem(PENDING_CLICK_ID_SESSION_KEY);
    if (id) writeCookie(TIKTOK_CLICK_ID_COOKIE, id, CLICK_ID_COOKIE_MAX_AGE_S);
  } catch {
    /* yoksay */
  }
}

/**
 * Tarayici ve sunucu ayni `event_id`yi gonderir, TikTok ikisini tekilleştirir.
 * Rezervasyon kimliginden turer: iki taraf da onu bilir, baska bir paylasim gerekmez.
 */
export function purchaseEventId(bookingId: string): string {
  return `purchase-${bookingId}`;
}
