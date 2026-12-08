import prisma from "@/lib/db";
import logger from "@/lib/logger";
import { looksTurkish, sameLanguage } from "@/lib/booking-messaging";
import { getTranslationProvider, GOOGLE_TRANSLATE_MAX_ITEMS, TranslationAccessDeniedError } from "@/lib/translation";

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
/** Reddedilen anahtar (403) tekrar tekrar loglanmaz: sunucu IP'si degisti ya da kisit yanlis. */
const PAUSE_AFTER_DENIED_MS = 10 * 60_000;
let pausedUntil = 0;
let deniedLogged = false;

/**
 * Aylik karakter butcesi (`TRANSLATE_MONTHLY_CHAR_BUDGET`, varsayilan 400.000: ucretsiz
 * kotanin altinda). Asilinca saglayici cagrilmaz, orijinal gosterilir; ayda bir kez loglanir.
 */
export const DEFAULT_TRANSLATE_MONTHLY_CHAR_BUDGET = 400_000;
export function translateMonthlyCharBudget(): number {
  const n = Number(process.env.TRANSLATE_MONTHLY_CHAR_BUDGET);
  return Number.isFinite(n) && n >= 0 && process.env.TRANSLATE_MONTHLY_CHAR_BUDGET?.trim() ? Math.floor(n) : DEFAULT_TRANSLATE_MONTHLY_CHAR_BUDGET;
}
/** Her yoklamada toplama sorgusu atilmasin: ay toplami 60 sn bellekte, yazdikca artirilir. */
const USAGE_TTL_MS = 60_000;
let usage: { month: string; chars: number; at: number } | null = null;
let budgetLoggedMonth: string | null = null;

function monthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

/** Yalnizca test icindir. */
export function __resetTranslationPause(): void {
  pausedUntil = 0;
  deniedLogged = false;
  usage = null;
  budgetLoggedMonth = null;
}

/** Saglayicinin faturaladigi birim: girdi karakteri (kod noktasi). */
export function billableChars(text: string): number {
  return [...text].length;
}

