/**
 * Valiz revizyonu: gercekte teslim alinan valiz sayisi rezervasyondakinden farkliysa.
 *
 * NEDEN AYRI BIR MODUL (2026-08-25'te olculdu): bu islem IKI KEZ yazilmisti — web
 * `src/actions/partner.ts` (oner -> uygula iki adimli) ve mobil
 * `src/app/api/mobile/partner/bookings/[id]/bag-revision` (dogrudan uygula). Ikisi de
 * `prisma.booking.update` ile PARA alanlarina (`totalPrice`, `insuranceFee`) yaziyordu
 * ve UC yerde ayrisimisti:
 *
 *   1. **Durum kosulu birbirinin tersiydi.** Web `PAID | CHECKED_IN` istiyordu,
 *      mobil `APPROVED | PAID`. Yani ayni rezervasyon icin ayni islem web'de
 *      kabul edilip mobilde reddediliyordu (ve tersi).
 *   2. **Mobil `pendingBagRevision`'i TEMIZLEMIYORDU.** Web'den onerilmis bekleyen
 *      bir revizyon varken esnaf mobilden revizyon yaparsa, eski oneri kayitta
 *      kaliyor ve sonradan BIR KEZ DAHA uygulanabiliyordu — guncellenmis sayilarin
 *      uzerine eski delta biniyordu.
 *   3. Mobil `unitPrice` yaziyordu, web yazmiyordu.
 *
 * Tek govde. Durum kosulu ikisinin BIRLESIMI olarak birlestirildi
 * (`APPROVED | PAID | CHECKED_IN`): boylece hicbir tasiyici calisan bir yetenegini
 * kaybetmiyor ve "web'de olur, mobilde olmaz" tutarsizligi bitiyor. Daraltilmasi
 * gerekiyorsa bu bir IS KARARIDIR ve tek satirda yapilir.
 *
 * Para NOTU: bu islem fark tutarini TAHSIL ETMEZ (`settled: false`). Saglayici
 * `manual` oldugu surece tahsilat dukkanda yapilir; defterle baglanmasi ayri is
 * (P1-21). Bu yuzden `PaymentService` cagrilmaz — ama fark denetim izine yazilir.
 */
import { lockedBookingDiscount } from '@/lib/app-discount';
import { canOperateBookingAtShop } from '@/services/booking/access';
import { isBagRevisableStatus } from '@/lib/bag-revision-status';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import logger from '@/lib/logger';
import { moneyToNumber } from '@/lib/money';
import { getPricingRules } from '@/lib/platform-settings';
import { readPricingSnapshot } from '@/lib/pricing-snapshot';
import { computeAuthoritativeCheckoutTotals } from '@/lib/booking-server-price';
import { bookingEventService } from '@/services/BookingEventService';
import { assertCapacityTx } from '@/services/booking/create';
import { withShopCapacityLock } from '@/services/booking/capacity-lock';
import { BookingCapacityExceededError } from '@/services/booking/errors';
import { notificationService } from '@/services/NotificationService';
import { bookingNotificationEmail } from '@/services/booking/guest-contact';
import { DEFAULT_NOTIFICATION_LOCALE } from '@/lib/request-locale';
import { formatTryCurrency } from '@/lib/currency';
import { bcp47ForUiLocale } from '@/lib/intl-locale';

export type BagRevisionActor = {
  id: string;
  role: 'PARTNER' | 'ADMIN' | 'GUEST';
  /** Yonetici goruntuleme oturumunda dugmeye basan yonetici (bkz. `BookingEventService.record`). */
  impersonatedBy?: string | null;
  /**
   * Esnaf panelinden gelen istek. Personel `PARTNER` degildir (cogu `GUEST`); rolden
   * "dukkan tarafi" cikarilamaz, tasiyici bunu acikca soyler. Yetki yine uyelikten.
   */
  side?: 'shop';
};

function isShopSide(actor: BagRevisionActor): boolean {
  return actor.side === 'shop' || actor.role === 'PARTNER';
}

export type BagCounts = { bagCountS: number; bagCountM: number; bagCountXl: number };

