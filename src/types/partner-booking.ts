import { Prisma } from "@prisma/client";

export type PartnerCheckInErrorCode =
  | "NOT_FOUND"
  /* Aktor bu dukkanda operasyon yetkisine sahip degil. */
  | "FORBIDDEN"
  | "INVALID_STATUS"
  | "SHOP_CLOSED"
  /* Bayat rezervasyonun teslimi kapasiteyi asiyor; esnaf `overCapacity` onayiyla gecebilir. */
  | "CAPACITY_FULL"
  /**
   * Ödeme kanıtı yok ve tahsilat da yapılamadı.
   *
   * Online tahsil eden bir sağlayıcıda: misafir ödemeden bavul bırakamaz.
   * Dükkanda tahsilat modunda: check-in paranın el değiştirdiği andır ve o kayıt
   * yazılamadıysa bavul kabul edilmemelidir (P1-9).
   */
  | "PAYMENT_REQUIRED"
  | "SEAL_REQUIRED"
  | "SEAL_COUNT_MISMATCH"
  | "SEAL_INVALID"
  | "SEAL_FAULTY_INVALID"
  | "SEAL_NOT_ASSIGNED"
  | "FAULTY_OVERLAPS_ASSIGNMENT"
  | "UNKNOWN";

export type PartnerCheckOutErrorCode =
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "INVALID_STATUS"
  | "REFUND_FAILED"
  /* "Saglam degil" isaretlenen muhur bu rezervasyona ait degil. */
  | "INVALID_SEALS"
  | "UNKNOWN";

export type PartnerCheckInResult =
  | { ok: true }
  | { ok: false; code: PartnerCheckInErrorCode; message: string };

export type PartnerCheckOutResult =
  | { ok: true; refundPending?: boolean; refundAmount?: number; lateFee?: number }
  | { ok: false; code: PartnerCheckOutErrorCode; message: string };

export type CancelBookingErrorCode =
  | "NOT_FOUND"
  | "INVALID_STATUS"
  | "REFUND_FAILED"
  | "UNKNOWN";

export type BookingWithShopGuestDetails = Prisma.BookingGetPayload<{
  include: {
    shop: { include: { owner: true } };
    guest: true;
    seals: { orderBy: { bagIndex: "asc" } };
    review: { select: { id: true } };
    dispute: { select: { id: true } };
  };
}>;

export type CancelBookingResult =
  | { ok: true; fullRefund?: boolean }
  | { ok: false; code: CancelBookingErrorCode; message: string };

export type ModifyBookingErrorCode =
  | "NOT_FOUND"
  | "UNAUTHORIZED"
  | "INVALID_STATUS"
  | "INVALID_DATES"
  /** Secilen aralik platform tatiline denk geliyor (web ile ayni kural). */
  | "PLATFORM_HOLIDAY"
  /** Birakis ya da alis gunu dukkan kapali. */
  | "SHOP_CLOSED_DAY"
  /** Dukkan secilen saatte kapali. */
  | "SHOP_CLOSED_HOURS"
  | "CAPACITY"
  | "REFUND_FAILED"
  | "PRICE_INCREASE"
  | "UNKNOWN";

export type ModifyBookingPreview = {
  days: number;
  lines: Array<{ size: "s" | "m" | "xl"; count: number; days: number; amount: number }>;
  insuranceFee: number;
  newTotal: number;
  oldTotal: number;
  /** Odemesi alinmis rezervasyonda tutar degisemez (PRICE_INCREASE); onizleme bunu onceden soyler. */
  priceChangeBlocked: boolean;
};

export type ModifyBookingResult =
  | { ok: true; preview?: ModifyBookingPreview }
  | { ok: false; code: ModifyBookingErrorCode; message: string };
