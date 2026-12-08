import { APP_LOCALES, DEFAULT_APP_LOCALE, type AppLocale } from "@/i18n/locales";
import { isBookingExpired } from "@/lib/booking-closure";

/** Rezervasyon mesajlasmasinin saf kurallari (web, mobil ve servis ayni sabitleri okur). */

export const BOOKING_MESSAGING_FLAG = "booking_messaging";
export const MESSAGE_MAX_LENGTH = 2000;
/** Kullanici basina konusma basina gonderim siniri (Redis `rateLimit`). */
export const MESSAGE_RATE_LIMIT = { max: 30, windowMs: 10 * 60_000 } as const;
/** Kullanici basina TUM konusmalarda: ceviri maliyetinin ust siniri da bu. */
export const MESSAGE_USER_RATE_LIMIT = { max: 60, windowMs: 60 * 60_000 } as const;
/**
 * Yoklama imleci geriye bu kadar kaydirilir. `createdAt` insert aninda atanir ama satir
 * commit'te gorunur; arada yapilan yoklama o mesaji kacirirdi. Istemci kimlikle tekillestirir.
 */
export const MESSAGE_CURSOR_OVERLAP_MS = 30_000;
/** Pencere kapandiktan bu kadar sonra konusma (metinler ve ceviriler) silinir. */
export const MESSAGE_RETENTION_DAYS = 730;
/** Kapanistan (teslim / iptal / suresi dolma) sonra bu kadar gun yazilabilir. */
export const MESSAGE_WRITE_WINDOW_DAYS = 14;
/** Okunmamis mesaj bu kadar bekleyince e-posta ozeti gider. */
export const MESSAGE_EMAIL_DELAY_MS = 15 * 60_000;
/** Istemcinin acik ekranda yoklama araligi (web ve mobil ayni deger). */
export const MESSAGE_POLL_INTERVAL_MS = 5_000;
/** Tek okumada en fazla bu kadar mesaj doner (en yeniler). */
export const MESSAGE_PAGE_SIZE = 100;

/** `Idempotency-Key` bicimi (checkout ve kapidan rezervasyonla ayni). */
export const MESSAGE_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,80}$/;

export const MESSAGE_REPORT_REASONS = ["SPAM", "OFFENSIVE", "HARASSMENT", "FALSE_INFO", "PERSONAL_INFO", "OTHER"] as const;
export type MessageReportReason = (typeof MESSAGE_REPORT_REASONS)[number];
export const MESSAGE_REPORT_NOTE_MAX = 500;

/** Bilinmeyen / bolgeli dil etiketini uygulama diline indirger; bilinmiyorsa varsayilan. */
export function messageLocale(value: string | null | undefined): AppLocale {
  const base = value?.trim().toLowerCase().split(/[-_]/)[0];
  return (APP_LOCALES as readonly string[]).includes(base ?? "") ? (base as AppLocale) : DEFAULT_APP_LOCALE;
}

/** Sifir genislikli karakterler: yalniz bunlardan olusan govde bos sayilir. */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u2028-\u202F\u205F-\u206F\u3000\uFEFF]/g;

/** Gonderilecek govde; gorunur icerigi yoksa bos metin. */
export function normalizeMessageBody(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const body = raw.trim();
  return body.replace(INVISIBLE, "").trim() ? body : "";
}

/** Iki dil etiketi ayni dil mi (`en-GB` ~ `en`). */
export function sameLanguage(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = a?.trim().toLowerCase().split(/[-_]/)[0];
  const y = b?.trim().toLowerCase().split(/[-_]/)[0];
  return !!x && x === y;
}

/**
 * Esnaf tarafinin ceviri dili. Su an butun esnaf Turk oldugu icin misafir mesaji esnafa,
 * esnafin uygulama dili ne olursa olsun Turkce cevrilir. Dukkan bazli dil gerekirse
 * buradan Shop alanina tasinir.
 */
