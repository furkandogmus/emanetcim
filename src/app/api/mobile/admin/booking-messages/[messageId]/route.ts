import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { clientIpFromRequest } from "@/lib/client-ip";
import { forbidWhileImpersonating, requireMobileUser, requireRole } from "@/lib/mobile-auth";
import { BOOKING_MESSAGE_ERROR_STATUS } from "@/lib/booking-message-http";
import { bookingMessageService } from "@/services/BookingMessageService";

type Ctx = { params: Promise<{ messageId: string }> };
const Body = z.object({ action: z.enum(["hide", "unhide", "dismiss"]), reason: z.string().max(200).optional().nullable() });

/** Yonetici karari: `{ action: hide|unhide|dismiss, reason? }`; acik sikayetler kapanir. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;
  const forbid = requireRole(auth.user, ["ADMIN"]) ?? forbidWhileImpersonating(auth.user);
  if (forbid) return forbid;
  const { messageId } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_data" }, { status: 400 });
  const r = await bookingMessageService.moderate({ ...auth.user, ip: clientIpFromRequest(req) }, messageId, parsed.data);
  if (!r.ok) return NextResponse.json({ error: r.reason }, { status: BOOKING_MESSAGE_ERROR_STATUS[r.reason] });
  return NextResponse.json({ ok: true });
}
