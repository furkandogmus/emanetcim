/**
 * Rezervasyon olusturma: tarih penceresi ve kapasite kilidi.
 *
 * `BookingService`'ten ayrildi (2026-08-22): 1186 satirlik sinif bes ayri
 * yasam dongusu adimini tasiyordu. Sinif cephe olarak kaldi; davranis ayni.
 */
import {
  BookingLoginRequiredError,
  BookingInputInvalidError,
  BookingShopClosedError,
} from '@/services/booking/errors';
import { findClosedStayDay, isClosedAtStayTimes } from '@/services/ShopScheduleService';
import { withShopCapacityLock } from '@/services/booking/capacity-lock';
import { Booking, BookingStatus, Prisma } from '@prisma/client';
import prisma from '@/lib/db';

import { createQrToken } from '@/lib/qr-token';
import logger from '@/lib/logger';
import { totalBagCount } from '@/lib/bag-pricing';
import { getPricingRules } from '@/lib/platform-settings';
import { toPricingSnapshot } from '@/lib/pricing-snapshot';
import type { PricingRules } from '@/lib/pricing-rules';
import { moneyToNumber } from '@/lib/money';
import { validateBookingStayWindow } from '@/lib/booking-server-price';
import { bookingTouchesPlatformHoliday } from '@/lib/booking-holidays';
import { bookingEventService } from '@/services/BookingEventService';
import {
  BookingCapacityExceededError,
  BookingIdempotentReplayError,
  BookingWindowInvalidError,
  BookingHolidayError,
  BookingShopPrelaunchError,
} from '@/services/booking/errors';
import type { CreateInitialBookingInput, TxClient } from '@/services/BookingService';
import type { BookingSource } from '@/lib/booking-source';
import { affiliateService } from '@/services/AffiliateService';
import { claimCouponWithinTx } from '@/services/CouponService';

/**
 * Araci atfi: kod burada yeniden dogrulanir (tasiyicinin verdigi kod ACTIVE
 * olmayabilir ya da aracinin kendi hesabi olabilir). Oranlar o anki
 * degerleriyle KOPYALANIR; sonraki oran degisikligi bu rezervasyonu etkilemez.
 * Atif yalnizca olusturmada yazilir, idempotent tekrar ayni kaydi doner.
 */
async function affiliateFields(data: CreateInitialBookingInput) {
  // Indirim fiyata coktan dusuldu: atif dusse bile tutar deftere yazilir.
  const affiliateDiscountAmount =
    typeof data.affiliateDiscountAmount === 'number' && Number.isFinite(data.affiliateDiscountAmount)
      ? Math.max(0, data.affiliateDiscountAmount)
      : 0;
  const none = { affiliateId: null, affiliateCommissionRate: null, affiliateGuestDiscountRate: null, affiliateDiscountAmount };
  if (!data.affiliateCode) return none;
  const r = await affiliateService.resolve(data.affiliateCode, { userId: data.guestId });
  if (!r.ok) return none;
  return {
    affiliateId: r.attribution.affiliateId,
    affiliateCommissionRate: r.attribution.commissionRate,
    affiliateGuestDiscountRate: r.attribution.guestDiscountRate,
    affiliateDiscountAmount,
  };
}

/** Web rezervasyonunun kopyasi oran tasimaz (0): kayitta "o gun uygulanan oran" okunur, canli ayar degil. */
function snapshotRules(rules: PricingRules, data: CreateInitialBookingInput): PricingRules {
  const applied = nonNegativeAmount(data.appDiscountAmount) > 0 ? nonNegativeAmount(data.appDiscountPct) : 0;
  return { ...rules, appBookingDiscountPct: applied };
}

function nonNegativeAmount(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0;
}

/**
 * Kapidan gelen misafir (2026-11-25): rezervasyonu dukkan operatoru acar, misafirin hesabi
 * yoktur. Oturum kapisini YALNIZ bu yol atlar; yetki ve hiz siniri `WalkInBookingService`te.
 */
export type WalkInFields = {
  operator: { id: string; role: 'GUEST' | 'PARTNER' | 'ADMIN' };
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  /** BookingEvent'e yazilan ek iz (operator iliskisi, KVKK onayi). */
  eventMetadata: Record<string, unknown>;
};

