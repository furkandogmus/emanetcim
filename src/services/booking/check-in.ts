/**
 * Check-in: durum, calisma saati, muhur kaydi (P1-23), odeme kaniti (P1-9).
 */
import prisma from '@/lib/db';

import logger from '@/lib/logger';
import { isOpenForHandover } from '@/lib/shop-schedule';
import { loadScheduleParts } from '@/services/ShopScheduleService';
import { totalBagCount } from '@/lib/bag-pricing';
import { sealService } from '@/services/SealService';
import { getPricingRules } from '@/lib/platform-settings';
import { moneyToNumber } from '@/lib/money';
import { PartnerCheckInResult } from '@/types/partner-booking';
import { bookingEventService } from '@/services/BookingEventService';
import { paymentService, type PaymentActor } from '@/services/PaymentService';
import type { CheckInSealPayload } from '@/services/BookingService';
import { notifyGuestOfHandover, type HandoverActor } from '@/services/booking/handover';
import { canOperateBookingAtShop } from '@/services/booking/access';
import { withShopCapacityLock } from '@/services/booking/capacity-lock';
import { checkCapacityReentryTx } from '@/services/booking/capacity-reentry';
import { isOutsideCapacityCount } from '@/services/booking/create';
import { writeAuditLog } from '@/lib/audit-log';

/** Kilitli kapasite kontrolu onaysiz asim buldu; transaction geri sarilir. */
class CheckInCapacityFullError extends Error {}

export type CheckInOptions = {
  /**
   * Esnaf "dukkan kapali gorunuyor, yine de teslim al" onayini verdi. Kayitli
   * saatler cogu dukkanda sema varsayilaninda kaldigi icin gercekte acik dukkan
   * misafiri geri ceviriyordu. Yalnizca sahip/yonetici icin gecerli; olaya
   * `outside_hours: true` yazilir.
   */
  outsideHours?: boolean;
  /**
   * Misafire teslim bildirimi. Walk-in `false` gecer: misafir tezgahta ve
   * kendi onay e-postasini zaten aliyor.
   */
  notifyGuest?: boolean;
  /**
   * Esnaf "Kapasite dolu, yine de teslim al" onayini verdi. Valiz tezgahta:
   * fiziksel teslim sert engellenmez, asim olaya ve denetim kaydina yazilir.
   * Dukkanda islem yetkisi olan herkes verebilir (calisan dahil).
   */
  overCapacity?: boolean;
};

/** Saat disi onayi bu aktor icin gecerli mi? Web ve mobil ayni kurali buradan alir. */
export function canOverrideClosedHours(
  shop: { ownerId: string },
  actor?: Pick<PaymentActor, 'id' | 'role'>,
): boolean {
  if (!actor) return false;
  return actor.role === 'ADMIN' || shop.ownerId === actor.id;
}