export type BagRevisionErrorCode =
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'INVALID_STATUS'
  | 'INVALID_COUNTS'
  | 'NO_PENDING_REVISION'
  /* Yeni valiz sayisi slot kapasitesine sigmiyor. */
  | 'CAPACITY_EXCEEDED'
  /* Valizler MUHURLENMIS; artan valizin muhru olmazdi. */
  | 'SEAL_COUNT_MISMATCH'
  /*
    DEFECT_BACKLOG D5: check-in TAMAMLANDIKTAN SONRA (misafir gittikten
    sonra) esnaf fiyati ARTIRAN bir duzeltmeyi TEK BASINA onaylayamaz --
    oneri pendingBagRevision'a yazilir, misafirin onayi/reddi beklenir.
    Check-in ANINDA (APPROVED/PAID, misafir hala tezgahta) bu kapi
    calismaz -- o an sozlu onay yeterlidir, bkz. bag-revision.ts basi.
  */
  | 'GUEST_APPROVAL_REQUIRED'
  | 'UNKNOWN';

export type BagRevisionResult =
  | { ok: true; newTotal: number; delta: number }
  | { ok: false; code: BagRevisionErrorCode };

export type ProposeRevisionResult =
  | { ok: true; extraAmount: number }
  | { ok: false; code: BagRevisionErrorCode };

/**
 * Revizyona IZIN VERILEN durumlar — web ve mobilin birlesimi.
 * Ayrintili gerekce dosya basinda.
 */
// Liste `lib/bag-revision-status.ts`te (`BAG_REVISABLE_STATUSES`); mobil DTO da onu okur.
function isRevisable(status: string): boolean {
  return isBagRevisableStatus(status);
}

type RevisableBooking = NonNullable<Awaited<ReturnType<typeof findBooking>>>;

function findBooking(bookingId: string) {
  return prisma.booking.findUnique({
    where: { id: bookingId },
    /*
      `guest` GUEST_APPROVAL_REQUIRED kapisinda misafire bildirim gonderebilmek
      icin -- `bookingNotificationEmail` hesapli/hesapsiz ikisini de kapsayan
      TEK yerden okur (bkz. guest-contact.ts basi).
    */
    include: { shop: true, guest: { select: { email: true } } },
  });
}

/**
 * Rezervasyonu okur ve ALAN yetkisini dogrular.
 * Yetki servistedir: iki tasiyici bunu kendi tarafinda yazdiginda sapmisti.
 */
async function loadForRevision(
  bookingId: string,
  actor: BagRevisionActor,
): Promise<{ booking: RevisableBooking } | { error: BagRevisionErrorCode }> {
  const booking = await findBooking(bookingId);
  if (!booking) return { error: 'NOT_FOUND' };
  if (isShopSide(actor)) {
    if (!(await canOperateBookingAtShop(booking, actor))) return { error: 'FORBIDDEN' };
    return { booking };
  }
  /*
    HESAPLI misafir icin sahiplik burada dogrulanir (`booking.guestId`).
    HESAPSIZ (token'la giris yapan) misafir icin `guestId` bos olabilir --
    o durumda sahiplik CAGIRAN tarafta (route/action, e-posta/token
    eslesmesiyle) ZATEN dogrulanmis olmali; `bookingService.cancelBooking`
    ile ayni kalip (bkz. `guest-cancel/route.ts`).
  */
  if (actor.role === 'GUEST' && booking.guestId && booking.guestId !== actor.id) {
    return { error: 'FORBIDDEN' };
  }
  return { booking };
}

/**
 * Bekleyen oneriyi yazar. `proposeBagRevision` (esnaf oneri asamasi) ve
 * `applyBagRevision`in GUEST_APPROVAL_REQUIRED kapisi (esnaf dogrudan
 * uygulamaya calisip check-in sonrasi artis kapida takilinca) AYNI kaydi
 * uretir -- ikisi de misafirin onaylayacagi/reddedecegi tek bir yapi.
 */
async function persistPendingRevision(
  bookingId: string,
  counts: BagCounts,
  extraAmount: number,
  previousTotal: number,
  newTotal: number,
  rulesSource: string,
): Promise<void> {
  await prisma.booking.update({
    where: { id: bookingId },
    data: {
      pendingBagRevision: {
        ...counts,
        extraAmount,
        previousTotal,
        newTotal,
        rulesSource,
        recordedAt: new Date().toISOString(),
      } as Prisma.InputJsonValue,
    },
  });
}

/**
 * Toplamlari rezervasyonun KENDI kural kumesiyle hesaplar.
 *
 * Anlik kopya (`pricingSnapshot`) varsa o kullanilir: admin bir carpani
 * degistirdikten sonra yapilan bir revizyon, rezervasyonun TAMAMINI bugunku
 * fiyata cevirmemeli (P0-4 ile ayni sinif).
 */
