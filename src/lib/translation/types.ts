/**
 * Ceviri saglayici PORT'u (`src/lib/payments` ile ayni kalip): cagiran kod saglayiciyi
 * bilmez, yeni saglayici yeni bir adaptor dosyasidir.
 */

export type TranslationItem = {
  /** Cevrilmis metin (duz metin; HTML degil). */
  text: string;
  /** Saglayicinin algiladigi kaynak dil (kucuk harf, bolgesiz: `tr`, `en`). Bilinmiyorsa null. */
  detectedLang: string | null;
};

export interface TranslationProvider {
  /** Kayda yazilan ad (`BookingMessageTranslation.provider`). */
  readonly id: string;
  /** `false` ise cagiran hic istek atmaz ve orijinali gosterir. */
  readonly enabled: boolean;
  /**
   * Metinleri hedef dile cevirir; sonuc girdiyle AYNI sirada ve uzunlukta. Kaynak dil
   * verilmez: saglayici algilar (algilama ayrica ucretlendirilmesin diye tek cagri).
   * Hata ya da zaman asimi FIRLATIR; cagiran orijinale duser.
   */
  translate(texts: string[], targetLang: string): Promise<TranslationItem[]>;
}