export class BookingMessageTranslationService {
  /**
   * `targetLang` icin gosterilecek ceviriler (`messageId -> metin`). Dili zaten hedefle
   * ayni olan mesaj haritada YOKTUR: orijinal gosterilir. Eksikler tek istekte cevrilir.
   * Dili henuz algilanmamis mesaj, gonderenin uygulama dili hedefle ayni olsa bile saglayiciya gider.
   */
  async translationsFor(messages: TranslatableMessage[], targetLang: string, now = new Date()): Promise<Map<string, TranslationHit>> {
    const out = new Map<string, TranslationHit>();
    // `sourceLang` once gonderenin UYGULAMA dilidir, metnin dili degil: Turkce uygulamayla
    // Ingilizce yazan misafirin mesaji "tr" kaydedilir. Algilanmamis dile guvenilmez, saglayici
    // bir kez sorulur; algilanan dil yazilinca sonraki okumalar burada elenir.
    const candidates = messages.filter((m) => !m.sourceLangDetected || !sameLanguage(m.sourceLang, targetLang));
    if (candidates.length === 0) return out;

    const cached = await prisma.bookingMessageTranslation.findMany({
      where: { messageId: { in: candidates.map((m) => m.id) }, targetLang },
      select: { messageId: true, text: true, provider: true },
    });
    // Algilanan dil hedefle ayni ciktiginda da satir yazilir (maliyet icin); o satir "cevrildi" sayilmaz.
    const bodyById = new Map(candidates.map((m) => [m.id, m.body]));
    const resolved = new Set<string>();
    for (const row of cached) {
      resolved.add(row.messageId);
      if (row.text === bodyById.get(row.messageId)) continue;
      out.set(row.messageId, { text: row.text, provider: row.provider });
    }

    // Yerel, ucretsiz dil kontrolu: Turkce oldugu anlasilan algilanmamis mesaj "tr" kaydedilir.
    // Hedef de Turkceyse (esnaf tarafi) saglayiciya hic gidilmez, orijinal gosterilir.
    const localTr = candidates.filter((m) => !m.sourceLangDetected && !resolved.has(m.id) && looksTurkish(m.body));
    if (localTr.length > 0) {
      await prisma.bookingMessage
        .updateMany({ where: { id: { in: localTr.map((m) => m.id) }, sourceLangDetected: false }, data: { sourceLang: "tr", sourceLangDetected: true } })
        .catch((err: unknown) => logger.warn({ err }, "booking_message_local_detect_save_failed"));
      if (sameLanguage("tr", targetLang)) for (const m of localTr) resolved.add(m.id);
    }

    const provider = getTranslationProvider();
    if (!provider.enabled || now.getTime() < pausedUntil) return out;
    // En yeniler once: uzun bir konusmanin ilk acilisinda kesilen kisim eski mesajlardir.
    const missing = candidates.filter((m) => !resolved.has(m.id)).slice(-GOOGLE_TRANSLATE_MAX_ITEMS);
    if (missing.length === 0) return out;

    const month = monthKey(now);
    const needed = missing.reduce((n, m) => n + billableChars(m.body), 0);
    const used = await this.monthChars(now);
    const budget = translateMonthlyCharBudget();
    if (used + needed > budget) {
      if (budgetLoggedMonth !== month) {
        budgetLoggedMonth = month;
        logger.error({ used, needed, budget, month }, "booking_message_translate_budget_exhausted: ay sonuna kadar orijinal gosteriliyor");
      }
      return out;
    }

    let results;
    try {
      results = await provider.translate(missing.map((m) => m.body), targetLang);
    } catch (err) {
      if (err instanceof TranslationAccessDeniedError) {
        pausedUntil = now.getTime() + PAUSE_AFTER_DENIED_MS;
        if (!deniedLogged) {
          deniedLogged = true;
          logger.error(
            { detail: err.detail, provider: provider.id },
            "booking_message_translate_key_denied: anahtar reddedildi (API/IP kisiti ya da faturalama); mesajlar orijinal gosteriliyor",
          );
        }
        return out;
      }
      pausedUntil = now.getTime() + PAUSE_AFTER_FAILURE_MS;
      logger.warn({ err, count: missing.length, targetLang }, "booking_message_translate_failed");
      return out;
    }
    deniedLogged = false;

    const rows = missing.map((m, i) => ({
      messageId: m.id,
      targetLang,
      // Ayni dil ciktiysa orijinal saklanir: es zamanli okuyucu onbellekten "cevrildi" gormesin.
      text: results[i].detectedLang && sameLanguage(results[i].detectedLang, targetLang) ? m.body : results[i].text,
      provider: provider.id,
      chars: billableChars(m.body),
    }));
    // Es zamanli iki okuyucu ayni cifti yazabilir; benzersiz anahtar ikinciyi yutar.
    await prisma.bookingMessageTranslation.createMany({ data: rows, skipDuplicates: true });
    if (usage?.month === month) usage.chars += needed;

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
      // Dilden bagimsiz metin ("ok", "m4", emoji) aynen doner: "cevrildi" gosterilmez.
      if (results[i].text === m.body) return;
      out.set(m.id, { text: results[i].text, provider: provider.id });
    });
    return out;
  }

  private async monthChars(now: Date): Promise<number> {
    const month = monthKey(now);
    if (usage && usage.month === month && Date.now() - usage.at < USAGE_TTL_MS) return usage.chars;
    const { thisMonth } = await this.monthlyUsage(now);
    usage = { month, chars: thisMonth, at: Date.now() };
    return thisMonth;
  }

  /** Yonetici ekrani: bu ay ve gecen ay saglayiciya gonderilen karakter, aylik butce. */
  async monthlyUsage(now = new Date()): Promise<{ thisMonth: number; lastMonth: number; monthStart: string; budget: number }> {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const [cur, last] = await Promise.all([
      prisma.bookingMessageTranslation.aggregate({ _sum: { chars: true }, where: { createdAt: { gte: start }, provider: { not: "noop" } } }),
      prisma.bookingMessageTranslation.aggregate({ _sum: { chars: true }, where: { createdAt: { gte: prev, lt: start }, provider: { not: "noop" } } }),
    ]);
    return {
      thisMonth: cur._sum.chars ?? 0,
      lastMonth: last._sum.chars ?? 0,
      monthStart: start.toISOString(),
      budget: translateMonthlyCharBudget(),
    };
  }
}

export const bookingMessageTranslationService = new BookingMessageTranslationService();
