import { Prisma, type BookingMessageSenderRole } from "@prisma/client";
import prisma from "@/lib/db";
import logger from "@/lib/logger";
import { writeAuditLog } from "@/lib/audit-log";
import { rateLimit } from "@/lib/rate-limit";
import { hasShopAccess, listAccessibleShops } from "@/lib/shop-access";
import {
  BOOKING_MESSAGING_FLAG,
  MESSAGE_EMAIL_DELAY_MS,
  MESSAGE_MAX_LENGTH,
  MESSAGE_PAGE_SIZE,
  MESSAGE_POLL_INTERVAL_MS,
  MESSAGE_RATE_LIMIT,
  MESSAGE_REPORT_NOTE_MAX,
  MESSAGE_REPORT_REASONS,
  messageLocale,
  messagePreview,
  messageWindowClosesAt,
  messageWindowOpen,
  type MessageReportReason,
} from "@/lib/booking-messaging";
import { isAnonymizedEmail } from "@/lib/anonymized-account";
import { featureFlagService } from "@/services/FeatureFlagService";
import { bookingMessageTranslationService } from "@/services/BookingMessageTranslationService";
import { notificationService } from "@/services/NotificationService";

/**
 * Rezervasyon basina misafir <-> dukkan mesajlasmasi (2026-12-07). Web action'lari ve mobil
 * uclar YALNIZ bunu cagirir; yetki, pencere, engel, hiz siniri, ceviri ve bildirim burada.
 *
 * Yetki: misafir (rezervasyonun `guestId`si), dukkan operatoru (sahip + personel, `operate`)
 * okur ve yazar; yonetici her konusmayi okur (her okuma denetim kaydi) ve mesaj gizler, yazmaz.
 * Baskasinin konusmasi `not_found`: varligi sizdirilmaz.
 *
 * `booking_messaging` bayragi kapaliyken misafir/esnaf yollari `feature_disabled` doner ve
 * bildirim gitmez; yonetici okuma ve moderasyonu acik kalir (kapatmanin sebebi kotuye
 * kullanimsa temizlik yine yapilabilsin).
 */

export type MessageActor = { id: string; role: string; impersonatedBy?: string; ip?: string | null };
export type MessageRelation = "guest" | "operator" | "admin";

export type BookingMessageFailure =
  | "feature_disabled"
  | "not_found"
  | "forbidden"
  | "no_thread"
  | "read_only"
  | "blocked"
  | "rate_limited"
  | "empty"
  | "too_long"
  | "invalid_reason";

type Fail = { ok: false; reason: BookingMessageFailure };

export type MessageView = {
  id: string;
  senderRole: BookingMessageSenderRole;
  /** Okuyanin kendi tarafindan (misafirse misafir, esnafsa dukkan ekibi). */
  mine: boolean;
  /** Gosterilecek metin: ceviri varsa ceviri. Gizli mesajda (yonetici disi) null. */
  text: string | null;
  /** Cevrildiyse orijinal; cevrilmediyse null. */
  original: string | null;
  translated: boolean;
  sourceLang: string;
  hidden: boolean;
  /** Yalniz yonetici gorur. */
  openReportCount?: number;
  canReport: boolean;
  createdAt: string;
};

export type ThreadReadOnlyReason = "no_guest_account" | "window_closed" | "blocked" | "admin" | "impersonation" | null;

export type ThreadView = {
  bookingId: string;
  relation: MessageRelation;
  /** Hesapsiz (kapidan gelen) misafir: konusma yok. */
  guestAccount: boolean;
  canSend: boolean;
  readOnlyReason: ThreadReadOnlyReason;
  /** Yazma penceresinin kapanisi; `null` = rezervasyon suruyor. */
  closesAt: string | null;
  blockedByMe: boolean;
  blockedByOther: boolean;
  canBlock: boolean;
  /** Karsi tarafin adi: misafire dukkan, esnafa misafirin adi. */
  counterpartName: string | null;
  shopName: string;
  messages: MessageView[];
  /** Bir sonraki yoklamada `after` olarak gonderilir. */
  serverTime: string;
  pollIntervalMs: number;
  maxLength: number;
};

export type AdminMessageRow = {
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

async function loadBooking(bookingId: string) {
  return prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      guestId: true,
      status: true,
      checkOutTime: true,
      checkedOutAt: true,
      updatedAt: true,
      locale: true,
      guest: { select: { name: true } },
      shop: { select: { id: true, ownerId: true, name: true } },
    },
  });
}
type BookingRow = NonNullable<Awaited<ReturnType<typeof loadBooking>>>;

