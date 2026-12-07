/**
 * Rezervasyon mesajlasmasi (`../../src/lib/mobile-dto/booking-messages.ts`). Tarihler ISO metin.
 * Sozlesme: PR #259 "Mobil API sozlesmesi".
 */

export type BookingMessageSenderRole = "GUEST" | "PARTNER" | "ADMIN";
export type BookingMessageRelation = "guest" | "operator" | "admin";
export type BookingThreadReadOnlyReason =
  | "no_guest_account"
  | "window_closed"
  | "blocked"
  | "admin"
  | "impersonation"
  | null;

/** Sunucudaki `MESSAGE_REPORT_REASONS`; liste sirasi `booking-chat.ts` `BOOKING_MESSAGE_REPORT_REASONS`. */
export type BookingMessageReportReason = "SPAM" | "OFFENSIVE" | "HARASSMENT" | "FALSE_INFO" | "PERSONAL_INFO" | "OTHER";

/** `toMobileBookingMessage`. */
export type BookingMessage = {
  id: string;
  senderRole: BookingMessageSenderRole;
  /** Okuyanin kendi tarafindan (misafirse misafir, esnafsa dukkan ekibi). */
  mine: boolean;
  /** Gosterilecek metin (ceviri varsa ceviri); gizli mesajda null. */
  text: string | null;
  /** Yalniz cevrildiyse dolu. */
  original: string | null;
  translated: boolean;
  sourceLang: string;
  hidden: boolean;
  canReport: boolean;
  createdAt: string;
  /** Yalniz yonetici gorunumunde. */
  openReportCount?: number;
};

/** `toMobileBookingThread` (`GET /bookings/{id}/messages`). */
export type BookingThread = {
  bookingId: string;
  relation: BookingMessageRelation;
  guestAccount: boolean;
  canSend: boolean;
  readOnlyReason: BookingThreadReadOnlyReason;
  closesAt: string | null;
  blockedByMe: boolean;
  blockedByOther: boolean;
  canBlock: boolean;
  counterpartName: string | null;
  shopName: string;
  messages: BookingMessage[];
  serverTime: string;
  /** Sonraki yoklamanin `after`i: `serverTime - 30 sn`, pencere bilerek ortusur. */
  nextAfter: string;
  hasMore: boolean;
  pollIntervalMs: number;
  maxLength: number;
};

/** `toMobileMessageUnread` (`GET /messages/unread?side=`). */
export type BookingMessageUnread = {
  total: number;
  bookings: { bookingId: string; unread: number }[];
};

/** `toMobileAdminBookingMessages` (`GET /admin/booking-messages`). */
export type AdminBookingMessages = {
  openReports: number;
  translationChars: { thisMonth: number; lastMonth: number; monthStart: string; budget?: number };
  messages: AdminBookingMessageRow[];
};

export type AdminBookingMessageRow = {
  id: string;
  bookingId: string;
  shopName: string;
  senderRole: BookingMessageSenderRole;
  senderName: string | null;
  body: string;
  hidden: boolean;
  hiddenReason: string | null;
  openReportCount: number;
  reports: { reason: string; note: string | null; createdAt: string }[];
  createdAt: string;
};
