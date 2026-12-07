import { Booking, BookingStatus, Prisma } from '@prisma/client';
import type { BookingSource } from '@/lib/booking-source';
import prisma from '@/lib/db';
import { type SealAssignmentInput } from '@/services/SealService';
import { moneyToNumber } from '@/lib/money';
import { PartnerCheckInResult, PartnerCheckOutResult, CancelBookingResult, ModifyBookingResult, BookingWithShopGuestDetails } from '@/types/partner-booking';
import { paymentService, type PaymentActor } from '@/services/PaymentService';
import {
  createInitialBooking as createInitialBookingImpl,
  findBookingByIdempotencyKey as findBookingByIdempotencyKeyImpl,
} from '@/services/booking/create';
import { checkIn as checkInImpl, type CheckInOptions } from '@/services/booking/check-in';
import { checkOut as checkOutImpl } from '@/services/booking/check-out';
import type { HandoverActor } from '@/services/booking/handover';
import { cancelBooking as cancelBookingImpl, modifyBooking as modifyBookingImpl, type CancelBookingOptions } from '@/services/booking/lifecycle';
import {
  approveBooking as approveBookingImpl,
  rejectBooking as rejectBookingImpl,
  type PartnerReviewActor,
  type PartnerReviewResult,
  forceCancelOpenBookingsForUser as forceCancelOpenBookingsForUserImpl,
  type ForceCancelSummary,
} from '@/services/booking/partner-review';
import {
  proposeBagRevision as proposeBagRevisionImpl,
  applyBagRevision as applyBagRevisionImpl,
  clearBagRevision as clearBagRevisionImpl,
  type BagRevisionActor,
  type BagCounts,
  type BagRevisionResult,
  type ProposeRevisionResult,
} from '@/services/booking/bag-revision';

export type CreateInitialBookingInput = {
  /**
   * Rezervasyonu yapan hesap. ZORUNLU (2026-11-23): yeni rezervasyon yalnizca
   * oturumla acilir; hesapsiz (guestEmail/guestPhone ile) yaratma yolu kaldirildi.
   * Eski hesapsiz kayitlar okunmaya ve yonetilmeye devam eder.
   */
  guestId: string;
  shopId: string;
  totalPrice: number;
  bagCountS: number;
  bagCountM: number;
  bagCountXl: number;
  checkInTime: Date;
  checkOutTime: Date;
  unitPrice?: number;
  insuranceFee?: number;
  referralDiscountAmount?: number;
  referredByCode?: string;
  /**
   * Kupon indirimi -- referans indirimiyle AYNI muamele.
   *
   * 2026-09-01'e kadar kupon yalnizca `totalPrice`i dusuruyordu ve kendisinden
   * hicbir iz kalmiyordu; referans indirimi ise ta bastan kaydediliyordu. Ayni
   * olay bir yolda denetlenebilir, digerinde gorunmezdi.
   */
  couponDiscountAmount?: number;
  couponCode?: string;
  /**
   * Misafirin dili (`tr`, `en`, ...). Bildirimler bunu kullanir.
   *
   * Tasiyicidan gelir: web'de `[locale]` rota parametresi, mobilde istegin
   * dil basligi. Servis onu yalnizca KAYDEDER -- secim tasiyicinin bildigi bir
   * sey, is kuralinin degil.
   */
  locale?: string | null;
  /**
   * Rezervasyonun YARATILDIGI durum. Verilmezse `PENDING`.
   * Misafir akislari `APPROVED` gecer — gerekce `src/services/booking/create.ts`.
   */
  initialStatus?: BookingStatus;
  /**
   * Istemci tekrar-deneme anahtari (mobil `Idempotency-Key` basligi). Verilirse
   * ayni (misafir, anahtar) icin ikinci rezervasyon acilmaz: servis
   * `BookingIdempotentReplayError` firlatir. Bkz. `Booking.idempotencyKey`.
   */
  idempotencyKey?: string;
  /**
   * Araci kodu (web cerezi / mobil `affiliateCode`). Atfi SERVIS dogrular ve
   * yazar: ACTIVE degilse ya da aracinin kendi hesabiysa yok sayilir.
   */
  affiliateCode?: string | null;
  /**
   * Kupon hakki rezervasyonla AYNI transaction'da alinir (`claimCouponWithinTx`);
   * alinamazsa `CouponUnavailableError` firlar ve hicbir sey yazilmaz.
   */
  claimCouponId?: string;
  /** `CheckoutDiscountService` araci indirimini sectiyse dusulen tutar. */
  affiliateDiscountAmount?: number;
  /** Uygulama kanali indirimi (TRY); yalnizca mobil checkout doldurur. */
  appDiscountAmount?: number;
  /** Uygulanan oran; `pricingSnapshot.appBookingDiscountPct`a yalnizca uygulama rezervasyonunda yazilir. */
  appDiscountPct?: number;
  /** Kanal (istatistik): tasiyici rotasindan; afis atfi `booking-source.ts` ile dogrulanmis olmali. */
  source?: BookingSource;
  /** `source = poster` iken afisin dukkani. */
  sourceShopId?: string | null;
  /** TikTok pazarlama atfi; yalnizca onay + `tiktok_tracking` bayragi acikken dolu gelir. */
  marketing?: { consentAt: Date; tiktokClickId: string | null; tiktokBrowserId: string | null } | null;
};