/** Misafir once: sahip kendi dukkanina rezervasyon yaptiysa misafir gozuyle gorur. */
export async function resolveMessageRelation(actor: MessageActor, booking: BookingRow): Promise<MessageRelation | null> {
  if (actor.role === "ADMIN") return "admin";
  if (booking.guestId && booking.guestId === actor.id) return "guest";
  if (await hasShopAccess(actor, booking.shop, "operate")) return "operator";
  return null;
}

function ownRole(relation: MessageRelation): BookingMessageSenderRole {
  return relation === "guest" ? "GUEST" : relation === "operator" ? "PARTNER" : "ADMIN";
}

function firstName(name: string | null | undefined): string | null {
  const n = name?.trim().split(/\s+/)[0];
  return n ? n : null;
}

async function blockState(shopId: string, guestId: string) {
  const rows = await prisma.bookingMessageBlock.findMany({ where: { shopId, guestId }, select: { side: true } });
  return { guest: rows.some((r) => r.side === "GUEST"), shop: rows.some((r) => r.side === "SHOP") };
}

export class BookingMessageService {
  /** Bayrak: kullanici basina (kademeli acilis ve izin listesi `FeatureFlag`ten). */
  async isEnabled(userId?: string): Promise<boolean> {
    return featureFlagService.isEnabled(BOOKING_MESSAGING_FLAG, { userId });
  }

  /** Ortak kapi: rezervasyon + iliski + bayrak. */
  private async gate(actor: MessageActor, bookingId: string): Promise<{ ok: true; booking: BookingRow; relation: MessageRelation } | Fail> {
    const booking = await loadBooking(bookingId);
    if (!booking) return { ok: false, reason: "not_found" };
    const relation = await resolveMessageRelation(actor, booking);
    if (!relation) return { ok: false, reason: "not_found" };
    if (relation !== "admin" && !(await this.isEnabled(actor.id))) return { ok: false, reason: "feature_disabled" };
    return { ok: true, booking, relation };
  }