/** Kanal ve afis dukkani: tasiyicinin verdigi deger; afis disinda dukkan yazilmaz. */
function sourceFields(
  data: CreateInitialBookingInput,
  walkIn?: WalkInFields,
): { source: BookingSource | null; sourceShopId: string | null } {
  if (walkIn) return { source: 'walk_in', sourceShopId: null };
  const source = data.source ?? null;
  return { source, sourceShopId: source === 'poster' ? data.sourceShopId ?? null : null };
}

/**
 * Rezervasyonun YARATILDIGI durum.
 *
 * NEDEN PARAMETRE (2026-08-25): her iki cagiran da — web `createBookingAction` ve
 * mobil `checkout/intent` — once `PENDING` yaratip HEMEN ardindan ham
 * `prisma.booking.update({ status: APPROVED })` yaziyordu. Iki sorunu vardi:
 *
 *   1. Iki adim arasinda surec olurse rezervasyon KALICI OLARAK `PENDING`
 *      kaliyordu; hicbir yol onu kurtarmiyordu.
 *   2. Ayni kural iki tasiyicida yaziliydi ve zaten ayrisimisti: web denetim
 *      izine `APPROVED` olayini yaziyordu, mobil YAZMIYORDU. Mobilden yapilan
 *      rezervasyonlarin onay izi hicbir yerde yoktu.
 *
 * Varsayilan `PENDING`: bu fonksiyonun eski sozlesmesi. Misafir akislari
 * `APPROVED` gecer (esnaf onayi beklenmez).
 */
const DEFAULT_INITIAL_STATUS: BookingStatus = 'PENDING';

/**
 * Servis seviyesinde girdi kapisi -- tasiyicilardan BAGIMSIZ.
 *
 * Gerekce `BookingInputInvalidError`de: negatif valiz slot dolulugunu
 * DUSURUP kapasiteyi sisiriyor, negatif tutar hakedise negatif taban veriyordu.
 */
function assertBookingInput(data: CreateInitialBookingInput): void {
  const sayilar = [data.bagCountS, data.bagCountM, data.bagCountXl];
  if (sayilar.some((n) => !Number.isFinite(n) || !Number.isInteger(n) || n < 0)) {
    throw new BookingInputInvalidError('Valiz sayısı geçersiz.');
  }
  if (sayilar.reduce((a, b) => a + b, 0) < 1) {
    // Sifir valiz yer kaplamaz ama kayit uretir; rezervasyonun konusu yok.
    throw new BookingInputInvalidError('En az bir valiz gerekli.');
  }
  if (!Number.isFinite(data.totalPrice) || data.totalPrice < 0) {
    throw new BookingInputInvalidError('Tutar geçersiz.');
  }
}

/**
 * Ust sinir: her boy en fazla `maxBagsPerSlot`. Fiyat `clampBagCount` ile bu
 * sinira kirpilarak hesaplaniyor; ham sayi yazilirsa misafir 80 valiz birakip
 * 50'sini oder (2026-11-24). Kural kumesi gerektigi icin ayri ve sonra calisir.
 */
function assertBagCountsWithinLimit(data: CreateInitialBookingInput, maxBagsPerSlot: number): void {
  if ([data.bagCountS, data.bagCountM, data.bagCountXl].some((n) => n > maxBagsPerSlot)) {
    throw new BookingInputInvalidError('Valiz sayısı platform sınırını aşıyor.');
  }
}

/**
 * Oturum kapisi: yeni rezervasyon yalnizca hesapla acilir (2026-11-23).
 *
 * Tip `guestId: string` diyor ama cagiran `as` ile ya da bos dizeyle gecebilir;
 * kapi bu yuzden calisma zamaninda da var. Gerekce `BookingLoginRequiredError`de.
 */
function assertSignedInGuest(data: CreateInitialBookingInput): void {
  if (typeof data.guestId !== 'string' || data.guestId.trim() === '') {
    throw new BookingLoginRequiredError();
  }
}

/**
 * Ayni (misafir, Idempotency-Key) icin kayitli rezervasyon. Okuma: tasiyici
 * yanitini yeniden kurmak icin cagirir (kupon hakki almadan ONCE).
 */
export async function findBookingByIdempotencyKey(
  guestId: string,
  idempotencyKey: string,
): Promise<Booking | null> {
  return prisma.booking.findUnique({
    where: { guestId_idempotencyKey: { guestId, idempotencyKey } },
  });
}