export type ModifyBookingInput = {
  checkInTime: Date;
  checkOutTime: Date;
  bagCountS: number;
  bagCountM: number;
  bagCountXl: number;
};

export type BookingWithGuestShop = Prisma.BookingGetPayload<{
  include: { guest: true; shop: true };
}>;

 export type GuestBookingListItem = Prisma.BookingGetPayload<{
  select: {
    id: true; guestId: true; shopId: true; checkInTime: true; checkOutTime: true;
    totalPrice: true; bagCountS: true; bagCountM: true; bagCountXl: true;
    status: true; qrCodeToken: true; createdAt: true;
    shop: { select: { name: true; address: true; pricePerDay: true; timezone: true; openingTime: true; closingTime: true; open247: true } };
    dispute: { select: { id: true } };
  };
}>;

export type PartnerBookingListItem = Prisma.BookingGetPayload<{
  select: {
    id: true; checkInTime: true; checkOutTime: true;
    totalPrice: true; bagCountS: true; bagCountM: true; bagCountXl: true;
    status: true; createdAt: true; guestName: true;
    guest: { select: { name: true } };
  };
}>;
export type TxClient = Omit<
  Prisma.TransactionClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends' | '$use'
>;

export { BookingCapacityExceededError } from '@/services/booking/errors';
export type { PartnerReviewActor, PartnerReviewResult, PartnerReviewErrorCode, ForceCancelSummary } from '@/services/booking/partner-review';
export type { BagRevisionActor, BagCounts, BagRevisionResult, ProposeRevisionResult, BagRevisionErrorCode } from '@/services/booking/bag-revision';

export type CheckInSealPayload = {
  sealAssignments: SealAssignmentInput[];
  faultySealNumbers: number[];
  /**
   * Mühürlenmiş valizin kanıt fotoğrafının adresi.
   *
   * SUNUCUNUN ÜRETTİĞİ DEĞER — istemciden GELMEZ ve `checkInSealsSchema`da
   * yoktur. İstemci baytları gönderir, sunucu doğrular ve depolamaya yazar;
   * adres oradan döner. Aksi hâlde esnaf bu alana istediği adresi yazabilir ve
   * uyuşmazlıkta "kanıt" diye gösterilen şey onun seçtiği bir görsel olurdu.
   */
  sealPhotoUrl?: string | null;
};

export interface IBookingService {
  checkIn(
    bookingId: string,
    seals: CheckInSealPayload | undefined,
    actor: HandoverActor,
    opts?: CheckInOptions,
  ): Promise<PartnerCheckInResult>;
  checkOut(bookingId: string, opts: { brokenSealNumbers?: number[]; actor: HandoverActor }): Promise<PartnerCheckOutResult>;
  getBookingByToken(token: string): Promise<BookingWithGuestShop | null>;
  createInitialBooking(data: CreateInitialBookingInput): Promise<Booking>;
  getUserBookings(userId: string, opts?: { page?: number; limit?: number }): Promise<{ items: GuestBookingListItem[]; total: number }>;
  getPartnerBookings(shopId: string, opts?: { page?: number; limit?: number }): Promise<{ items: PartnerBookingListItem[]; total: number }>;
  getBookingDetails(id: string): Promise<BookingWithShopGuestDetails | null>;
  cancelBooking(bookingId: string, opts?: Pick<CancelBookingOptions, 'actor' | 'reason' | 'notifyPartner'>): Promise<CancelBookingResult>;
  approveBooking(bookingId: string, actor: PartnerReviewActor, opts?: { locale?: string }): Promise<PartnerReviewResult>;
  rejectBooking(bookingId: string, actor: PartnerReviewActor, opts?: { locale?: string }): Promise<PartnerReviewResult>;
  markAsPaid(bookingId: string): Promise<void>;
  modifyBooking(
    bookingId: string,
    guestId: string,
    input: ModifyBookingInput,
    opts?: { dryRun?: boolean },
  ): Promise<ModifyBookingResult>;
}