  /**
   * Konusmayi okur ve (yonetici/goruntuleme disinda) okundu isaretler. `after` verilirse
   * yalniz o andan (dahil) sonraki mesajlar doner; istemci kimlikle birlestirir.
   */
  async getThread(
    actor: MessageActor,
    bookingId: string,
    opts: { lang: string; after?: Date | null; now?: Date },
  ): Promise<({ ok: true } & ThreadView) | Fail> {
    const now = opts.now ?? new Date();
    const lang = messageLocale(opts.lang);
    const g = await this.gate(actor, bookingId);
    if (!g.ok) return g;
    const { booking, relation } = g;

    const closesAt = messageWindowClosesAt(booking, now);
    const base = {
      bookingId,
      relation,
      shopName: booking.shop.name,
      counterpartName: relation === "guest" ? booking.shop.name : firstName(booking.guest?.name),
      closesAt: closesAt?.toISOString() ?? null,
      serverTime: now.toISOString(),
      pollIntervalMs: MESSAGE_POLL_INTERVAL_MS,
      maxLength: MESSAGE_MAX_LENGTH,
    };

    // Yonetici okumasi (dogrudan ya da "olarak goruntule") her seferinde denetime yazilir.
    if (relation === "admin" || actor.impersonatedBy) {
      writeAuditLog({
        actorUserId: actor.impersonatedBy ?? actor.id,
        actorRole: "ADMIN",
        action: "booking_message.admin_read",
        entityType: "Booking",
        entityId: bookingId,
        metadata: { after: opts.after?.toISOString() ?? null, viaImpersonation: !!actor.impersonatedBy },
        ip: actor.ip ?? null,
      });
    }

    if (!booking.guestId) {
      return {
        ok: true,
        ...base,
        guestAccount: false,
        canSend: false,
        readOnlyReason: "no_guest_account",
        blockedByMe: false,
        blockedByOther: false,
        canBlock: false,
        messages: [],
      };
    }

    const blocks = await blockState(booking.shop.id, booking.guestId);
    const blockedByMe = relation === "guest" ? blocks.guest : relation === "operator" ? blocks.shop : false;
    const blockedByOther = relation === "guest" ? blocks.shop : relation === "operator" ? blocks.guest : false;
    const readOnlyReason: ThreadReadOnlyReason =
      relation === "admin"
        ? "admin"
        : actor.impersonatedBy
          ? "impersonation"
          : !messageWindowOpen(booking, now)
            ? "window_closed"
            : blocks.guest || blocks.shop
              ? "blocked"
              : null;

    const thread = await prisma.bookingThread.findUnique({ where: { bookingId }, select: { id: true } });
    const rows = thread
      ? await prisma.bookingMessage.findMany({
          where: { threadId: thread.id, ...(opts.after ? { createdAt: { gte: opts.after } } : {}) },
          orderBy: { createdAt: "desc" },
          take: MESSAGE_PAGE_SIZE,
          select: {
            id: true,
            senderRole: true,
            body: true,
            sourceLang: true,
            sourceLangDetected: true,
            hiddenAt: true,
            openReportCount: true,
            createdAt: true,
          },
        })
      : [];
    rows.reverse();

    const mineRole = ownRole(relation);
    const toTranslate = rows.filter((m) => m.senderRole !== mineRole && !(m.hiddenAt && relation !== "admin"));
    const translations = await bookingMessageTranslationService.translationsFor(toTranslate, lang, now).catch((err: unknown) => {
      logger.warn({ err, bookingId }, "booking_message_translation_lookup_failed");
      return new Map<string, { text: string }>();
    });

    const messages: MessageView[] = rows.map((m) => {
      const hidden = m.hiddenAt !== null;
      const concealed = hidden && relation !== "admin";
      const tr = concealed ? undefined : translations.get(m.id);
      const mine = m.senderRole === mineRole;
      return {
        id: m.id,
        senderRole: m.senderRole,
        mine,
        text: concealed ? null : (tr?.text ?? m.body),
        original: tr ? m.body : null,
        translated: !!tr,
        sourceLang: m.sourceLang,
        hidden,
        ...(relation === "admin" ? { openReportCount: m.openReportCount } : {}),
        canReport: relation !== "admin" && !actor.impersonatedBy && !mine && !concealed,
        createdAt: m.createdAt.toISOString(),
      };
    });

    if (thread && relation !== "admin" && !actor.impersonatedBy) {
      await this.markRead(thread.id, actor.id, lang, rows, mineRole, now);
    }

    return {
      ok: true,
      ...base,
      guestAccount: true,
      canSend: readOnlyReason === null,
      readOnlyReason,
      blockedByMe,
      blockedByOther,
      canBlock: relation !== "admin" && !actor.impersonatedBy,
      messages,
    };
  }

  /** Her yoklamada yazmaz: yalniz karsidan yeni mesaj geldiyse ya da dil degistiyse. */
  private async markRead(
    threadId: string,
    userId: string,
    lang: string,
    rows: { senderRole: BookingMessageSenderRole; createdAt: Date }[],
    mineRole: BookingMessageSenderRole,
    now: Date,
  ): Promise<void> {
    const state = await prisma.bookingThreadParticipant.findUnique({
      where: { threadId_userId: { threadId, userId } },
      select: { lastReadAt: true, locale: true },
    });
    const newest = rows.filter((m) => m.senderRole !== mineRole).at(-1)?.createdAt;
    const stale = !state?.lastReadAt || (newest !== undefined && newest > state.lastReadAt) || state.locale !== lang;
    if (!stale) return;
    await prisma.bookingThreadParticipant.upsert({
      where: { threadId_userId: { threadId, userId } },
      create: { threadId, userId, lastReadAt: now, locale: lang },
      update: { lastReadAt: now, locale: lang },
    });
  }

