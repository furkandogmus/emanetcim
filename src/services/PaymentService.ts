import type { PaymentStatus, Prisma, Role } from "@prisma/client";
import prisma from "@/lib/db";
import { writeAuditLog } from "@/lib/audit-log";
import { withShopCapacityLock } from "@/services/booking/capacity-lock";
import { checkCapacityReentryTx } from "@/services/booking/capacity-reentry";
import logger from "@/lib/logger";
import { moneyToNumber } from "@/lib/money";
import { computeSplit } from "@/lib/platform-split";
import { effectiveCommissionRate } from "@/lib/platform-split";
import { getPricingRules } from "@/lib/platform-settings";
import { bookingEventService } from "./BookingEventService";
import { getPaymentProvider, type PaymentProvider } from "@/lib/payments";

/**
 * Ödeme defterinin TEK yazıcısı.
 *
 * NEDEN TEK KAPI: 2026-08-22 denetiminde para durumu üç ayrı yerden, üç ayrı
 * kuralla değişiyordu — `BookingService.markAsPaid` rezervasyonu `PAID` yapıp
 * hiç defter satırı yazmıyordu (prod'da 7 ödemesiz "ödenmiş" rezervasyon),
 * iptal akışı ham `updateMany` ile `REFUNDED` yazıyordu, ve `PaymentLog`
 * varsayılanı `SUCCESS` olduğu için script'ten atılan her satır "tahsil edildi"
 * anlamına geliyordu (karşılığı olmayan 3.480 TRY).
 *
 * Buradaki her metot iki şeyi birlikte yapar: defteri günceller ve
 * `BookingEvent`'e denetim izi bırakır. Ham `prisma.paymentLog.*` yazımı
 * yapmayın.
 *
 * PARA BİRİMİ: dışarıya `number` (TRY) veriliyor çünkü şema `Decimal(12,2)`
 * kullanıyor; sağlayıcıya giderken kuruşa (`Minor`) çevriliyor, çünkü PSP'lerin
 * tamamı tamsayı kuruş bekler ve float yuvarlama hatası orada para kaybettirir.
 */

export type PaymentActor = {
  id?: string | null;
  role?: Role | null;
  /**
   * Yonetici goruntuleme oturumu: dugmeye basan yonetici. `id` goruntulenen
   * kullanici olarak kalir; denetim satiri ikisini birlikte yazar.
   */
  impersonatedBy?: string | null;
};

export type LedgerResult<T = void> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

/** TRY -> kuruş. 120.505 gibi bir girdiyi de doğru yuvarlar. */
export function toMinor(amount: number): number {
  return Math.round(amount * 100);
}

/** Kuruş -> TRY. */
export function fromMinor(minor: number): number {
  return Math.round(minor) / 100;
}

/**
 * Hangi durumdan hangisine geçilebilir. Geçiş tablosunu koda gömmek yerine
 * burada tutuyoruz ki "SUCCESS iken tekrar SUCCESS yazma" gibi sessiz hatalar
 * test edilebilir bir kuralla engellensin.
 */
const ALLOWED_TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> = {
  PENDING: ["AUTHORIZED", "CAPTURING", "FAILED", "CANCELLED"],
  AUTHORIZED: ["CAPTURING", "FAILED", "CANCELLED"],
  // Tahsilat hakki atomik olarak alindiktan sonraki gecici durum -- bkz.
  // markCaptured().
  CAPTURING: ["SUCCESS", "FAILED"],
  SUCCESS: ["REFUNDED", "PARTIALLY_REFUNDED"],
  PARTIALLY_REFUNDED: ["REFUNDED", "PARTIALLY_REFUNDED"],
  FAILED: ["PENDING"],
  REFUNDED: [],
  CANCELLED: [],
};