/**
 * BookingService - BagajPark Operasyonel ve Finansal Yönetim Servisi
 */

/**
 * Rezervasyon servisi — CEPHE.
 *
 * 2026-08-22'ye kadar 1186 satırlık tek sınıftı. Yaşam döngüsü adımları artık
 * `src/services/booking/` altında ayrı modüller (create, check-in, check-out,
 * lifecycle); burada yalnızca sorgular ve dışa açık imza kaldı. Çağıranlar ve
 * testler `bookingService.checkIn(...)` demeye devam eder.
 */
export class BookingService implements IBookingService {
  async createInitialBooking(data: CreateInitialBookingInput): Promise<Booking> {
    return createInitialBookingImpl(data);
  }

  /** Ayni (misafir, Idempotency-Key) icin onceden olusmus rezervasyon; yoksa `null`. */
  async findBookingByIdempotencyKey(guestId: string, idempotencyKey: string): Promise<Booking | null> {
    return findBookingByIdempotencyKeyImpl(guestId, idempotencyKey);
  }

  async checkIn(bookingId: string,
    seals: CheckInSealPayload | undefined,
    actor: HandoverActor,
    opts?: CheckInOptions,): Promise<PartnerCheckInResult> {
    return checkInImpl(bookingId, seals, actor, opts);
  }

  async checkOut(bookingId: string, opts: { brokenSealNumbers?: number[]; actor: HandoverActor }): Promise<PartnerCheckOutResult> {
    return checkOutImpl(bookingId, opts);
  }

  async getBookingByToken(token: string): Promise<BookingWithGuestShop | null> {
    const { verifyQrToken } = await import('@/lib/qr-token');
    const payload = await verifyQrToken(token);
    if (payload) {
      const booking = await prisma.booking.findUnique({
        where: { id: payload.bookingId },
        include: { guest: true, shop: true },
      });
      if (booking && booking.qrCodeToken === token) return booking;
    }
    return prisma.booking.findUnique({
      where: { qrCodeToken: token },
      include: { guest: true, shop: true },
    });
  }

  /**
   * Rezervasyonu ödenmiş yapar — ARTIK DEFTER ÜZERİNDEN.
   *
   * Eski hâli rezervasyonu doğrudan `PAID` yazıyordu ve hiçbir `PaymentLog`
   * satırı üretmiyordu; prod'da bu yüzden 7 tane "ödenmiş ama ödeme kaydı olmayan"
   * rezervasyon oluştu (P1-9). Artık niyet yoksa açılıyor, sonra tahsilat
   * işaretleniyor; ikisi de deftere ve denetim izine yazılıyor.
   */