  async send(
    actor: MessageActor,
    bookingId: string,
    rawBody: string,
    opts: { lang: string; now?: Date },
  ): Promise<{ ok: true; message: MessageView } | Fail> {
    const now = opts.now ?? new Date();
    const lang = messageLocale(opts.lang);
    if (actor.impersonatedBy) return { ok: false, reason: "forbidden" };
    const body = typeof rawBody === "string" ? rawBody.trim() : "";
    if (!body) return { ok: false, reason: "empty" };
    if ([...body].length > MESSAGE_MAX_LENGTH) return { ok: false, reason: "too_long" };

    const g = await this.gate(actor, bookingId);
    if (!g.ok) return g;
    const { booking, relation } = g;
    // v1: yonetici okur ve gizler, konusmaya yazmaz.
    if (relation === "admin") return { ok: false, reason: "forbidden" };
    if (!booking.guestId) return { ok: false, reason: "no_thread" };
    if (!messageWindowOpen(booking, now)) return { ok: false, reason: "read_only" };
    const blocks = await blockState(booking.shop.id, booking.guestId);
    if (blocks.guest || blocks.shop) return { ok: false, reason: "blocked" };
    if (!(await rateLimit(`booking_msg:${actor.id}:${bookingId}`, MESSAGE_RATE_LIMIT.max, MESSAGE_RATE_LIMIT.windowMs))) {
      return { ok: false, reason: "rate_limited" };
    }

    const senderRole = ownRole(relation);
    const message = await prisma.$transaction(async (tx) => {
      const thread = await tx.bookingThread.upsert({
        where: { bookingId },
        create: { bookingId, lastMessageAt: now },
        update: { lastMessageAt: now },
        select: { id: true },
      });
      const created = await tx.bookingMessage.create({
        data: { threadId: thread.id, senderId: actor.id, senderRole, body, sourceLang: lang, createdAt: now },
        select: { id: true, createdAt: true, sourceLang: true },
      });
      // Gonderen kendi mesajini okumus sayilir; dili bildirimlerde kullanilir.
      await tx.bookingThreadParticipant.upsert({
        where: { threadId_userId: { threadId: thread.id, userId: actor.id } },
        create: { threadId: thread.id, userId: actor.id, lastReadAt: now, locale: lang },
        update: { lastReadAt: now, locale: lang },
      });
      return created;
    });

    void this.notifyNewMessage(message.id).catch((err: unknown) => {
      logger.error({ err, messageId: message.id, bookingId }, "booking_message_notify_failed");
    });

    return {
      ok: true,
      message: {
        id: message.id,
        senderRole,
        mine: true,
        text: body,
        original: null,
        translated: false,
        sourceLang: message.sourceLang,
        hidden: false,
        canReport: false,
        createdAt: message.createdAt.toISOString(),
      },
    };
  }

