/**
 * Uygulamanın dil listesi — TEK KAYNAK, ağır bağımlılıksız.
 *
 * NEDEN AYRI DOSYA (2026-09-02): liste `routing.ts` içindeydi ve o dosya
 * `createNavigation()` çağırıyor, yani `next/navigation`ı çekiyor. Sunucu
 * tarafı bir yardımcı (`request-locale.ts`) diller için `routing`i import
 * edince o zincir de geliyordu; vitest ortamında `next/navigation` çözülemiyor
 * ve İLGİSİZ dört test birden düştü (`PartnerActions`, `AuditFixes`).
 *
 * Liste burada, saf bir sabit olarak durur. `routing.ts` onu yayar, dile
 * ihtiyacı olan sunucu kodu doğrudan buradan okur. Tek kaynak korunur,
 * navigasyon bağımlılığı yayılmaz.
 */
export const APP_LOCALES = ["tr", "en", "de", "fr", "ja", "fa", "ru", "ar"] as const;

export type AppLocale = (typeof APP_LOCALES)[number];

export const DEFAULT_APP_LOCALE: AppLocale = "tr";

/**
 * Sagdan sola yazilan diller. `dir="rtl"` karari (html, e-posta, PWA manifesti,
 * global hata sayfasi) buradan okunur; 2026-12-08'e kadar bes yerde ayri ayri
 * `locale === "fa"` yaziyordu ve Arapca eklenince hepsinin bulunmasi gerekti.
 */
export const RTL_LOCALES: ReadonlySet<string> = new Set<AppLocale>(["fa", "ar"]);

export function isRtlLocale(locale: string): boolean {
  return RTL_LOCALES.has(locale);
}
