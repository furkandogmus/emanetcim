"use server";

import { z } from "zod";
import { getClientIpOrNull } from "@/lib/client-ip";
import { actionSession, requireAdmin, requireUser } from "@/lib/action-auth";
import { asImpersonationRead } from "@/lib/impersonation-read-scope";
import { MESSAGE_REPORT_NOTE_MAX } from "@/lib/booking-messaging";
import {
  bookingMessageService,
  type BookingMessageFailure,
  type MessageView,
  type ThreadView,
} from "@/services/BookingMessageService";

// Web tasiyicilari; govde `BookingMessageService` (mobil uclar ayni servisi cagirir).
const uuid = z.string().uuid();
const cuid = z.string().min(1).max(40);

type Result<T> = { success: true; data: T } | { success: false; code: BookingMessageFailure | "auth" };

function isoOrNull(v: string | null): Date | null {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

async function getThreadActionImpl(
  bookingId: string,
  lang: string,
  afterIso: string | null,
  beforeIso: string | null,
): Promise<Result<ThreadView>> {
  // Goruntuleme oturumunda hedefin gozuyle OKUR (yonetici okumasi olarak denetime yazilir).
  const session = await actionSession();
  if (!session?.user?.id) return { success: false, code: "auth" };
  if (!uuid.safeParse(bookingId).success) return { success: false, code: "not_found" };
  const impersonatedBy = session.impersonation && "adminId" in session.impersonation ? session.impersonation.adminId : undefined;
  const r = await bookingMessageService.getThread(
    {
      id: session.user.id,
      role: session.user.role,
      ip: await getClientIpOrNull(),
      ...(session.impersonation ? { impersonatedBy: impersonatedBy ?? "unknown" } : {}),
    },
    bookingId,
    { lang, after: isoOrNull(afterIso), before: isoOrNull(beforeIso) },
  );
  if (!r.ok) return { success: false, code: r.reason };
  const { ok: _ok, ...data } = r;
  return { success: true, data };
}

/** Salt okuma: "olarak goruntule" oturumunda da calisir. */
export async function getBookingThreadAction(
  bookingId: string,
  lang: string,
  afterIso: string | null = null,
  beforeIso: string | null = null,
): Promise<Result<ThreadView>> {
  return asImpersonationRead(() => getThreadActionImpl(bookingId, lang, afterIso, beforeIso));
}

/** `idempotencyKey`: bekleyen mesaj basina bir kez uretilir, tekrar denemede ayni gider. */
export async function sendBookingMessageAction(
  bookingId: string,
  body: string,
  lang: string,
  idempotencyKey: string | null = null,
): Promise<Result<MessageView>> {
  const auth = await requireUser();
  if (!auth.ok) return { success: false, code: "auth" };
  if (!uuid.safeParse(bookingId).success) return { success: false, code: "not_found" };
  const r = await bookingMessageService.send({ ...auth.actor, ip: await getClientIpOrNull() }, bookingId, String(body ?? ""), {
    lang,
    idempotencyKey: idempotencyKey ? String(idempotencyKey) : null,
  });
  return r.ok ? { success: true, data: r.message } : { success: false, code: r.reason };
}

export async function reportBookingMessageAction(messageId: string, reason: string, note: string | null): Promise<Result<null>> {
  const auth = await requireUser();
  if (!auth.ok) return { success: false, code: "auth" };
  if (!cuid.safeParse(messageId).success) return { success: false, code: "not_found" };
  const r = await bookingMessageService.report(auth.actor, messageId, {
    reason: String(reason ?? ""),
    note: note ? String(note).slice(0, MESSAGE_REPORT_NOTE_MAX) : null,
  });
  return r.ok ? { success: true, data: null } : { success: false, code: r.reason };
}

export async function setBookingMessageBlockAction(bookingId: string, blocked: boolean): Promise<Result<{ blockedByMe: boolean }>> {
  const auth = await requireUser();
  if (!auth.ok) return { success: false, code: "auth" };
  if (!uuid.safeParse(bookingId).success) return { success: false, code: "not_found" };
  const r = await bookingMessageService.setBlock({ ...auth.actor, ip: await getClientIpOrNull() }, bookingId, blocked === true);
  return r.ok ? { success: true, data: { blockedByMe: r.blockedByMe } } : { success: false, code: r.reason };
}

export async function moderateBookingMessageAction(
  messageId: string,
  action: "hide" | "unhide" | "dismiss",
  reason: string | null,
): Promise<Result<null>> {
  const auth = await requireAdmin();
  if (!auth.ok) return { success: false, code: "auth" };
  if (!cuid.safeParse(messageId).success || !["hide", "unhide", "dismiss"].includes(action)) {
    return { success: false, code: "not_found" };
  }
  const r = await bookingMessageService.moderate({ ...auth.actor, ip: await getClientIpOrNull() }, messageId, { action, reason });
  return r.ok ? { success: true, data: null } : { success: false, code: r.reason };
}
