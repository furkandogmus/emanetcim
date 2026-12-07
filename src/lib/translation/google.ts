import { fetchWithTimeout } from "@/lib/async-timeout";
import { TranslationAccessDeniedError, type TranslationItem, type TranslationProvider } from "./types";

/**
 * Google Cloud Translation - Basic (v2) REST.
 * https://docs.cloud.google.com/translate/docs/reference/rest/v2/translate (2026-12-07'de okundu):
 * `POST https://translation.googleapis.com/language/translate/v2`, `q` en fazla 128 metin,
 * `source` verilmezse yanitta `detectedSourceLanguage` doner. Anahtar URL'de degil
 * `x-goog-api-key` basliginda (URL'deki `key` loglara ve vekillere sizar).
 */
export const GOOGLE_TRANSLATE_URL = "https://translation.googleapis.com/language/translate/v2";
export const GOOGLE_TRANSLATE_MAX_ITEMS = 128;
const TIMEOUT_MS = 4_000;

type GoogleResponse = {
  data?: { translations?: { translatedText?: unknown; detectedSourceLanguage?: unknown }[] };
};

/** `zh-CN` -> `zh`, `IW` -> `iw`: uygulama dilleri bolgesiz. */
function normalizeLang(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return value.trim().toLowerCase().split(/[-_]/)[0];
}

export class GoogleTranslationProvider implements TranslationProvider {
  readonly id = "google";
  readonly enabled = true;

  constructor(private readonly apiKey: string) {}

  async translate(texts: string[], targetLang: string): Promise<TranslationItem[]> {
    if (texts.length === 0) return [];
    if (texts.length > GOOGLE_TRANSLATE_MAX_ITEMS) throw new Error("google_translate_too_many_items");
    const res = await fetchWithTimeout(
      GOOGLE_TRANSLATE_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
        // `format: text`: varsayilan HTML; duz metinde `&`, `<` kacislanip geri gelirdi.
        body: JSON.stringify({ q: texts, target: targetLang, format: "text", model: "nmt" }),
      },
      TIMEOUT_MS,
      "google_translate",
    );
    if (res.status === 403) {
      // Anahtar Cloud Translation API'ye ve sunucu EIP'sine kisitli: baska yerden (dev, CI) 403 ACCESS_DENIED.
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      throw new TranslationAccessDeniedError(detail);
    }
    if (!res.ok) throw new Error(`google_translate_http_${res.status}`);
    const json = (await res.json()) as GoogleResponse;
    const rows = json.data?.translations;
    if (!Array.isArray(rows) || rows.length !== texts.length) throw new Error("google_translate_bad_response");
    return rows.map((r) => {
      if (typeof r.translatedText !== "string") throw new Error("google_translate_bad_response");
      return { text: r.translatedText, detectedLang: normalizeLang(r.detectedSourceLanguage) };
    });
  }
}
