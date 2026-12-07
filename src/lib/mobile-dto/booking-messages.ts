import type { AdminMessageRow, MessageView, ThreadView } from "@/services/BookingMessageService";

/**
 * Rezervasyon mesajlasmasi govdeleri (mobil sozlesme: PR "Mobil API sozlesmesi" tablosu).
 * Tarihler ISO metin; `text` gosterilecek metin (ceviri varsa ceviri), `original` yalniz
 * cevrildiyse dolu ("Cevrildi · Orijinalini gor").
 */
export function toMobileBookingMessage(m: MessageView) {
  return {
    id: m.id,
    senderRole: m.senderRole,
    mine: m.mine,
    text: m.text,
    original: m.original,
    translated: m.translated,
    sourceLang: m.sourceLang,
    hidden: m.hidden,
    canReport: m.canReport,
    createdAt: m.createdAt,
    ...(m.openReportCount !== undefined ? { openReportCount: m.openReportCount } : {}),
  };
}

/** `GET /api/mobile/bookings/[id]/messages`. */
export function toMobileBookingThread(t: ThreadView) {
  return {
    bookingId: t.bookingId,
    relation: t.relation,
    guestAccount: t.guestAccount,
    canSend: t.canSend,
    readOnlyReason: t.readOnlyReason,
    closesAt: t.closesAt,
    blockedByMe: t.blockedByMe,
    blockedByOther: t.blockedByOther,
    canBlock: t.canBlock,
    counterpartName: t.counterpartName,
    shopName: t.shopName,
    messages: t.messages.map(toMobileBookingMessage),
    serverTime: t.serverTime,
    /** Sonraki yoklamanin `after`i (serverTime - 30 sn, ortusen pencere); mesajlari `id` ile tekillestirin. */
    nextAfter: t.nextAfter,
    /** `before=<en eski createdAt>` ile daha eski sayfa var. */
    hasMore: t.hasMore,
    pollIntervalMs: t.pollIntervalMs,
    maxLength: t.maxLength,
  };
}

/** `GET /api/mobile/messages/unread`: rozetler; yalniz okunmamisi olan rezervasyonlar. */
export function toMobileMessageUnread(counts: Record<string, number>) {
  const bookings = Object.entries(counts).map(([bookingId, unread]) => ({ bookingId, unread }));
  return { total: bookings.reduce((n, b) => n + b.unread, 0), bookings };
}

/** `GET /api/mobile/admin/booking-messages`. */
export function toMobileAdminBookingMessages(input: {
  rows: AdminMessageRow[];
  openReports: number;
  usage: { thisMonth: number; lastMonth: number; monthStart: string };
}) {
  return {
    openReports: input.openReports,
    translationChars: input.usage,
    messages: input.rows.map((r) => ({
      id: r.id,
      bookingId: r.bookingId,
      shopName: r.shopName,
      senderRole: r.senderRole,
      senderName: r.senderName,
      body: r.body,
      hidden: r.hidden,
      hiddenReason: r.hiddenReason,
      openReportCount: r.openReportCount,
      reports: r.reports.map((x) => ({ reason: x.reason, note: x.note, createdAt: x.createdAt })),
      createdAt: r.createdAt,
    })),
  };
}
