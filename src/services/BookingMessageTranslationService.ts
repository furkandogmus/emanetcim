import prisma from "@/lib/db";
import logger from "@/lib/logger";
import { sameLanguage } from "@/lib/booking-messaging";
import { getTranslationProvider, GOOGLE_TRANSLATE_MAX_ITEMS } from "@/lib/translation";

/**
 * Mesaj cevirisi: TEMBEL, (mesaj, hedef dil) basina bir kez.
 *
 * Tembel secildi: ceviri yalnizca o dilde bir okuyucu (ya da o dilde bildirim alacak
 * alici) gercekten oldugunda yapilir; hic okunmayan mesaj icin para odenmez. Maliyet
 * ust siniri: mesaj sayisi x konusmadaki farkli dil sayisi (pratikte 1-2).
 *
 * Saglayici hatasi gonderimi ya da okumayi ASLA durdurmaz: orijinal gosterilir, bir sonraki
 * okuma yeniden dener. Ust uste hatada saglayici kisa sure dinlendirilir; aksi halde her
 * 5 sn'lik yoklama zaman asimini bekleyip ekrani yavaslatirdi.
 */

export type TranslatableMessage = {
  id: string;
  body: string;
  sourceLang: string;
  sourceLangDetected: boolean;
};

export type TranslationHit = { text: string; provider: string };

const PAUSE_AFTER_FAILURE_MS = 60_000;
let pausedUntil = 0;

/** Yalnizca test icindir. */
export function __resetTranslationPause(): void {
  pausedUntil = 0;
}

/** Saglayicinin faturaladigi birim: girdi karakteri (kod noktasi). */
export function billableChars(text: string): number {
  return [...text].length;
}

export class BookingMessageTranslationService {
  /**
   * `targetLang` icin gosterilecek ceviriler (`messageId -> metin`). Dili zaten hedefle
   * ayni olan mesaj haritada YOKTUR: orijinal gosterilir. Eksikler tek istekte cevrilir.
   */
  async translationsFor(messages: TranslatableMessage[], targetLang: string, now = new Date()): Promise<Map<string, TranslationHit>> {
    const out = new Map<string, TranslationHit>();
    const candidates = messages.filter((m) => !sameLanguage(m.sourceLang, targetLang));
    if (candidates.length === 0) return out;

    const cached = await prisma.bookingMessageTranslation.findMany({
      where: { messageId: { in: candidates.map((m) => m.id) }, targetLang },
      select: { messageId: true, text: true, provider: true },
    });
    for (const row of cached) out.set(row.messageId, { text: row.text, provider: row.provider });

    const provider = getTranslationProvider();
    if (!provider.enabled || now.getTime() < pausedUntil) return out;
    // En yeniler once: uzun bir konusmanin ilk acilisinda kesilen kisim eski mesajlardir.
    const missing = candidates.filter((m) => !out.has(m.id)).slice(-GOOGLE_TRANSLATE_MAX_ITEMS);
    if (missing.length === 0) return out;

    let results;
    try {
      results = await provider.translate(missing.map((m) => m.body), targetLang);
    } catch (err) {
      pausedUntil = now.getTime() + PAUSE_AFTER_FAILURE_MS;
      logger.warn({ err, count: missing.length, targetLang }, "booking_message_translate_failed");
      return out;
    }

    const rows = missing.map((m, i) => ({
      messageId: m.id,
      targetLang,
      text: results[i].text,
      provider: provider.id,
      chars: billableChars(m.body),
    }));
    // Es zamanli iki okuyucu ayni cifti yazabilir; benzersiz anahtar ikinciyi yutar.
    await prisma.bookingMessageTranslation.createMany({ data: rows, skipDuplicates: true });

    // Algilanan dil kaydedilir: hedefle ayni ciktiysa sonraki okumalar saglayiciya hic gitmez.
    const byDetected = new Map<string, string[]>();
    missing.forEach((m, i) => {
      const detected = results[i].detectedLang;
      if (!detected || m.sourceLangDetected) return;
      byDetected.set(detected, [...(byDetected.get(detected) ?? []), m.id]);
    });
    for (const [lang, ids] of byDetected) {
      await prisma.bookingMessage.updateMany({ where: { id: { in: ids } }, data: { sourceLang: lang, sourceLangDetected: true } });
    }

    missing.forEach((m, i) => {
      const detected = results[i].detectedLang;
      // Algilanan dil hedefle ayniysa "cevrildi" gosterilmez (satir yine de maliyet icin kalir).
      if (detected && sameLanguage(detected, targetLang)) return;
      out.set(m.id, { text: results[i].text, provider: provider.id });
    });
    return out;
  }

  /** Yonetici ekrani: bu ay ve gecen ay saglayiciya gonderilen karakter. */
  async monthlyUsage(now = new Date()): Promise<{ thisMonth: number; lastMonth: number; monthStart: string }> {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const [cur, last] = await Promise.all([
      prisma.bookingMessageTranslation.aggregate({ _sum: { chars: true }, where: { createdAt: { gte: start }, provider: { not: "noop" } } }),
      prisma.bookingMessageTranslation.aggregate({ _sum: { chars: true }, where: { createdAt: { gte: prev, lt: start }, provider: { not: "noop" } } }),
    ]);
    return { thisMonth: cur._sum.chars ?? 0, lastMonth: last._sum.chars ?? 0, monthStart: start.toISOString() };
  }
}

export const bookingMessageTranslationService = new BookingMessageTranslationService();