  async markAsPaid(bookingId: string, actor?: PaymentActor): Promise<void> {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      select: { totalPrice: true },
    });
    if (!booking) {
      throw new Error(`markAsPaid: booking ${bookingId} not found`);
    }

    const intent = await paymentService.openIntent({
      bookingId,
      amount: moneyToNumber(booking.totalPrice),
      actor,
    });
    if (!intent.ok) {
      throw new Error(`markAsPaid: ${intent.code} — ${intent.message}`);
    }

    const captured = await paymentService.markCaptured({ bookingId, actor });
    if (!captured.ok) {
      throw new Error(`markAsPaid: ${captured.code} — ${captured.message}`);
    }
  }

  async getBookingDetails(id: string): Promise<BookingWithShopGuestDetails | null> {
    return await prisma.booking.findUnique({
      where: { id },
      include: {
        shop: { include: { owner: true } },
        guest: true,
        seals: { orderBy: { bagIndex: "asc" } },
        // Mobil detay "zaten degerlendirdi / bildirdi" bilgisini buradan alir.
        review: { select: { id: true } },
        dispute: { select: { id: true, status: true } },
      },
    });
  }

  async getUserBookings(userId: string, opts?: { page?: number; limit?: number }): Promise<{ items: GuestBookingListItem[]; total: number }> {
    const page = opts?.page ?? 1;
    const limit = opts?.limit ?? 50;
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      prisma.booking.findMany({
        where: { guestId: userId },
        select: {
          id: true, guestId: true, shopId: true, checkInTime: true, checkOutTime: true,
          totalPrice: true, bagCountS: true, bagCountM: true, bagCountXl: true,
          status: true, qrCodeToken: true, createdAt: true,
          // `timezone`: rezervasyon değiştirme modalı saatleri dükkanın
          // diliminde yorumlamalı; checkout ile aynı sözleşme.
          shop: { select: { name: true, address: true, pricePerDay: true, timezone: true, openingTime: true, closingTime: true, open247: true } },
          dispute: { select: { id: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.booking.count({ where: { guestId: userId } }),
    ]);
    return { items, total };
  }

  async getPartnerBookings(shopId: string, opts?: { page?: number; limit?: number }): Promise<{ items: PartnerBookingListItem[]; total: number }> {
    const page = opts?.page ?? 1;
    const limit = opts?.limit ?? 100;
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      prisma.booking.findMany({
        where: { shopId },
        select: {
          id: true, checkInTime: true, checkOutTime: true,
          totalPrice: true, bagCountS: true, bagCountM: true, bagCountXl: true,
          status: true, createdAt: true, guestName: true,
          guest: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.booking.count({ where: { shopId } }),
    ]);
    return { items, total };
  }

  /**
   * Tek kullanımlı indirim kuponu = “platform kredisi” (check-in’e &lt;1 saat kala nakit iade yok).
   */

  async cancelBooking(
    bookingId: string,
    opts?: Pick<CancelBookingOptions, 'actor' | 'reason' | 'notifyPartner'>,
  ): Promise<CancelBookingResult> {
    return cancelBookingImpl(bookingId, {
      actor: opts?.actor,
      reason: opts?.reason ?? 'guest_cancel',
      notifyPartner: opts?.notifyPartner,
    });
  }

  /**
   * Esnaf/admin talebi onaylar. Web action'i ve mobil uc AYNI govdeyi cagirir —
   * ayrintili gerekce `src/services/booking/partner-review.ts` basinda.
   */
  async approveBooking(
    bookingId: string,
    actor: PartnerReviewActor,
    opts?: { locale?: string },
  ): Promise<PartnerReviewResult> {
    return approveBookingImpl(bookingId, actor, opts);
  }

  /** Esnaf/admin talebi reddeder; iptalin tamami `cancelBooking`'e devredilir. */
  async rejectBooking(
    bookingId: string,
    actor: PartnerReviewActor,
    opts?: { locale?: string },
  ): Promise<PartnerReviewResult> {
    return rejectBookingImpl(bookingId, actor, opts);
  }

  /**
   * Valiz revizyonu — govde `src/services/booking/bag-revision.ts`'te.
   * Web iki adimli (oner -> uygula), mobil tek adimli; ikisi de AYNI govdeyi kullanir.
   */
  async proposeBagRevision(
    bookingId: string,
    counts: BagCounts,
    actor: BagRevisionActor,
  ): Promise<ProposeRevisionResult> {
    return proposeBagRevisionImpl(bookingId, counts, actor);
  }

  async applyBagRevision(
    bookingId: string,
    actor: BagRevisionActor,
    opts?: { counts?: BagCounts; source?: 'web' | 'mobile' },
  ): Promise<BagRevisionResult> {
    return applyBagRevisionImpl(bookingId, actor, opts);
  }

  async clearBagRevision(bookingId: string, actor: BagRevisionActor) {
    return clearBagRevisionImpl(bookingId, actor);
  }

  /**
   * Kullanici silinirken acik rezervasyonlarini iptal eder — iade ve kapasite
   * muhasebesiyle birlikte. Gerekce `src/services/booking/partner-review.ts`.
   */
  async forceCancelOpenBookingsForUser(
    userId: string,
    openStatuses: BookingStatus[],
  ): Promise<ForceCancelSummary> {
    return forceCancelOpenBookingsForUserImpl(userId, openStatuses);
  }

  async modifyBooking(bookingId: string,
    guestId: string,
    input: ModifyBookingInput,
    opts?: { dryRun?: boolean }): Promise<ModifyBookingResult> {
    return modifyBookingImpl(bookingId, guestId, input, opts);
  }
}
export const bookingService = new BookingService();