async function recompute(
  booking: { pricingSnapshot: Prisma.JsonValue; shop: { pricePerDay: Prisma.Decimal }; checkInTime: Date; checkOutTime: Date },
  counts: BagCounts,
) {
  const snapshot = readPricingSnapshot(booking.pricingSnapshot);
  const rules = snapshot ?? (await getPricingRules());
  const totals = computeAuthoritativeCheckoutTotals(
    moneyToNumber(booking.shop.pricePerDay),
    counts.bagCountS,
    counts.bagCountM,
    counts.bagCountXl,
    new Date(booking.checkInTime),
    new Date(booking.checkOutTime),
    rules,
  );
  return {
    totals,
    rulesSource: snapshot ? 'booking_snapshot' : 'current_platform_settings',
    rules,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Revizyonu ONERIR: yalnizca `pendingBagRevision` kaydini yazar, rezervasyona DOKUNMAZ.
 *
 * `extraAmount` istemciden ALINMAZ — sunucuda hesaplanir. Eskiden istemciden
 * geliyordu, yani esnaf misafire gosterilecek ek ucreti kendisi yazabiliyordu (P1-8).
 */
export async function proposeBagRevision(
  bookingId: string,
  counts: BagCounts,
  actor: BagRevisionActor,
): Promise<ProposeRevisionResult> {
  try {
    const loaded = await loadForRevision(bookingId, actor);
    if ('error' in loaded) return { ok: false, code: loaded.error };
    const { booking } = loaded;

    if (!isRevisable(booking.status)) return { ok: false, code: 'INVALID_STATUS' };
    if (counts.bagCountS + counts.bagCountM + counts.bagCountXl < 1) {
      return { ok: false, code: 'INVALID_COUNTS' };
    }

    const { totals: after, rulesSource } = await recompute(booking, counts);
    const { totals: before } = await recompute(booking, {
      bagCountS: booking.bagCountS,
      bagCountM: booking.bagCountM,
      bagCountXl: booking.bagCountXl,
    });
    // Kilitli indirim onizlemede de dusulur -- bkz. applyBagRevision'daki ayni
    // gerekce (2026-09-10'da bulundu).
    // Kupon, davet, araci ve uygulama indirimi kilitli (`lockedBookingDiscount`).
    const lockedDiscountPreview = lockedBookingDiscount(booking);
    const afterTotal = Math.max(0, round2(after.subtotalBeforeCoupon - lockedDiscountPreview));
    const beforeTotal = Math.max(0, round2(before.subtotalBeforeCoupon - lockedDiscountPreview));
    const extraAmount = round2(afterTotal - beforeTotal);

    await persistPendingRevision(bookingId, counts, extraAmount, beforeTotal, afterTotal, rulesSource);

    return { ok: true, extraAmount };
  } catch (err) {
    logger.error({ err, bookingId }, 'propose_bag_revision_failed');
    return { ok: false, code: 'UNKNOWN' };
  }
}

/**
 * Revizyonu UYGULAR: valiz sayilarini ve yeniden hesaplanan toplami yazar.
 *
 * `counts` verilmezse bekleyen oneri kullanilir (web'in iki adimli akisi);
 * verilirse dogrudan uygulanir (mobilin tek adimli akisi). HER IKI durumda da
 * `pendingBagRevision` TEMIZLENIR — mobil bunu yapmadigi icin eski oneri kayitta
 * kaliyor ve tekrar uygulanabiliyordu.
 *
 * Sayilar ve toplam TEK `update` ile degisir; aralarinda bir an bile tutarsiz kalmazlar.
 */
export async function applyBagRevision(
  bookingId: string,
  actor: BagRevisionActor,
  opts: { counts?: BagCounts; source?: 'web' | 'mobile' } = {},
): Promise<BagRevisionResult> {
  try {
    const loaded = await loadForRevision(bookingId, actor);
    if ('error' in loaded) return { ok: false, code: loaded.error };
    const { booking } = loaded;

    if (!isRevisable(booking.status)) return { ok: false, code: 'INVALID_STATUS' };

    let counts = opts.counts;
    if (!counts) {
      const pending = booking.pendingBagRevision as Partial<BagCounts> | null;
      if (
        !pending ||
        typeof pending.bagCountS !== 'number' ||
        typeof pending.bagCountM !== 'number' ||
        typeof pending.bagCountXl !== 'number'
      ) {
        return { ok: false, code: 'NO_PENDING_REVISION' };
      }
      counts = {
        bagCountS: pending.bagCountS,
        bagCountM: pending.bagCountM,
        bagCountXl: pending.bagCountXl,
      };
    }
    if (counts.bagCountS + counts.bagCountM + counts.bagCountXl < 1) {
      return { ok: false, code: 'INVALID_COUNTS' };
    }

    /*
      Toplam SUNUCUDA yeniden hesaplaniyor; `pendingBagRevision` icindeki tutara
      GUVENILMIYOR — o kayit onerildigi anda yazildi, aradan zaman gecmis olabilir.
    */
    const { totals, rulesSource } = await recompute(booking, counts);

    /*
      SESSIZ KIRPMA YOK (2026-09-02'de gercek veritabaninda olculdu).

      `recompute` -> `clampBagCount(n, rules.maxBagsPerSlot)` istenen sayiyi
      platform sinirina KIRPIYOR ve eskiden sonuc yine `ok: true` donuyordu:

        istenen=100 -> sonuc ok, kayitli bagCountS: 50
        istenen=999 -> sonuc ok, kayitli bagCountS: 50, delta: 0

      Esnaf "100 valiz aldim" der, sistem 50 kaydeder ve BASARILI der. Rafta
      100 valiz, defterde 50: kapasite tasmasinin ta kendisi, ustelik hicbir
      uyari birakmadan. `delta: 0` donen ucuncu satir daha da yaniltici --
      esnaf hicbir sey degismedigini sanir.

      Bu ayrica kapasite kontrolunu ETKISIZ birakiyordu: kirpma ondan once
      oldugu icin kapasite kapisina her zaman sigan bir sayi gidiyordu.

      Sinir asildiginda dogru cevap kirpmak degil REDDETMEK. Mobil uc zaten
      oyle yapiyor (`z.number().max(20)`); servis kirpiyordu -- ayni girdi iki
      tasiyicida iki farkli sonuc veriyordu.
    */
    /*
      TESLIM ALINMIS VALIZ MUHURLUDUR -- SAYISI ARTIRILAMAZ.
      (2026-09-02'de gercek veritabaninda olculdu.)

      `REVISABLE_STATUSES` `CHECKED_IN`i iceriyor, yani valizler teslim alinip
      MUHURLENDIKTEN sonra da sayi degistirilebiliyordu. Olcum:

        check-in sonrasi : 2 valiz, 2 muhur
        valiz 2 -> 5     : ok: true, tutar 320 TL
        sonuc            : 5 valiz kayitli, 2 muhur bagli -> 3 valiz MUHURSUZ

      Muhur bu urunun temel guven mekanizmasi: teslimde esnaf muhru kontrol
      ediyor. Muhursuz kaydedilen valiz o kontrolden gecemez, ustelik misafir
      besinin parasini odemis olur. Muhur atama akisi YALNIZCA check-in'de var,
      dolayisiyla artan valizin muhru hicbir zaman olusmuyordu.

      Azaltmaya dokunulmuyor: valizin bir kismi erken alinmis olabilir ve
      fazladan muhur kaydi kimseyi muhursuz birakmaz.
    */
    if (booking.status === 'CHECKED_IN') {
      const bagliMuhur = await prisma.bookingSeal.count({ where: { bookingId } });
      const yeniToplamIstek =
        counts.bagCountS + counts.bagCountM + counts.bagCountXl;
      if (bagliMuhur > 0 && yeniToplamIstek > bagliMuhur) {
        logger.warn(
          { bookingId, bagliMuhur, yeniToplamIstek },
          "bag_revision_would_leave_unsealed_bags",
        );
        return { ok: false, code: 'SEAL_COUNT_MISMATCH' };
      }
    }

    const istenenToplam = counts.bagCountS + counts.bagCountM + counts.bagCountXl;
    const hesaplananToplam =
      totals.bagCountS + totals.bagCountM + totals.bagCountXl;
    if (hesaplananToplam !== istenenToplam) {
      logger.warn(
        { bookingId, istenenToplam, hesaplananToplam },
        "bag_revision_counts_clamped",
      );
      return { ok: false, code: 'INVALID_COUNTS' };
    }
    /*
      KUPON/REFERANS INDIRIMI KORUNUR (2026-09-10'da bulundu, `modifyBooking`
      ile ayni kok neden). `recompute`/`totals.subtotalBeforeCoupon` kupon/
      referans indirimini hic bilmiyor; kilitli indirim tutari (rezervasyon
      olusturulurken uygulanmis) burada dusulmezse esnafin valiz sayisini
      DUZELTMESI bile (ayni sayiyla) misafirin indirimini sessizce
      buharlastirirdi.
    */
    // Kupon, davet, araci ve uygulama indirimi kilitli (`lockedBookingDiscount`).
    const lockedDiscount = lockedBookingDiscount(booking);
    const newTotal = Math.max(0, round2(totals.subtotalBeforeCoupon - lockedDiscount));
    const previousTotal = moneyToNumber(booking.totalPrice);
    const delta = round2(newTotal - previousTotal);

    /*
      DEFECT_BACKLOG D5 (2026-09-12): CHECK-IN TAMAMLANDIKTAN SONRA (misafir
      valizi birakip GITTIKTEN sonra) esnaf fiyati ARTIRAN bir duzeltmeyi TEK
      BASINA uygulayamaz. Check-in ANINDA (APPROVED/PAID) bu kapi calismaz --
      misafir hala tezgahta, sozlu onay yeterli; `reviseBagsAction`in kendi
      yorumu bu ayrimi zaten bekliyordu ("onay akisi kurulursa hazir duruyor").
      ADMIN ve GUEST'in kendisi (onayladiginda) bu kapidan gecer.
    */
    if (booking.status === 'CHECKED_IN' && delta > 0 && isShopSide(actor) && actor.role !== 'ADMIN') {
      await persistPendingRevision(bookingId, counts, delta, previousTotal, newTotal, rulesSource);
      const guestEmail = bookingNotificationEmail(booking);
      if (guestEmail) {
        void notificationService
          .sendBagRevisionApprovalRequest(
            guestEmail,
            bookingId,
            { shopName: booking.shop.name, extraAmount: delta, newTotal },
            booking.locale ?? DEFAULT_NOTIFICATION_LOCALE,
          )
          .catch((err) => logger.warn({ err, bookingId }, 'bag_revision_approval_email_failed'));
      } else {
        const locale = booking.locale ?? DEFAULT_NOTIFICATION_LOCALE;
        notificationService.pushGuestOnly(bookingId, 'bagRevision', locale, {
          total: formatTryCurrency(newTotal, bcp47ForUiLocale(locale)),
        });
      }
      return { ok: false, code: 'GUEST_APPROVAL_REQUIRED' };
    }

    /*
      KAPASITE KONTROLU -- ve TEK ISLEMDE.

      2026-09-02'den beri kontrol `updateReservedBags`teydi ve YALNIZCA slot
      defteri (`ReservationSlot`) olan rezervasyonlara bakiyordu. Prod'da o
      tablo bostu, yani gercekte HICBIR revizyon kapasiteye bakilmadan
      uygulaniyordu: esnaf sayiyi dukkan kapasitesinin ustune cikarabiliyordu.
      Slot defteri 2026-12-06'da kaldirildi; kontrol artik olusturma ve
      degistirme ile AYNI kapida (`assertCapacityTx`), rezervasyonun KENDI payi
      sayimdan dusulerek. Dukkan satiri kilitlenir: olusturma da ayni satiri
      kilitliyor, yani es zamanli bir rezervasyon ayni yeri iki kez alamaz.

      Tek transaction: kontrol ile yazim arasinda baska bir rezervasyon
      giremesin, surec arada olurse tutar ile yer kaplamasi ayrismasin.
    */
    const yeniToplam = totals.bagCountS + totals.bagCountM + totals.bagCountXl;
    const slotSonucu = await withShopCapacityLock(booking.shopId, async (tx) => {
      /*
        KILITTEN SONRA TAZE OKUMA (2026-12-06, PG16'da yeniden uretildi). Yukaridaki
        her sey kilitten ONCE okundu. Kilidi once bekleyen bir degistirme
        pencereyi W1'den W2'ye tasiyip commit ederse eski pencere bos sayilir ve
        valiz dolu W2'ye yazilir (5 kapasitede 7); tutar da W1'in gun sayisiyla
        hesaplanmis olur ve degistirmenin yazdigi tutari ezer. Pencere, valiz ya
        da tutar degistiyse yeniden fiyatlamak yerine reddedilir: fiyat modeli
        (anlik goruntu, kilitli indirim, check-in sonrasi onay kapisi) kilit
        disinda kuruldu. `INVALID_STATUS` web'de "durum degisti, yenileyip tekrar
        deneyin" metnine duser.
      */
      const taze = await tx.booking.findUnique({
        where: { id: bookingId },
        select: {
          status: true,
          checkInTime: true,
          checkOutTime: true,
          bagCountS: true,
          bagCountM: true,
          bagCountXl: true,
          totalPrice: true,
          shop: { select: { capacity: true } },
        },
      });
      if (!taze || !isRevisable(taze.status)) return { ok: false as const, code: 'INVALID_STATUS' as const };
      if (
        taze.checkInTime.getTime() !== booking.checkInTime.getTime() ||
        taze.checkOutTime.getTime() !== booking.checkOutTime.getTime() ||
        taze.bagCountS !== booking.bagCountS ||
        taze.bagCountM !== booking.bagCountM ||
        taze.bagCountXl !== booking.bagCountXl ||
        moneyToNumber(taze.totalPrice) !== previousTotal
      ) {
        return { ok: false as const, code: 'INVALID_STATUS' as const };
      }
      try {
        await assertCapacityTx(
          tx,
          taze.shop,
          booking.shopId,
          taze.checkInTime,
          taze.checkOutTime,
          yeniToplam,
          bookingId,
        );
      } catch (e) {
        if (e instanceof BookingCapacityExceededError) return { ok: false as const, code: 'CAPACITY_EXCEEDED' as const };
        throw e;
      }

      await tx.booking.update({
        where: { id: bookingId },
        data: {
          bagCountS: totals.bagCountS,
          bagCountM: totals.bagCountM,
          bagCountXl: totals.bagCountXl,
          unitPrice: totals.unitPrice,
          insuranceFee: totals.insuranceFee,
          totalPrice: newTotal,
          /* Uygulandi; bekleyen oneri her iki akista da DUSER. */
          pendingBagRevision: Prisma.JsonNull,
        },
      });
      return { ok: true as const };
    }, "reviseBags");

    if (!slotSonucu.ok) {
      logger.warn(
        { bookingId, yeniToplam, shopId: booking.shopId, code: slotSonucu.code },
        slotSonucu.code === 'CAPACITY_EXCEEDED' ? "bag_revision_capacity_exceeded" : "bag_revision_stale_after_lock",
      );
      return { ok: false, code: slotSonucu.code };
    }

    await bookingEventService
      .record({
        bookingId,
        event: 'BAGS_MODIFIED',
        actorId: actor.id,
        actorRole: actor.role,
        impersonatedBy: actor.impersonatedBy ?? null,
        metadata: {
          from: {
            S: booking.bagCountS,
            M: booking.bagCountM,
            XL: booking.bagCountXl,
            total: previousTotal,
          },
          to: {
            S: totals.bagCountS,
            M: totals.bagCountM,
            XL: totals.bagCountXl,
            total: newTotal,
          },
          delta,
          rulesSource,
          source: opts.source ?? 'web',
          /**
           * Fark HENUZ TAHSIL EDILMEDI. Saglayici `manual` oldugu surece tahsilat
           * dukkanda yapilir; odeme defterine baglanmasi ayri is (P1-21). Bu alan
           * operasyonun takip etmesi gereken seydir.
           */
          settled: false,
        },
      })
      .catch((err) => logger.error({ err, bookingId }, 'bag_revision_apply_event_failed'));

    return { ok: true, newTotal, delta };
  } catch (err) {
    logger.error({ err, bookingId }, 'apply_bag_revision_failed');
    return { ok: false, code: 'UNKNOWN' };
  }
}

/**
 * Revizyonu REDDEDER: oneriyi siler, rezervasyona DOKUNMAZ.
 *
 * Uygulamaktan ayri olmasi bilincli: eskiden tek bir "temizle" vardi ve o,
 * uygulamak ile reddetmek arasinda ayrim yapmadan oneriyi yok ediyordu (P1-8).
 */
export async function clearBagRevision(
  bookingId: string,
  actor: BagRevisionActor,
): Promise<{ ok: true } | { ok: false; code: BagRevisionErrorCode }> {
  try {
    const loaded = await loadForRevision(bookingId, actor);
    if ('error' in loaded) return { ok: false, code: loaded.error };

    await prisma.booking.update({
      where: { id: bookingId },
      data: { pendingBagRevision: Prisma.JsonNull },
    });
    return { ok: true };
  } catch (err) {
    logger.error({ err, bookingId }, 'clear_bag_revision_failed');
    return { ok: false, code: 'UNKNOWN' };
  }
}