export async function createInitialBooking(data: CreateInitialBookingInput): Promise<Booking> {
  try {
    return await createInitialBookingOnce(data);
  } catch (e) {
    /*
      Iki es zamanli ayni-anahtar istegi: ikisi de onceden-sorguyu gecti, biri
      yazdi, digeri benzersiz indekse takildi. Kaybeden, kazananin kaydini alir.
    */
    if (
      data.idempotencyKey &&
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === 'P2002' &&
      /*
        Prisma 7 surucu adaptoru kisit adini `meta.target`ta DEGIL
        `meta.driverAdapterError.cause.constraint.index`te verir
        (`Booking_guestId_idempotencyKey_key`); yalniz `target`a bakan eski kosul
        hic eslesmiyor, kaybeden istek ham 500 aliyordu (gercek Postgres'te
        olculdu, 2026-12-06). Tum `meta` taranir: iki bicim de yakalanir.
      */
      JSON.stringify(e.meta ?? {}).includes('idempotencyKey')
    ) {
      const existing = await findBookingByIdempotencyKey(data.guestId, data.idempotencyKey);
      if (existing) throw new BookingIdempotentReplayError(existing);
    }
    throw e;
  }
}

/**
 * Kapidan gelen misafir icin rezervasyon: hesapsiz (`guestId = null`), indirimsiz, tarih
 * penceresi / tatil / saat / kapasite kurallari normal yolla ayni. Durum `APPROVED`;
 * teslim alma ayrica `checkIn` ile yapilir (tahsilat ve muhur orada).
 */
export async function createWalkInBooking(
  data: Pick<
    CreateInitialBookingInput,
    | 'shopId' | 'totalPrice' | 'bagCountS' | 'bagCountM' | 'bagCountXl' | 'checkInTime' | 'checkOutTime'
    | 'unitPrice' | 'insuranceFee' | 'locale' | 'idempotencyKey'
  >,
  walkIn: WalkInFields,
): Promise<Booking> {
  // `guestId` yalnizca tip icin dolu; walk-in yolunda hicbir yere yazilmaz.
  return createInitialBookingOnce({ ...data, guestId: '', initialStatus: 'APPROVED' }, walkIn);
}

