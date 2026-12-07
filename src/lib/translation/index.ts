import { GoogleTranslationProvider } from "./google";
import { NoopTranslationProvider } from "./noop";
import type { TranslationProvider } from "./types";

export * from "./types";
export { GoogleTranslationProvider, GOOGLE_TRANSLATE_MAX_ITEMS } from "./google";
export { NoopTranslationProvider } from "./noop";

let cached: TranslationProvider | null = null;

/**
 * `GOOGLE_TRANSLATE_API_KEY` doluysa Google, degilse noop (ceviri yok, orijinal gosterilir).
 * Odeme saglayicisindan farki: bilinmeyen deger yok, eksik anahtar bir hata degil, kapali ozellik.
 */
export function getTranslationProvider(): TranslationProvider {
  if (cached) return cached;
  const key = process.env.GOOGLE_TRANSLATE_API_KEY?.trim();
  cached = key ? new GoogleTranslationProvider(key) : new NoopTranslationProvider();
  return cached;
}

/** Yalnizca test icindir. */
export function __setTranslationProviderForTests(provider: TranslationProvider | null): void {
  cached = provider;
}
