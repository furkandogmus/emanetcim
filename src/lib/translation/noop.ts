import type { TranslationItem, TranslationProvider } from "./types";

/** Anahtar yokken: hicbir sey cevrilmez, mesajlar orijinal gosterilir. */
export class NoopTranslationProvider implements TranslationProvider {
  readonly id = "noop";
  readonly enabled = false;

  async translate(): Promise<TranslationItem[]> {
    throw new Error("translation_provider_disabled");
  }
}