async function createInitialBookingOnce(data: CreateInitialBookingInput, walkIn?: WalkInFields): Promise<Booking> {
  // Oturum kapisi EN ONCE: hesapsiz istek kapasite/slot sorgusu da yaptirmaz.
  if (!walkIn) assertSignedInGuest(data);
  assertBookingInput(data);
  if (data.idempotencyKey && !walkIn) {
    const existing = await findBookingByIdempotencyKey(data.guestId, data.idempotencyKey);
    if (existing) throw new BookingIdempotentReplayError(existing);
  }
  const rules = await getPricingRules();
  assertBagCountsWithinLimit(data, rules.maxBagsPerSlot);
  const initialStatus = data.initialStatus ?? DEFAULT_INITIAL_STATUS;

  /*
    Tarih dogrulamalari BURADA, tek yerde.

    2026-08-25'e kadar pencere kontrolu buradaydi ama TATIL kontrolu yalnizca web
    action'indaydi; mobil checkout ucu onu hic yapmiyordu, yani ayni tarih web'de
    reddedilirken mobilde kabul ediliyordu. Ayrica buradaki firlatma tipsiz bir
    Turkce cumleydi ve mobil uc onu yakalamadigi icin gecersiz tarih HTTP 500
    donuyordu.
  */
  if (!validateBookingStayWindow(data.checkInTime, data.checkOutTime, rules)) {
    throw new BookingWindowInvalidError();
  }
  if (
    bookingTouchesPlatformHoliday(
      data.checkInTime,
      data.checkOutTime,
      rules.platformHolidayDates,
    )
  ) {
    throw new BookingHolidayError();
  }

  /*
    Talep testi noktasina rezervasyon YAZILMAZ.

    Kapi transaction'dan ONCE: talep testi noktasina kapasite kilidi bile
    alinmaz. Arayuz bu noktalarda zaten rezervasyon dugmesi
    gostermiyor; burasi son savunma: mobil uc, dogrudan API cagrisi ya da eski
    bir istemci ayni yolu denerse de olmayan bir adrese onay uretilmez.
  */
  const shopGate = await prisma.shop.findUnique({
    where: { id: data.shopId },
    select: { isPrelaunch: true },
  });
  if (shopGate?.isPrelaunch) {
    throw new BookingShopPrelaunchError();
  }

  if (await findClosedStayDay(data.shopId, data.checkInTime, data.checkOutTime)) {
    throw new BookingShopClosedError();
  }
  if (await isClosedAtStayTimes(data.shopId, data.checkInTime, data.checkOutTime)) {
    throw new BookingShopClosedError('Dükkan seçilen saatte kapalı.');
  }

  const newBags = totalBagCount(data.bagCountS, data.bagCountM, data.bagCountXl);

  /*
    Kapasite kilidi ve izolasyon `withShopCapacityLock`ta (gerekce orada).
    Kupon hakki ayni islemde alinir; `Serializable` ayni kupon satirini
    guncelleyen her es zamanli istegi 40001 ile dusuruyordu (10 istekte bes
    deneme yetmedi). READ COMMITTED'da `UPDATE ... WHERE usedCount < maxUses`
    satir kilidini bekleyip kosulu taze satirda yeniden degerlendirir.
  */
  const affiliate = walkIn
    ? { affiliateId: null, affiliateCommissionRate: null, affiliateGuestDiscountRate: null, affiliateDiscountAmount: 0 }
    : await affiliateFields(data);
  const guestId = walkIn ? null : data.guestId;
  const source = sourceFields(data, walkIn);
  const actor = walkIn
    ? { actorId: walkIn.operator.id, actorRole: walkIn.operator.role }
    : { actorId: data.guestId, actorRole: 'GUEST' as const };
  const booking = await withShopCapacityLock(
    data.shopId,
    async (tx) => {
      const shop = await tx.shop.findUnique({ where: { id: data.shopId } });
      if (!shop) {
        throw new Error('Dükkan bulunamadı.');
      }

      const unitPrice =
        typeof data.unitPrice === 'number' && Number.isFinite(data.unitPrice)
          ? data.unitPrice
          : moneyToNumber(shop.pricePerDay) || rules.defaultPricePerDay;
      const insuranceFee =
        typeof data.insuranceFee === 'number' && Number.isFinite(data.insuranceFee)
          ? Math.max(0, data.insuranceFee)
          : 0;

      await assertCapacityTx(
        tx,
        shop,
        data.shopId,
        data.checkInTime,
        data.checkOutTime,
        newBags,
        undefined
      );

      // Kapasite onaylandiktan SONRA: dolu dukkan icin kupon hakki hic alinmaz.
      if (data.claimCouponId && !walkIn) await claimCouponWithinTx(tx, data.claimCouponId);

      const referralDiscountAmount =
        typeof data.referralDiscountAmount === 'number' && Number.isFinite(data.referralDiscountAmount)
          ? Math.max(0, data.referralDiscountAmount)
          : 0;

      const booking = await tx.booking.create({
        data: {
          guestId,
          ...(walkIn
            ? { guestName: walkIn.guestName, guestEmail: walkIn.guestEmail, guestPhone: walkIn.guestPhone }
            : {}),
          ...source,
          ...(walkIn || !data.marketing
            ? {}
            : {
                marketingConsentAt: data.marketing.consentAt,
                tiktokClickId: data.marketing.tiktokClickId,
                tiktokBrowserId: data.marketing.tiktokBrowserId,
              }),
          // Misafirin dili: bildirimler bunu okur. Bkz. `Booking.locale`.
          locale: data.locale ?? null,
          shopId: data.shopId,
          totalPrice: data.totalPrice,
          insuranceFee,
          referralDiscountAmount,
          referredByCode: data.referredByCode ?? null,
          /*
            Kupon indirimi de referans indirimi gibi DEFTERE yaziliyor. Ikisi
            ayni olay: fiyat dusuruldu ve sebebi kayitli olmali.
          */
          couponDiscountAmount:
            typeof data.couponDiscountAmount === 'number' && Number.isFinite(data.couponDiscountAmount)
              ? Math.max(0, data.couponDiscountAmount)
              : 0,
          couponCode: data.couponCode ?? null,
          appDiscountAmount: nonNegativeAmount(data.appDiscountAmount),
          ...affiliate,
          bagCountS: data.bagCountS,
          bagCountM: data.bagCountM,
          bagCountXl: data.bagCountXl,
          checkInTime: data.checkInTime,
          checkOutTime: data.checkOutTime,
          unitPrice,
          pricingSnapshot: toPricingSnapshot(snapshotRules(rules, data)),
          qrCodeToken: `temp_${crypto.randomUUID()}`,
          idempotencyKey: data.idempotencyKey ?? null,
          status: initialStatus,
        },
      });

      /*
        Token omru = check-out + 24 saat. `checkOutTime` verilmeyince omur
        olusturmadan 48 saat oluyordu: haftalar once alinan rezervasyonun
        bileti teslim gunu "taninmayan kod" cikiyordu.
      */
      // Hesapsiz rezervasyonda QR'in misafir alani rezervasyon kimligi (eski hesapsiz yolla ayni).
      const qrCodeToken = await createQrToken({
        bookingId: booking.id,
        guestId: guestId ?? booking.id,
        shopId: data.shopId,
        checkOutTime: data.checkOutTime.toISOString(),
      });

      return tx.booking.update({
        where: { id: booking.id },
        data: { qrCodeToken },
      });
    },
    "createInitialBooking",
  );

  /*
    Atesle-unut: olay kaydi rezervasyon akisini bloke etmemeli. `void` niyeti
    acik eder, `.catch` zorunludur — yakalanmamis bir red Node'da SURECI dusurur,
    yani tek bir bookingEvent yazma hatasi tum sunucuyu indirirdi
    (`unhandled-rejection` mandali, tavan 0).
  */
  void bookingEventService.record({
    bookingId: booking.id,
    event: "CREATED",
    ...actor,
    metadata: {
      shopId: data.shopId,
      totalPrice: data.totalPrice,
      ...(nonNegativeAmount(data.appDiscountAmount) > 0 ? { appDiscountAmount: nonNegativeAmount(data.appDiscountAmount) } : {}),
      bagCountS: data.bagCountS,
      bagCountM: data.bagCountM,
      bagCountXl: data.bagCountXl,
      ...(source.source ? { source: source.source } : {}),
      ...(source.sourceShopId ? { sourceShopId: source.sourceShopId } : {}),
      ...(walkIn ? walkIn.eventMetadata : {}),
    },
  }).catch((err) => logger.error({ err, bookingId: booking.id }, "booking_event_created_failed"));

  if (initialStatus === 'APPROVED') {
    /*
      Esnaf onayi beklenmeyen akis. Olay burada yazilir ki mobil ve web ayni izi
      biraksin — 2026-08-25 oncesinde yalnizca web yaziyordu.
    */
    void bookingEventService.record({
      bookingId: booking.id,
      event: 'APPROVED',
      ...actor,
      metadata: { autoApproved: true },
    }).catch((err) => logger.error({ err, bookingId: booking.id }, 'booking_event_approved_failed'));
  }

  return booking;
}

