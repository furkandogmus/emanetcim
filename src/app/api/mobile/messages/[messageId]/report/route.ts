import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { forbidWhileImpersonating, requireMobileUser } from "@/lib/mobile-auth";
import { BOOKING_MESSAGE_ERROR_STATUS } from "@/lib/booking-message-http";
import { MESSAGE_REPORT_NOTE_MAX } from "@/lib/booking-messaging";
import { bookingMessageService } from "@/services/BookingMessageService";

type Ctx = { params: Promise<{ messageId: string }> };
const Body = z.object({ reason: z.string(), note: z.string().max(MESSAGE_REPORT_NOTE_MAX).optional().nullable() });

/** Mesaji bildirir (App Review 1.2): `{ reason, note? }`. Ayni kisinin ikinci bildirimi yine `ok`. */
export async function POST(req: NextRequest, { params }: Ctx) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;
  const forbid = forbidWhileImpersonating(auth.user);
  if (forbid) return forbid;
  const { messageId } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_data" }, { status: 400 });
  const r = await bookingMessageService.report(auth.user, messageId, parsed.data);
  if (!r.ok) return NextResponse.json({ error: r.reason }, { status: BOOKING_MESSAGE_ERROR_STATUS[r.reason] });
  return NextResponse.json({ ok: true });
}