export const SHOP_MESSAGE_LANG: AppLocale = "tr";

/** Okuyanin tarafina gore ceviri hedefi: esnaf ekibi icin dukkan dili, digerleri icin kendi dili. */
export function messageTranslationTarget(side: "guest" | "partner" | "admin", viewerLocale: string): string {
  return side === "partner" ? SHOP_MESSAGE_LANG : viewerLocale;
}

/** Turkceye ozgu harfler: Azerice disinda baska Latin alfabesinde birlikte gecmez. */
const TURKISH_LETTERS = /[ğĞıİşŞ]/;
/** Diakritiksiz yazilan kisa Turkce mesajlar icin sik kelimeler. */
const TURKISH_WORDS = new Set([
  "merhaba", "selam", "tesekkur", "tesekkurler", "tesekkurederim", "sagol", "sagolun", "evet", "hayir", "tamam",
  "ve", "bir", "bu", "su", "icin", "ile", "ama", "cok", "mi", "mu", "misiniz", "musunuz", "miyim", "muyum",
  "nasil", "nerede", "ne", "zaman", "saat", "bavul", "bavulum", "bavulu", "canta", "cantam", "valiz", "valizim",
  "gelecegim", "gelirim", "gelebilir", "alabilir", "birakabilir", "rica", "lutfen", "dukkan", "simdi", "yarin", "bugun",
  "geliyorum", "kapali", "acik", "abi", "hocam", "efendim", "iyi", "gunler", "aksamlar",
]);
const FOLD: Record<string, string> = { ç: "c", ö: "o", ü: "u", â: "a", î: "i", û: "u" };

/**
 * Metin buyuk olasilikla Turkce mi: saglayiciya gitmeden yerel, ucretsiz kontrol.
 * Kasitli olarak temkinli: Turkce harf varsa ya da kelimelerin en az yarisi (ve en az iki
 * kelime) sik Turkce kelimeyse evet. Emin olunamayan metin saglayiciya gider.
 */
export function looksTurkish(text: string): boolean {
  if (TURKISH_LETTERS.test(text)) return true;
  const words = text
    .toLocaleLowerCase("tr")
    .replace(/[çöüâîû]/g, (c) => FOLD[c] ?? c)
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (words.length === 0) return false;
  const hits = words.filter((w) => TURKISH_WORDS.has(w)).length;
  return hits >= Math.min(2, words.length) && hits * 2 >= words.length;
}

export type MessageWindowBooking = {
  status: string;
  checkOutTime: Date;
  checkedOutAt: Date | null;
  /** `BookingEvent` CANCELLED ani; `updatedAt` KULLANILMAZ (sonraki her guncelleme onu oteler). */
  cancelledAt: Date | null;
};

/**
 * Konusmanin yazilabilir oldugu son an; `null` = rezervasyon suruyor, pencere acik.
 * Teslimde gercek teslim ani (yoksa rezerve bitis), iptalde iptal olayi (olay yoksa rezerve
 * bitis), suresi dolan kayitta rezerve bitis.
 */
export function messageWindowClosesAt(b: MessageWindowBooking, now: Date = new Date()): Date | null {
  const days = MESSAGE_WRITE_WINDOW_DAYS * 86_400_000;
  if (b.status === "CHECKED_OUT") return new Date((b.checkedOutAt ?? b.checkOutTime).getTime() + days);
  if (b.status === "CANCELLED") return new Date((b.cancelledAt ?? b.checkOutTime).getTime() + days);
  if (isBookingExpired(b, now)) return new Date(b.checkOutTime.getTime() + days);
  return null;
}

export function messageWindowOpen(b: MessageWindowBooking, now: Date = new Date()): boolean {
  const closesAt = messageWindowClosesAt(b, now);
  return closesAt === null || now.getTime() < closesAt.getTime();
}

/** Bildirim onizlemesi: tek satir, en fazla `max` karakter. */
export function messagePreview(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