/**
 * Dukkan kapasitesi kapisi -- TEK kapasite muhasebesi `Booking` satirlari.
 *
 * 2026-12-06'ya kadar ikinci bir model vardi: `slotIds` gelirse
 * `ReservationSlot` defterine yazan slot yolu. Hicbir istemci `slotIds`
 * gondermiyordu (prod'da tablo bostu), ama el yapimi bir server action cagrisi
 * o yola girebiliyordu ve fiyat ISTENEN pencereden, kayit slot sinirlarina
 * yuvarlanmis pencereden yaziliyordu. Yol kaldirildi; tablo semada duruyor,
 * ayri bir migrasyonla dusurulebilir.
 */
/** Esnaf onayi/odeme bekleyen durumlar: yalnizca TAZE iseler kapasiteden duserler. */
export const UNCONFIRMED_CAPACITY_STATUSES = ['WAITING_APPROVAL', 'APPROVED', 'PENDING'] as const;
/** Bekleyen rezervasyonun sayimda kaldigi sure: giris saatinden en fazla 24 saat once. */
export const UNCONFIRMED_COUNT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Rezervasyon `assertCapacityTx` sayiminin DISINDA mi? Bayat bekleyen
 * (`APPROVED`/`PENDING`/`WAITING_APPROVAL`, giris saati 24 saatten eski)
 * rezervasyon sayilmaz; `PAID` ya da `CHECKED_IN`e gecince yeniden sayilir.
 * Kural sayimdaki kosulun AYNISI: ikisi ayri yazilirsa ayrisir.
 */
export function isOutsideCapacityCount(
  b: { status: BookingStatus | string; checkInTime: Date },
  now: Date = new Date(),
): boolean {
  if (!(UNCONFIRMED_CAPACITY_STATUSES as readonly string[]).includes(b.status)) return false;
  return b.checkInTime.getTime() <= now.getTime() - UNCONFIRMED_COUNT_WINDOW_MS;
}