  /**
   * Alicilar: misafir yazdiysa dukkan sahibi + personel, dukkan yazdiysa misafir. Onizleme
   * alicinin dilinde (ceviri olursa); ceviri basarisizsa orijinal.
   */
  async notifyNewMessage(messageId: string): Promise<void> {
    const msg = await prisma.bookingMessage.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        body: true,
        sourceLang: true,
        sourceLangDetected: true,
        senderRole: true,
        senderId: true,
        hiddenAt: true,
        thread: {
          select: {
            id: true,
            participants: { select: { userId: true, locale: true } },
            booking: { select: { id: true, guestId: true, locale: true, guest: { select: { name: true } }, shop: { select: { id: true, name: true, ownerId: true } } } },
          },
        },
      },
    });
    if (!msg || msg.hiddenAt) return;
    const booking = msg.thread.booking;
    if (!booking.guestId) return;
    if (!(await this.isEnabled(booking.guestId))) return;
    const blocks = await blockState(booking.shop.id, booking.guestId);
    if (blocks.guest || blocks.shop) return;

    const toGuest = msg.senderRole !== "GUEST";
    const recipientIds = toGuest ? [booking.guestId] : await this.shopTeamIds(booking.shop.id, booking.shop.ownerId);
    const recipients = recipientIds.filter((id) => id !== msg.senderId);
    if (recipients.length === 0) return;

    const known = new Map(msg.thread.participants.map((p) => [p.userId, p.locale]));
    const byLocale = new Map<string, string[]>();
    for (const userId of recipients) {
      const locale = messageLocale(known.get(userId) ?? (toGuest ? booking.locale : null));
      byLocale.set(locale, [...(byLocale.get(locale) ?? []), userId]);
    }

    for (const [locale, userIds] of byLocale) {
      const tr = await bookingMessageTranslationService
        .translationsFor([msg], locale)
        .catch(() => new Map<string, { text: string }>());
      const preview = messagePreview(tr.get(msg.id)?.text ?? msg.body);
      await notificationService.notifyBookingMessage({
        userIds,
        bookingId: booking.id,
        audience: toGuest ? "guest" : "partner",
        locale,
        shopName: booking.shop.name,
        guestName: firstName(booking.guest?.name),
        preview,
      });
    }
  }

  private async shopTeamIds(shopId: string, ownerId: string): Promise<string[]> {
    const members = await prisma.shopMember.findMany({ where: { shopId }, select: { userId: true } });
    return [...new Set([ownerId, ...members.map((m) => m.userId)])];
  }

  async report(
    actor: MessageActor,
    messageId: string,
    input: { reason: string; note?: string | null },
  ): Promise<{ ok: true } | Fail> {
    if (actor.impersonatedBy) return { ok: false, reason: "forbidden" };
    if (!(MESSAGE_REPORT_REASONS as readonly string[]).includes(input.reason)) return { ok: false, reason: "invalid_reason" };
    const note = input.note?.trim().slice(0, MESSAGE_REPORT_NOTE_MAX) || null;
    const msg = await prisma.bookingMessage.findUnique({
      where: { id: messageId },
      select: { id: true, senderRole: true, hiddenAt: true, thread: { select: { bookingId: true } } },
    });
    if (!msg) return { ok: false, reason: "not_found" };
    const g = await this.gate(actor, msg.thread.bookingId);
    if (!g.ok) return g;
    if (g.relation === "admin" || msg.senderRole === ownRole(g.relation)) return { ok: false, reason: "forbidden" };

    // Ayni kisinin ikinci bildirimi yeni satir acmaz ve sayaci sisirmez.
    await prisma.$transaction(async (tx) => {
      const existing = await tx.bookingMessageReport.findUnique({
        where: { messageId_userId: { messageId, userId: actor.id } },
        select: { id: true },
      });
      if (existing) return;
      await tx.bookingMessageReport.create({
        data: { messageId, userId: actor.id, reason: input.reason as MessageReportReason, note },
      });
      await tx.bookingMessage.update({ where: { id: messageId }, data: { openReportCount: { increment: 1 } } });
    });
    return { ok: true };
  }

  /** Engel misafir <-> dukkan ciftinin tamamina gecer; kaldirmak yalniz engelleyen tarafa. */
  async setBlock(
    actor: MessageActor,
    bookingId: string,
    blocked: boolean,
  ): Promise<{ ok: true; blockedByMe: boolean } | Fail> {
    if (actor.impersonatedBy) return { ok: false, reason: "forbidden" };
    const g = await this.gate(actor, bookingId);
    if (!g.ok) return g;
    const { booking, relation } = g;
    if (relation === "admin") return { ok: false, reason: "forbidden" };
    if (!booking.guestId) return { ok: false, reason: "no_thread" };
    const side = relation === "guest" ? "GUEST" : "SHOP";
    const key = { shopId: booking.shop.id, guestId: booking.guestId, side } as const;
    if (blocked) {
      await prisma.bookingMessageBlock.upsert({
        where: { shopId_guestId_side: key },
        create: { ...key, createdById: actor.id },
        update: {},
      });
    } else {
      await prisma.bookingMessageBlock.deleteMany({ where: key });
    }
    writeAuditLog({
      actorUserId: actor.id,
      actorRole: actor.role,
      action: blocked ? "booking_message.block" : "booking_message.unblock",
      entityType: "Booking",
      entityId: bookingId,
      metadata: { side },
      ip: actor.ip ?? null,
    });
    return { ok: true, blockedByMe: blocked };
  }

  /**
   * Okunmamis sayilari (rezervasyon -> adet), yalniz sifirdan buyukler. `guest`: misafirin
   * kendi rezervasyonlari; `partner`: erisebildigi dukkanlarin rezervasyonlari (kisi basina
   * okuma durumu: personelin okumasi sahibinkini dusurmez). Bayrak kapaliysa bos.
   */
  async unreadCounts(
    actor: { id: string },
    side: "guest" | "partner",
    opts: { bookingIds?: string[]; now?: Date } = {},
  ): Promise<Record<string, number>> {
    if (opts.bookingIds && opts.bookingIds.length === 0) return {};
    if (!(await this.isEnabled(actor.id))) return {};
    const now = opts.now ?? new Date();
    // Pencere kapanali cok olmus konusmalar taranmaz.
    const since = new Date(now.getTime() - 60 * 86_400_000);
    let scope: Prisma.Sql;
    if (side === "guest") {
      scope = Prisma.sql`b."guestId" = ${actor.id}`;
    } else {
      const shops = await listAccessibleShops(actor.id, "operate");
      if (shops.length === 0) return {};
      scope = Prisma.sql`b."shopId" IN (${Prisma.join(shops.map((s) => s.id))})`;
    }
    const otherRole = side === "guest" ? Prisma.sql`m."senderRole" <> 'GUEST'` : Prisma.sql`m."senderRole" <> 'PARTNER'`;
    const onlyIds =
      opts.bookingIds && opts.bookingIds.length > 0 ? Prisma.sql`AND t."bookingId" IN (${Prisma.join(opts.bookingIds)})` : Prisma.empty;
    const rows = await prisma.$queryRaw<{ bookingId: string; unread: number }[]>`
      SELECT t."bookingId" AS "bookingId", COUNT(m.id)::int AS unread
      FROM "BookingThread" t
      JOIN "Booking" b ON b.id = t."bookingId"
      JOIN "BookingMessage" m ON m."threadId" = t.id
      LEFT JOIN "BookingThreadParticipant" p ON p."threadId" = t.id AND p."userId" = ${actor.id}
      WHERE ${scope}
        ${onlyIds}
        AND t."lastMessageAt" >= ${since}
        AND m."hiddenAt" IS NULL
        AND ${otherRole}
        AND (m."senderId" IS NULL OR m."senderId" <> ${actor.id})
        AND (p."lastReadAt" IS NULL OR m."createdAt" > p."lastReadAt")
      GROUP BY t."bookingId"`;
    const out: Record<string, number> = {};
    for (const r of rows) if (r.unread > 0) out[r.bookingId] = Number(r.unread);
    return out;
  }

  /**
   * E-posta ozeti (kayitli is `booking-message-digest`, 5 dk'da bir). Alicinin okumadigi
   * ve 15 dk'dan eski mesajlari icin konusma basina TEK e-posta; sonraki e-posta ancak
   * ondan sonra gelen mesajlar icin. Bayrak kapaliysa hicbir sey gonderilmez.
   */
  async runEmailDigest(now = new Date()): Promise<{ skipped: boolean; threads: number; emails: number }> {
    if (!(await this.isEnabled())) return { skipped: true, threads: 0, emails: 0 };
    const cutoff = new Date(now.getTime() - MESSAGE_EMAIL_DELAY_MS);
    const threads = await prisma.bookingThread.findMany({
      where: { lastMessageAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } },
      select: {
        id: true,
        booking: {
          select: {
            id: true,
            guestId: true,
            locale: true,
            guest: { select: { name: true, email: true } },
            shop: { select: { id: true, name: true, ownerId: true } },
          },
        },
        participants: { select: { userId: true, lastReadAt: true, lastEmailedAt: true, locale: true } },
      },
      take: 500,
    });

    let emails = 0;
    for (const t of threads) {
      const booking = t.booking;
      if (!booking.guestId) continue;
      const blocks = await blockState(booking.shop.id, booking.guestId);
      if (blocks.guest || blocks.shop) continue;
      const team = await this.shopTeamIds(booking.shop.id, booking.shop.ownerId);
      const recipients = [
        { userId: booking.guestId, side: "guest" as const },
        ...team.filter((id) => id !== booking.guestId).map((userId) => ({ userId, side: "partner" as const })),
      ];
      for (const r of recipients) {
        const state = t.participants.find((p) => p.userId === r.userId);
        const since = [state?.lastReadAt, state?.lastEmailedAt].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
        const unread = await prisma.bookingMessage.findMany({
          where: {
            threadId: t.id,
            hiddenAt: null,
            senderRole: r.side === "guest" ? { not: "GUEST" } : { not: "PARTNER" },
            createdAt: { lte: cutoff, ...(since ? { gt: since } : {}) },
          },
          orderBy: { createdAt: "desc" },
          select: { id: true, body: true, sourceLang: true, sourceLangDetected: true },
        });
        if (unread.length === 0) continue;
        const user = await prisma.user.findUnique({ where: { id: r.userId }, select: { email: true } });
        const email = user?.email?.trim();
        // Okunmamis var ama adres yok: yine isaretlenir, her taramada yeniden sorgulanmasin.
        if (email && !isAnonymizedEmail(email)) {
          const locale = messageLocale(state?.locale ?? (r.side === "guest" ? booking.locale : null));
          const latest = unread[0];
          const tr = await bookingMessageTranslationService
            .translationsFor([latest], locale, now)
            .catch(() => new Map<string, { text: string }>());
          const sent = await notificationService
            .sendBookingMessageDigest({
              email,
              bookingId: booking.id,
              audience: r.side,
              locale,
              shopName: booking.shop.name,
              guestName: firstName(booking.guest?.name),
              count: unread.length,
              preview: messagePreview(tr.get(latest.id)?.text ?? latest.body, 280),
            })
            .then(() => true)
            .catch((err: unknown) => {
              logger.warn({ err, bookingId: booking.id }, "booking_message_digest_send_failed");
              return false;
            });
          if (sent) emails += 1;
          else continue;
        }
        await prisma.bookingThreadParticipant.upsert({
          where: { threadId_userId: { threadId: t.id, userId: r.userId } },
          create: { threadId: t.id, userId: r.userId, lastEmailedAt: now },
          update: { lastEmailedAt: now },
        });
      }
    }
    return { skipped: false, threads: threads.length, emails };
  }

  /** Yonetici moderasyon kuyrugu: bildirilenler (cozulmemis) ya da gizlenenler. */
  async listForAdmin(filter: "reported" | "hidden", take = 50): Promise<AdminMessageRow[]> {
    const rows = await prisma.bookingMessage.findMany({
      where: filter === "reported" ? { openReportCount: { gt: 0 } } : { hiddenAt: { not: null } },
      orderBy: filter === "reported" ? [{ openReportCount: "desc" }, { createdAt: "desc" }] : { hiddenAt: "desc" },
      take,
      select: {
        id: true,
        senderRole: true,
        body: true,
        hiddenAt: true,
        hiddenReason: true,
        openReportCount: true,
        createdAt: true,
        sender: { select: { name: true } },
        thread: { select: { bookingId: true, booking: { select: { shop: { select: { name: true } } } } } },
        reports: { where: { resolvedAt: null }, orderBy: { createdAt: "desc" }, select: { reason: true, note: true, createdAt: true } },
      },
    });
    return rows.map((m) => ({
      id: m.id,
      bookingId: m.thread.bookingId,
      shopName: m.thread.booking.shop.name,
      senderRole: m.senderRole,
      senderName: m.sender?.name?.trim() || null,
      body: m.body,
      hidden: m.hiddenAt !== null,
      hiddenReason: m.hiddenReason,
      openReportCount: m.openReportCount,
      reports: m.reports.map((r) => ({ reason: r.reason, note: r.note, createdAt: r.createdAt.toISOString() })),
      createdAt: m.createdAt.toISOString(),
    }));
  }

  async openReportTotal(): Promise<number> {
    return prisma.bookingMessage.count({ where: { openReportCount: { gt: 0 } } });
  }

  /**
   * Yonetici karari: `hide` gizler, `unhide` geri acar, `dismiss` gizlemeden kapatir.
   * Uc durumda da acik sikayetler cozulur ve sayac sifirlanir.
   */
  async moderate(
    admin: { id: string; role: string; ip?: string | null },
    messageId: string,
    decision: { action: "hide" | "unhide" | "dismiss"; reason?: string | null },
  ): Promise<{ ok: true } | Fail> {
    if (admin.role !== "ADMIN") return { ok: false, reason: "forbidden" };
    const msg = await prisma.bookingMessage.findUnique({ where: { id: messageId }, select: { id: true, thread: { select: { bookingId: true } } } });
    if (!msg) return { ok: false, reason: "not_found" };
    const now = new Date();
    const reason = decision.reason?.trim().slice(0, 200) || null;
    await prisma.$transaction([
      prisma.bookingMessage.update({
        where: { id: messageId },
        data: {
          openReportCount: 0,
          ...(decision.action === "hide" ? { hiddenAt: now, hiddenById: admin.id, hiddenReason: reason } : {}),
          ...(decision.action === "unhide" ? { hiddenAt: null, hiddenById: null, hiddenReason: null } : {}),
        },
      }),
      prisma.bookingMessageReport.updateMany({ where: { messageId, resolvedAt: null }, data: { resolvedAt: now } }),
    ]);
    writeAuditLog({
      actorUserId: admin.id,
      actorRole: "ADMIN",
      action: `booking_message.${decision.action}`,
      entityType: "BookingMessage",
      entityId: messageId,
      metadata: { bookingId: msg.thread.bookingId, reason },
      ip: admin.ip ?? null,
    });
    return { ok: true };
  }
}

export const bookingMessageService = new BookingMessageService();