function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export class PaymentService {
  constructor(private readonly provider: PaymentProvider = getPaymentProvider()) {}

  /** Aktif sağlayıcının yetenekleri. UI ve kamuya açık metinler bunu okumalı. */
  get capabilities() {
    return this.provider.capabilities;
  }

  /**
   * Rezervasyon için ödeme niyeti açar (idempotent).
   *
   * Aynı `bookingId` için ikinci çağrı yeni satır YARATMAZ, mevcut satırı döner.
   * Böylece "kullanıcı ödeme sayfasını iki kez açtı" senaryosu iki defter satırı
   * üretmez.
   */
  async openIntent(params: {
    bookingId: string;
    amount: number;
    currency?: string;
    actor?: PaymentActor;
  }): Promise<LedgerResult<{ redirectUrl: string | null; status: PaymentStatus }>> {
    const currency = params.currency ?? "TRY";
    if (!(params.amount > 0)) {
      return { ok: false, code: "INVALID_AMOUNT", message: "Tutar sıfırdan büyük olmalı." };
    }

    const existing = await prisma.paymentLog.findUnique({
      where: { bookingId: params.bookingId },
    });
    if (existing) {
      return {
        ok: true,
        value: { redirectUrl: null, status: existing.status },
      };
    }

    const idempotencyKey = `intent:${params.bookingId}`;
    const intent = await this.provider.createIntent({
      bookingId: params.bookingId,
      amountMinor: toMinor(params.amount),
      currency,
      idempotencyKey,
    });

    const status: PaymentStatus = intent.capturedImmediately ? "SUCCESS" : "PENDING";
    await prisma.paymentLog.create({
      data: {
        bookingId: params.bookingId,
        amount: params.amount,
        currency,
        provider: this.provider.capabilities.id,
        providerRef: intent.providerRef,
        idempotencyKey,
        status,
        capturedAt: intent.capturedImmediately ? new Date() : null,
      },
    });

    await this.audit(params.bookingId, "CREATED", params.actor, {
      payment: "intent_opened",
      provider: this.provider.capabilities.id,
      amount: params.amount,
      currency,
    });

    return { ok: true, value: { redirectUrl: intent.redirectUrl, status } };
  }

  /**
   * Parayı tahsil edilmiş olarak işaretler ve rezervasyonu `PAID` yapar.
   *
   * İkisi TEK transaction içinde: eskiden rezervasyon `PAID` olup defter boş
   * kalabiliyordu, bu ayrımın kendisi hataydı.
   */
  async markCaptured(params: {
    bookingId: string;
    actor?: PaymentActor;
    /** Sağlayıcı dışı bir tahsilatın (havale vb.) referansı. */
    externalReference?: string | null;
    /**
     * Cagiran (check-in) kapasite asimini esnafin acik onayiyla kabul etti:
     * asim olaya yine yazilir ama yonetici bayragi kalkmaz (onayi check-in kaydeder).
     */
    capacityOverride?: boolean;
  }): Promise<LedgerResult<{ transactionId: string | null }>> {
    const log = await prisma.paymentLog.findUnique({
      where: { bookingId: params.bookingId },
    });
    if (!log) {
      return {
        ok: false,
        code: "NO_INTENT",
        message: "Bu rezervasyon için açılmış bir ödeme kaydı yok.",
      };
    }
    if (log.status === "SUCCESS") {
      // Idempotent: aynı tahsilatın iki kez bildirilmesi hata değil.
      return { ok: true, value: { transactionId: log.transactionId } };
    }
    if (!canTransition(log.status, "CAPTURING")) {
      return {
        ok: false,
        code: "INVALID_TRANSITION",
        message: `Ödeme durumu ${log.status} iken tahsilat işaretlenemez.`,
      };
    }

    /*
      TAHSILAT HAKKI SAGLAYICIYA GITMEDEN ONCE ATOMIK OLARAK ALINIR
      (2026-09-10'da bulundu, `refund()`teki desenle ayni gerekce).

      Onceki hali `log.status`u yalnizca OKUYOR, sonra dogrudan
      `this.provider.capture()`i cagiriyordu. Ayni odemeye es zamanli iki
      `markCaptured()` cagrisi (ornegin check-in akisi ile bir webhook retry'i
      cakisirsa) IKISI DE `log.status = PENDING` okur, ikisi de kontrolu gecer
      ve saglayiciya IKI AYRI tahsilat istegi gider -- gercek bir PSP'de bu
      musteriden iki kez para cekmek demek. Defter tek satir oldugu icin sonuc
      yerelde fark edilmiyordu.

      `status: log.status` kosuluyla `CAPTURING`e geciren bu `updateMany`,
      yariscilardan yalnizca BIRINE hakki veriyor; kaybeden saglayiciya HIC
      gitmiyor.
    */
    const claim = await prisma.paymentLog.updateMany({
      where: { id: log.id, status: log.status },
      data: { status: "CAPTURING" },
    });
    if (claim.count === 0) {
      const fresh = await prisma.paymentLog.findUnique({ where: { id: log.id } });
      if (fresh?.status === "SUCCESS") {
        return { ok: true, value: { transactionId: fresh.transactionId } };
      }
      return {
        ok: false,
        code: "CONCURRENT_MODIFICATION",
        message: "Bu ödeme aynı anda başka bir işlemle güncelleniyor; tekrar deneyin.",
      };
    }

    let captured: Awaited<ReturnType<PaymentProvider["capture"]>>;
    try {
      captured = await this.provider.capture({
        bookingId: params.bookingId,
        providerRef: log.providerRef,
        amountMinor: toMinor(moneyToNumber(log.amount)),
        currency: log.currency,
      });
    } catch (err) {
      // CAPTURING'de asili kalmasin: hakki geri birak, "FAILED"e dus.
      await prisma.paymentLog
        .update({
          where: { id: log.id },
          data: { status: "FAILED", failureReason: String(err).slice(0, 500) },
        })
        .catch((e) => logger.error({ err: e, bookingId: params.bookingId }, "payment_capture_revert_failed"));
      throw err;
    }
    const transactionId = params.externalReference ?? captured.transactionId;

    // Paylaşım, tahsilatla AYNI işlemde yazılır. Ayrı yazılsaydı araya giren bir
    // hata "tahsil edilmiş ama paylaşımı olmayan" bir ödeme bırakırdı -- bu
    // servisin var olma sebebi olan hatanın (karşılığı olmayan para kaydı) tam
    // olarak aynısı, yalnızca bir katman aşağıda.
    const booking = await prisma.booking.findUnique({
      where: { id: params.bookingId },
      select: { shopId: true },
    });
    /*
      ORAN AYARDAN DEGIL, YURURLUKTEKI ORANDAN.

      `PlatformSettings.platformCommissionRate` uretimde 0.5000 duruyor ama aktif
      saglayici `manual`: para dukkanda, esnafin kendi kasasina giriyor. Ayardaki
      orani dogrudan uygulamak, her tahsilatta `PaymentSplit`e hic tahsil
      edilmeyecek bir %50'lik alacak DONDURUYORDU -- ve bu satirlar defterde
      kalicidir. Bkz. `platform-split.ts` -> `effectiveCommissionRate`.
    */
    const rules = await getPricingRules();
    const commissionRate = effectiveCommissionRate(
      rules.platformCommissionRate,
      // SERVISIN KENDI saglayicisi -- modul seviyesindeki degil. Saglayici
      // enjekte edilebiliyor; kurali global halden okumak, online bir saglayiciyla
      // kurulmus bir servisi de komisyonsuz birakirdi.
      this.provider.capabilities.capturesOnline,
    );
    const gross = moneyToNumber(log.amount);
    const split = computeSplit(gross, commissionRate);

    /*
      Bayat `PENDING`/`APPROVED` rezervasyon `PAID` olunca kapasite sayimina geri
      girer; gecis dukkan kilidi altinda kapasiteyi sorar. Asimda odeme ASLA
      dusmez (para cekildi, PSP geri cagrisi): yonetici icin bayrak yazilir.
    */
    let capacityExceeded: string | null = null;
    const finalize = async (tx: Prisma.TransactionClient) => {
      if (booking) {
        const current = await tx.booking.findUnique({
          where: { id: params.bookingId },
          select: {
            id: true, shopId: true, status: true, checkInTime: true, checkOutTime: true,
            bagCountS: true, bagCountM: true, bagCountXl: true,
          },
        });
        if (current) {
          const reentry = await checkCapacityReentryTx(tx, current, "PAID");
          capacityExceeded = reentry.ok ? null : reentry.message;
        }
      }
      await tx.paymentLog.update({
        where: { id: log.id },
        data: {
          status: "SUCCESS",
          transactionId,
          providerRef: captured.providerRef,
          capturedAt: new Date(),
          failureReason: null,
        },
      });
      await tx.booking.update({
        where: { id: params.bookingId },
        data: { status: "PAID" },
      });
      if (booking) {
        // upsert: aynı tahsilatın iki kez bildirilmesi ikinci bir paylaşım
        // satırı üretmemeli. paymentLogId @unique olduğu için yarış da burada
        // kırılır, sessizce çiftlenmez.
        await tx.paymentSplit.upsert({
          where: { paymentLogId: log.id },
          create: {
            paymentLogId: log.id,
            shopId: booking.shopId,
            grossAmount: split.grossAmount,
            commissionRate: split.commissionRate,
            platformCommission: split.platformCommission,
            merchantAmount: split.merchantAmount,
            currency: log.currency,
            status: "PENDING",
          },
          update: {},
        });
      }
    };
    if (booking) {
      await withShopCapacityLock(booking.shopId, finalize, "markCaptured");
    } else {
      await prisma.$transaction(finalize);
    }

    await this.audit(params.bookingId, "PAID", params.actor, {
      provider: this.provider.capabilities.id,
      transactionId,
      amount: moneyToNumber(log.amount),
      ...(capacityExceeded ? { capacity_exceeded: true, ...(params.capacityOverride ? { over_capacity_confirmed: true } : {}) } : {}),
    });
    if (capacityExceeded && !params.capacityOverride && booking) {
      logger.warn({ bookingId: params.bookingId, shopId: booking.shopId }, "payment_capacity_exceeded");
      // Yonetici denetim kaydinda `booking.capacity_exceeded_on_payment` ile suzulur.
      writeAuditLog({
        actorUserId: params.actor?.id ?? null,
        actorRole: params.actor?.role ?? "SYSTEM",
        action: "booking.capacity_exceeded_on_payment",
        entityType: "Booking",
        entityId: params.bookingId,
        metadata: { shopId: booking.shopId, reason: capacityExceeded },
      });
    }

    return { ok: true, value: { transactionId } };
  }

  /** Tahsilat başarısız. Rezervasyon durumu DEĞİŞMEZ — ödenmemiş sayılır. */
  async markFailed(params: {
    bookingId: string;
    reason: string;
    actor?: PaymentActor;
  }): Promise<LedgerResult> {
    const log = await prisma.paymentLog.findUnique({
      where: { bookingId: params.bookingId },
    });
    if (!log) {
      return { ok: false, code: "NO_INTENT", message: "Ödeme kaydı yok." };
    }
    if (!canTransition(log.status, "FAILED")) {
      return {
        ok: false,
        code: "INVALID_TRANSITION",
        message: `Ödeme durumu ${log.status} iken başarısız işaretlenemez.`,
      };
    }
    await prisma.paymentLog.update({
      where: { id: log.id },
      data: { status: "FAILED", failureReason: params.reason.slice(0, 500) },
    });
    await this.audit(params.bookingId, "MODIFIED", params.actor, {
      payment: "failed",
      reason: params.reason,
    });
    return { ok: true, value: undefined };
  }

  /**
   * İade. Tutar verilmezse kalan bakiyenin tamamı iade edilir.
   *
   * Kısmi iade `PARTIALLY_REFUNDED` üretir; toplam iade `amount`'a ulaşınca
   * durum `REFUNDED` olur. Eskiden yalnızca "hepsi REFUNDED" vardı ve kısmi
   * iade defterde görünmüyordu.
   */
  async refund(params: {
    bookingId: string;
    amount?: number;
    reason: string;
    actor?: PaymentActor;
  }): Promise<LedgerResult<{ refundedTotal: number; status: PaymentStatus }>> {
    const log = await prisma.paymentLog.findUnique({
      where: { bookingId: params.bookingId },
    });
    if (!log) {
      return { ok: false, code: "NO_INTENT", message: "Ödeme kaydı yok." };
    }

    const total = moneyToNumber(log.amount);
    const already = moneyToNumber(log.refundedAmount);
    const remaining = Math.round((total - already) * 100) / 100;
    if (remaining <= 0) {
      return { ok: false, code: "NOTHING_TO_REFUND", message: "İade edilecek bakiye yok." };
    }

    const requested = params.amount ?? remaining;
    if (requested <= 0 || requested > remaining) {
      return {
        ok: false,
        code: "INVALID_AMOUNT",
        message: `İade tutarı 0 ile ${remaining} arasında olmalı.`,
      };
    }

    const nextTotal = Math.round((already + requested) * 100) / 100;
    const nextStatus: PaymentStatus =
      nextTotal >= total ? "REFUNDED" : "PARTIALLY_REFUNDED";
    if (!canTransition(log.status, nextStatus)) {
      return {
        ok: false,
        code: "INVALID_TRANSITION",
        message: `Ödeme durumu ${log.status} iken iade edilemez.`,
      };
    }

    /*
      IADE HAKKI SAGLAYICIYA GITMEDEN ONCE ATOMIK OLARAK ALINIR
      (2026-09-02'de gercek veritabaninda olculdu).

      Yukaridaki `remaining` hesabi okuma-sonra-yazma: ayni odemeye bes es
      zamanli 40 TL iade istegi geldiginde besi de `refundedAmount = 0` okur,
      besi de sinir kontrolunu gecer ve BESI DE saglayiciya iade cagrisi
      yapardi. Defter son yazani tuttugu icin 40 TL gorunuyordu -- yani KAYIT
      dogru, DUNYA yanlis: gercek bir saglayicida bes ayri iade islemi.

      Bugun gorunmuyor cunku aktif saglayici tahsilat yapmiyor (no-op). PSP
      baglandigi gun bu, musteriye bes kez para iadesi demek.

      `refundedAmount` kosullu artiriliyor: yalnizca defter HALA okudugumuz
      degerdeyse geciyor. Kaybeden cagri saglayiciya HIC gitmez. Ayni kalip
      kupon kotasinda, muhur atamasinda ve iptalde calisiyor.
    */
    const hak = await prisma.paymentLog.updateMany({
      where: { id: log.id, refundedAmount: log.refundedAmount },
      data: { refundedAmount: nextTotal, status: nextStatus },
    });
    if (hak.count === 0) {
      return {
        ok: false,
        code: "CONCURRENT_MODIFICATION",
        message: "Bu ödeme aynı anda başka bir işlemle güncellendi; tekrar deneyin.",
      };
    }

    const result = await this.provider.refund({
      bookingId: params.bookingId,
      providerRef: log.providerRef,
      amountMinor: toMinor(requested),
      currency: log.currency,
      reason: params.reason,
    });

    // İade, paylaşımı da düzeltmek ZORUNDA. Aksi halde tamamı iade edilmiş bir
    // ödeme, esnafa ödenmeyi bekleyen PENDING bir paylaşım satırı bırakır ve
    // hakediş, geri verilmiş parayı içerir.
    const existingSplit = await prisma.paymentSplit.findUnique({
      where: { paymentLogId: log.id },
    });

    await prisma.$transaction(async (tx) => {
      await tx.paymentLog.update({
        where: { id: log.id },
        data: {
          status: nextStatus,
          refundedAmount: nextTotal,
          refundedAt: new Date(),
          providerRef: result.providerRef ?? log.providerRef,
        },
      });

      if (existingSplit) {
        if (nextStatus === "REFUNDED") {
          // Tamamı iade: paylaşım geri alınır. Tutarlar SİLİNMEZ, tarihsel
          // kayıt olarak durur -- ne kadarın hangi oranla bölünmüş olduğu
          // mutabakatta hâlâ gerekir.
          await tx.paymentSplit.update({
            where: { id: existingSplit.id },
            data: { status: "REVERSED" },
          });
        } else {
          // Kısmi iade: kalan tutar, KAYDIN KENDİ oranıyla yeniden bölünür.
          // Güncel ayarı kullanmak, aradan geçen sürede oran değiştiyse geçmiş
          // bir ödemeyi bugünkü komisyonla yeniden hesaplamak olurdu.
          const remainingGross = Math.round((total - nextTotal) * 100) / 100;
          const rebalanced = computeSplit(
            remainingGross,
            moneyToNumber(existingSplit.commissionRate),
          );
          await tx.paymentSplit.update({
            where: { id: existingSplit.id },
            data: {
              grossAmount: rebalanced.grossAmount,
              platformCommission: rebalanced.platformCommission,
              merchantAmount: rebalanced.merchantAmount,
            },
          });
        }
      }
    });

    await this.audit(params.bookingId, "REFUNDED", params.actor, {
      provider: this.provider.capabilities.id,
      amount: requested,
      refundedTotal: nextTotal,
      /**
       * false ise para HENÜZ misafire ulaşmadı — manuel sağlayıcıda iade
       * fizikseldir. Operasyon panelinin takip etmesi gereken alan budur.
       */
      settled: result.settled,
      reason: params.reason,
    });

    return { ok: true, value: { refundedTotal: nextTotal, status: nextStatus } };
  }

  /** Tahsilat yapılmadan niyeti kapatır (rezervasyon iptali). */
  async cancelIntent(params: {
    bookingId: string;
    actor?: PaymentActor;
  }): Promise<LedgerResult> {
    const log = await prisma.paymentLog.findUnique({
      where: { bookingId: params.bookingId },
    });
    if (!log) return { ok: true, value: undefined };
    if (!canTransition(log.status, "CANCELLED")) {
      return {
        ok: false,
        code: "INVALID_TRANSITION",
        message: `Ödeme durumu ${log.status} iken iptal edilemez.`,
      };
    }
    await prisma.paymentLog.update({
      where: { id: log.id },
      data: { status: "CANCELLED" },
    });
    await this.audit(params.bookingId, "CANCELLED", params.actor, {
      payment: "intent_cancelled",
    });
    return { ok: true, value: undefined };
  }

  /** Tahsil edilmiş para var mı? Hakediş ve iptal akışları bunu sorar. */
  async hasCapturedPayment(bookingId: string): Promise<boolean> {
    const log = await prisma.paymentLog.findFirst({
      where: {
        bookingId,
        status: { in: ["SUCCESS", "PARTIALLY_REFUNDED"] },
      },
      select: { id: true },
    });
    return !!log;
  }

  private async audit(
    bookingId: string,
    event: Parameters<typeof bookingEventService.record>[0]["event"],
    actor: PaymentActor | undefined,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await bookingEventService
      .record({
        bookingId,
        event,
        actorId: actor?.id ?? null,
        actorRole: actor?.role ?? null,
        impersonatedBy: actor?.impersonatedBy ?? null,
        metadata,
        // Defter kaydi: durum gecisini yasam dongusu ayrica yaziyor, kart ikinci kez guncellenmez.
        walletRefresh: false,
      })
      .catch((err) =>
        logger.error({ err, bookingId, event }, "payment_audit_failed"),
      );
  }
}

export const paymentService = new PaymentService();
