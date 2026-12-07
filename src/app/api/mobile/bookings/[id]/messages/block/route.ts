import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { clientIpFromRequest } from "@/lib/client-ip";
import { forbidWhileImpersonating, requireMobileUser } from "@/lib/mobile-auth";
import { BOOKING_MESSAGE_ERROR_STATUS } from "@/lib/booking-message-http";
import { bookingMessageService } from "@/services/BookingMessageService";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ blocked: z.boolean() });

/** `{ blocked: true|false }`: misafir dukkani, esnaf misafiri engeller / kaldirir. */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;
  const forbid = forbidWhileImpersonating(auth.user);
  if (forbid) return forbid;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_data" }, { status: 400 });
  const r = await bookingMessageService.setBlock({ ...auth.user, ip: clientIpFromRequest(req) }, id, parsed.data.blocked);
  if (!r.ok) return NextResponse.json({ error: r.reason }, { status: BOOKING_MESSAGE_ERROR_STATUS[r.reason] });
  return NextResponse.json({ ok: true, blockedByMe: r.blockedByMe });
}