export async function checkIn(
  bookingId: string,
  seals: CheckInSealPayload | undefined,
  actor: HandoverActor,
  opts: CheckInOptions = {},
): Promise<PartnerCheckInResult> {
  try {
    const existing = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { shop: true, seals: true, guest: { select: { email: true } } },
    });
    if (!existing) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: 'Rezervasyon bulunamadı.',
      };
    }
    // Yetki serviste: onay/ret gibi, tasiyicinin unutabilecegi bir kontrol degil.
    if (!(await canOperateBookingAtShop(existing, actor))) {
      return { ok: false, code: 'FORBIDDEN', message: 'Bu rezervasyon için yetkiniz yok.' };
    }
    /*
      Kurallar burada okunuyor cunku hem saat toleransi hem muhur zorunlulugu
      bunlara bagli. Iki ayri okuma yapmak, ayni istekte iki kez ayni satiri
      cekmek olurdu.
    */
    const rules = await getPricingRules();

    if (existing.status !== 'PAID' && (existing.status as string) !== 'APPROVED') {
      return {
        ok: false,
        code: 'INVALID_STATUS',
        message: `Check-in için onaylanmış veya ödenmiş olmalı (durum: ${existing.status}).`,
      };
    }
    const now = new Date();
    const scheduleParts = (await loadScheduleParts([existing.shopId])).get(existing.shopId);
    const openNow = isOpenForHandover(
      {
        open247: existing.shop.open247,
        openingTime: existing.shop.openingTime,
        closingTime: existing.shop.closingTime,
        timeZone: existing.shop.timezone,
        ...scheduleParts,
      },
      now,
      rules.checkInGraceMin,
    );
    const overrideHours =
      !openNow && opts.outsideHours === true && canOverrideClosedHours(existing.shop, actor);
    if (overrideHours) {
      logger.info({ bookingId, actorId: actor?.id }, 'checkin_outside_hours_confirmed');
    }
    if (!openNow && !overrideHours) {
      logger.warn('BookingService::checkIn: dükkan kapalı saat aralığında');
      return {
        ok: false,
        code: 'SHOP_CLOSED',
        message:
          'Dükkanın kayıtlı çalışma saatlerinin dışındasınız. Gerçek saatleriniz farklıysa çalışma saatlerini düzeltip tekrar deneyin.',
      };
    }

    /**
     * MÜHÜR KAYDI OLMADAN BAVUL KABUL EDİLMEZ — ayar açıksa (P1-23).
     *
     * 2026-08-22'de `BookingSeal` tablosu TAMAMEN BOŞTU, buna karşılık 3
     * `CHECKED_IN` rezervasyon vardı: üç bavul dükkanda ama hangi mühürle
     * mühürlendikleri hiçbir yerde kayıtlı değil. Mühür, anlaşmazlıkta
     * zilyetliğin kanıtıdır — "bu bavul mühürlü teslim alındı, numarası şu,
     * çıkışta aynı mühür sağlamdı". Kaydı yoksa platform hiçbir şey ispat edemez.
     *
     * `SEAL_REQUIRED` hata kodu tipte ZATEN VARDI ama hiç kullanılmıyordu —
     * zorlama planlanmış, hiç uygulanmamıştı.
     *
     * Ayar VARSAYILAN OLARAK KAPALI: lansmanda esnafın elinde mühür olmayabilir
     * ve açık olması check-in'i tamamen bloke eder.
     */
    if (rules.requireSealsOnCheckIn) {
      const bagCount = totalBagCount(
        existing.bagCountS,
        existing.bagCountM,
        existing.bagCountXl,
      );
      const providedSeals = seals?.sealAssignments?.length ?? 0;
      if (bagCount > 0 && providedSeals === 0) {
        return {
          ok: false,
          code: 'SEAL_REQUIRED',
          message: `Bu rezervasyonda ${bagCount} valiz var; her biri için mühür numarası girilmeli.`,
        };
      }
      if (providedSeals > 0 && providedSeals !== bagCount) {
        return {
          ok: false,
          code: 'SEAL_COUNT_MISMATCH',
          message: `${bagCount} valiz için ${providedSeals} mühür girildi; sayılar eşit olmalı.`,
        };
      }
    }

    /**
     * ÖDEME KANITI OLMADAN BAVUL KABUL EDİLMEZ (P1-9).
     *
     * 2026-08-22'de prod'da 7 rezervasyon ödeme kaydı olmadan ilerlemişti;
     * ikisinde bavul zaten dükkana teslim edilmişti. Kural yoktu.
     *
     * Doğru kural sağlayıcıya bağlıdır, sabit değil:
     *   - Sağlayıcı ONLINE tahsil ediyorsa (`capturesOnline`), para check-in'den
     *     ÖNCE alınmış olmalı. Alınmamışsa check-in reddedilir — misafir
     *     ödemeden bavul bırakamaz.
     *   - Sağlayıcı online tahsil ETMİYORSA (lansmandaki `manual`, yani dükkanda
     *     tahsilat), check-in **tam olarak paranın el değiştirdiği andır**.
     *     O yüzden burada tahsil ediliyor: niyet yoksa açılıyor, sonra
     *     yakalanıyor. Esnafın "aldım" beyanı deftere ve denetim izine yazılıyor.
     *
     * SIRA ÖNEMLİ — önce tahsilat, sonra check-in. Aradaki bir çökme `PAID` +
     * defter satırı bırakır ki bu GEÇERLİ bir durumdur (ödendi, henüz teslim
     * alınmadı). Ters sıra ise `CHECKED_IN` ama ödemesiz bırakırdı — düzeltmeye
     * çalıştığımız hatanın ta kendisi.
     */
    // Muhurler tahsilattan ONCE dogrulanir: yanlis bir numara parayi "alindi" diye yazdirmasin.
    if (seals?.sealAssignments?.length || seals?.faultySealNumbers?.length) {
      await sealService.assertCheckInSealsUsable({
        shopId: existing.shopId,
        assignments: seals.sealAssignments ?? [],
        faultySealNumbers: seals.faultySealNumbers ?? [],
      });
    }

    /*
      Bayat rezervasyon (24 saatten eski APPROVED) check-in'de kapasite sayimina
      geri girer. Kontrol TAHSILATTAN ONCE: dukkanda tahsilat modunda
      `markCaptured` durumu PAID yapar ve sonraki deneme bayatligi goremezdi.
    */
    const reentry = isOutsideCapacityCount(existing, now);
    const overCapacityConfirmed = opts.overCapacity === true;
    let overCapacity = false;
    if (reentry) {
      const pre = await withShopCapacityLock(
        existing.shopId,
        (tx) => checkCapacityReentryTx(tx, existing, 'CHECKED_IN', now),
        'checkInCapacityPrecheck',
      );
      if (!pre.ok) {
        if (!overCapacityConfirmed) return capacityFull();
        overCapacity = true;
      }
    }

    const alreadyCaptured = await paymentService.hasCapturedPayment(bookingId);
    if (!alreadyCaptured) {
      if (paymentService.capabilities.capturesOnline) {
        return {
          ok: false,
          code: 'PAYMENT_REQUIRED',
          message:
            'Bu rezervasyonun ödemesi alınmamış. Ödeme tamamlanmadan bavul teslim alınamaz.',
        };
      }

      const totalPrice = moneyToNumber(existing.totalPrice);
      const intent = await paymentService.openIntent({
        bookingId,
        amount: totalPrice,
        actor,
      });
      if (!intent.ok) {
        logger.error(
          { bookingId, code: intent.code, message: intent.message },
          'checkin_payment_intent_failed',
        );
        return {
          ok: false,
          code: 'PAYMENT_REQUIRED',
          message: 'Ödeme kaydı açılamadı; check-in tamamlanamıyor.',
        };
      }

      const captured = await paymentService.markCaptured({
        bookingId,
        actor,
        capacityOverride: overCapacityConfirmed,
      });
      if (!captured.ok) {
        logger.error(
          { bookingId, code: captured.code, message: captured.message },
          'checkin_payment_capture_failed',
        );
        return {
          ok: false,
          code: 'PAYMENT_REQUIRED',
          message: 'Tahsilat kaydedilemedi; check-in tamamlanamıyor.',
        };
      }
    }

    await withShopCapacityLock(existing.shopId, async (tx) => {
      /*
        Kilitli son kontrol: on kontrolden sonra dolan raf burada gorunur.
        `existing.status` gecisten onceki durum (tahsilat PAID yapmis olabilir).
      */
      if (reentry) {
        const locked = await checkCapacityReentryTx(tx, existing, 'CHECKED_IN', new Date());
        if (!locked.ok) {
          if (!overCapacityConfirmed) throw new CheckInCapacityFullError();
          overCapacity = true;
        }
      }
      const updateResult = await tx.booking.updateMany({
        where: {
          id: bookingId,
          bookingRowVersion: existing.bookingRowVersion,
          // Ikinci savunma: surum kacirilsa da iptal/teslim edilmis kayit geri acilmaz.
          status: { in: ['PAID', 'APPROVED'] },
        },
        data: {
          status: 'CHECKED_IN',
          // GERÇEKLEŞEN teslim alma anı. Rezerve pencere (`checkInTime`)
          // değişmez — planlanan ile gerçekleşenin karışması P1-10'du.
          checkedInAt: new Date(),
          bookingRowVersion: { increment: 1 },
          updatedAt: new Date(),
        },
      });

      if (updateResult.count === 0) {
        throw new Error("Concurrency conflict: Rezervasyon başka bir işlem tarafından güncellendi.");
      }

      /**
       * Mühür yazımı `SealService`'e devredilir — burada satır içi YAZILMAZ.
       *
       * Buradaki eski satır içi döngü doğrulamanın TAMAMINI atlıyordu:
       * mührün bu dükkana ait olup olmadığına, `ASSIGNED` durumunda olup
       * olmadığına ve payload içinde tekrar edip etmediğine bakmıyordu. Yani
       * BAŞKA BİR DÜKKANIN mührü ya da HÂLİHAZIRDA `IN_USE` bir mühür ikinci
       * bir valize takılabiliyordu — mührün kanıt değerini bitiren şey tam da
       * budur. `faultySealNumbers` alanı ise hiç okunmuyordu; esnafın
       * "bu mühür bozuk çıktı" beyanı sessizce düşüyordu.
       *
       * `applyCheckInWithinTx` bu doğrulamaların hepsini yapar ve aşağıdaki
       * catch bloğunun ZATEN beklediği hata dizgelerini (`SEAL_INVALID:*`,
       * `SEAL_NOT_ASSIGNED:*`, `duplicate_seal_in_assignments`, ...) fırlatır.
       */
      if (seals?.sealAssignments?.length || seals?.faultySealNumbers?.length) {
        await sealService.applyCheckInWithinTx(tx, {
          shopId: existing.shopId,
          bookingId,
          assignments: seals.sealAssignments ?? [],
          faultySealNumbers: seals.faultySealNumbers ?? [],
          /*
            KANIT FOTOGRAFI (2026-09-01). Bu satir `null` SABITTI ve
            `BookingSeal.photoUrl` uretimde hicbir zaman dolmuyordu -- oysa urun
            uc yerde "teslimde muhur ve fotograf" vaat ediyordu. Tek engel bir
            depolama karariydi; karar S3 olarak verildi.

            Deger SUNUCUDAN geliyor: `checkInAction` baytlari dogrulayip
            depolamaya yaziyor ve donen adresi buraya koyuyor. Istemcinin
            gonderdigi bir adres asla buraya ulasmaz.
          */
          sealPhotoUrl: seals.sealPhotoUrl ?? null,
        });
      }
    }, 'checkIn');

    /*
      Atesle-unut: teslim alma yazildi, olay kaydi onu bekletmez. `.catch` sart —
      yakalanmamis red sureci dusurur (`unhandled-rejection` mandali, tavan 0).
    */
    void bookingEventService.record({
      bookingId,
      event: "CHECKED_IN",
      actorId: actor?.id ?? null,
      actorRole: actor?.role ?? null,
      impersonatedBy: actor?.impersonatedBy ?? null,
      // Saat disi onay denetim izine girer; normal teslimde alan hic yazilmaz.
      metadata: {
        previousStatus: existing.status,
        ...(overrideHours ? { outside_hours: true } : {}),
        ...(overCapacity ? { over_capacity: true } : {}),
      },
    }).catch((err) => logger.error({ err, bookingId }, "booking_event_checked_in_failed"));

    if (overCapacity) {
      logger.warn({ bookingId, shopId: existing.shopId, actorId: actor?.id }, 'checkin_over_capacity_confirmed');
      writeAuditLog({
        actorUserId: actor?.id ?? null,
        actorRole: actor?.role ?? 'PARTNER',
        action: 'booking.checkin_over_capacity',
        entityType: 'Booking',
        entityId: bookingId,
        metadata: { shopId: existing.shopId, impersonatedBy: actor?.impersonatedBy ?? null },
      });
    }

    if (opts.notifyGuest !== false) notifyGuestOfHandover('checkIn', existing);

    return { ok: true };
  } catch (error) {
    if (error instanceof CheckInCapacityFullError) return capacityFull();
    logger.error({ error }, 'BookingService::checkIn Error');
    const msg = error instanceof Error ? error.message : String(error);
    if (msg === 'duplicate_seal_in_assignments') {
      return {
        ok: false,
        code: 'SEAL_INVALID',
        message: 'Aynı mühür numarası iki kez kullanılamaz.',
      };
    }
    if (msg === 'faulty_overlaps_assignment') {
      return {
        ok: false,
        code: 'FAULTY_OVERLAPS_ASSIGNMENT',
        message: 'Hatalı mühür ile atanan mühür aynı olamaz.',
      };
    }
    if (msg.startsWith('SEAL_FAULTY_INVALID')) {
      return {
        ok: false,
        code: 'SEAL_FAULTY_INVALID',
        message:
          'Hatalı işaretlenen mühür bulunamadı veya bu dükkana atanmamış.',
      };
    }
    if (msg.startsWith('SEAL_NOT_ASSIGNED')) {
      return {
        ok: false,
        code: 'SEAL_NOT_ASSIGNED',
        message: 'Mühür kullanılamıyor (atanmamış veya kullanımda).',
      };
    }
    if (msg.startsWith('SEAL_INVALID')) {
      return {
        ok: false,
        code: 'SEAL_INVALID',
        message: 'Mühür numarası geçersiz veya bu dükkana ait değil.',
      };
    }
    return {
      ok: false,
      code: 'UNKNOWN',
      message: 'Check-in sırasında beklenmeyen bir hata oluştu.',
    };
  }
}

function capacityFull(): PartnerCheckInResult {
  return {
    ok: false,
    code: 'CAPACITY_FULL',
    message: 'Dükkan kapasitesi dolu. Valiz tezgâhtaysa "yine de teslim al" onayıyla devam edebilirsiniz.',
  };
}

/**
 * Valizin teslim edilmesi (Check-out) + Erken Teslimat İadesi.
 */