export async function assertCapacityTx(
  tx: TxClient,
  shop: { capacity: number },
  shopId: string,
  checkInTime: Date,
  checkOutTime: Date,
  newBags: number,
  excludeBookingId?: string
): Promise<void> {
  const overlapping = await tx.booking.findMany({
    where: {
      shopId,
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      status: {
        in: [...UNCONFIRMED_CAPACITY_STATUSES, 'PAID', 'CHECKED_IN'],
      },
      OR: [
        // PAID ve CHECKED_IN her zaman sayılır
        { status: { in: ['PAID', 'CHECKED_IN'] } },
        /*
          WAITING, APPROVED, PENDING ise sadece "taze" ise (giris saati son 24
          saat icinde ya da ileride). Bayat olani `PAID`/`CHECKED_IN`e geri
          sokan gecis kapasiteyi kendisi sorar: `isOutsideCapacityCount`,
          `capacity-reentry.ts`.
        */
        {
          AND: [
            { status: { in: [...UNCONFIRMED_CAPACITY_STATUSES] } },
            { checkInTime: { gt: new Date(Date.now() - UNCONFIRMED_COUNT_WINDOW_MS) } }
          ]
        }
      ],
      AND: [
        {
          /*
            ORTUSME -- ama RAFTA DURAN VALIZ ISTISNASI ile.

            NEDEN (2026-09-01'de olculdu): kosul `checkOutTime > yeniCheckIn`
            istiyordu. Cikis saati GECMIS ama hala `CHECKED_IN` olan bir
            rezervasyon -- yani valiz fiziksel olarak rafta duruyor ama teslim
            alinmamis -- bu kosulu SAGLAMIYOR ve kapasiteden DUSULMUYORDU.

            Gelistirme veritabaninda olculdu: Galata dukkani, kapasite 50,
            sayilan 23 valiz, GORUNMEYEN 3 valiz. Yani rafta 26 valiz varken
            sistem 23 saniyor ve 27 valiz daha kabul etmeye hazir -- oysa yalnizca
            24 yer var.

            Uretimde daha agir: `OverdueBookingService` basligindaki olcume gore
            19 rezervasyonun 18'i cikis saatini gecmis halde ACIKTI ve uc musterinin
            bavulu aylardir "dukkanda" gorunuyordu. O tabloda gorunmeyen valizler
            kapasitenin COGUNLUGU olur ve esnaf tezgahta, gercek musteri
            karsisinda yer bulamaz.

            KURAL: teslim alinmis bir valiz, GERCEKTEN teslim edilene kadar yer
            kaplar. Cikis saati bir PLANDIR, bir olgu degil.

            TAKASI ACIK: aylarca alinmayan bir valiz kapasiteyi kalici olarak
            dusurur. Bu DOGRUDUR -- raf gercekten dolu. Yanlis olan, bos
            gostermekti; esnaf icin tezgahta yer bulamamak, kacirilan bir
            rezervasyondan kotudur. Esnaf zaten gecikme uyarisi aliyor
            (`booking-reminders`) ve valizi teslim edince yer aciliyor.
          */
          OR: [
            { checkOutTime: { gt: checkInTime } },
            { AND: [{ status: 'CHECKED_IN' }, { checkOutTime: { lte: new Date() } }] },
          ],
        },
        {
          /*
            Pencere baslangici kosulu: rafta duran valizin `checkInTime`i zaten
            gecmiste oldugu icin bu kosulu her zaman saglar; normal
            rezervasyonlar icinse ortusmenin diger yarisidir.
          */
          checkInTime: { lt: checkOutTime },
        },
      ],
    },
    select: { bagCountS: true, bagCountM: true, bagCountXl: true },
  });

  const used = overlapping.reduce(
    (sum, b) => sum + totalBagCount(b.bagCountS, b.bagCountM, b.bagCountXl),
    0
  );

  if (used + newBags > shop.capacity) {
    const remaining = Math.max(0, shop.capacity - used);
    throw new BookingCapacityExceededError(
      `Bu tarih aralığında dükkan kapasitesi yetersiz (kalan: ${remaining} valiz, talep: ${newBags}).`
    );
  }
}

/**
 * Valizin mühürle teslim alınması (Check-in).
 * En az bir valiz varsa mühür atamaları zorunludur (platform stokundan ASSIGNED mühürler).
 */
