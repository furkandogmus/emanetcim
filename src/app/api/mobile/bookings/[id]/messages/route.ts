import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { clientIpFromRequest } from "@/lib/client-ip";
import { forbidWhileImpersonating, requireMobileUser } from "@/lib/mobile-auth";
import { resolveRequestLocale } from "@/lib/request-locale";
import { toMobileBookingMessage, toMobileBookingThread } from "@/lib/mobile-dto";
import { BOOKING_MESSAGE_ERROR_STATUS } from "@/lib/booking-message-http";
import { bookingMessageService } from "@/services/BookingMessageService";

type Ctx = { params: Promise<{ id: string }> };
const id = z.string().uuid();

/** Okuyanin dili: `?lang=` (uygulama dili), yoksa Accept-Language. */
function viewerLang(req: NextRequest, explicit?: string | null): string {
  return explicit?.trim() || resolveRequestLocale(req.headers.get("accept-language"));
}

/**
 * Konusmayi okur. `?after=<ISO>`: yalniz yeniler (istemci onceki yanitin `nextAfter`ini
 * gonderir; pencere ortusur, `id` ile tekillestirilir). `?before=<ISO>`: daha eski sayfa.
 * Misafir/esnaf okumasi okundu isaretler; yonetici okumasi denetime yazilir.
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;
  const { id: bookingId } = await params;
  if (!id.safeParse(bookingId).success) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const sp = req.nextUrl.searchParams;
  const afterRaw = sp.get("after");
  const after = afterRaw ? new Date(afterRaw) : null;
  if (after && Number.isNaN(after.getTime())) return NextResponse.json({ error: "invalid_after" }, { status: 400 });
  const beforeRaw = sp.get("before");
  const before = beforeRaw ? new Date(beforeRaw) : null;
  if (before && Number.isNaN(before.getTime())) return NextResponse.json({ error: "invalid_before" }, { status: 400 });

  const r = await bookingMessageService.getThread({ ...auth.user, ip: clientIpFromRequest(req) }, bookingId, {
    lang: viewerLang(req, sp.get("lang")),
    after,
    before,
  });
  if (!r.ok) return NextResponse.json({ error: r.reason }, { status: BOOKING_MESSAGE_ERROR_STATUS[r.reason] });
  return NextResponse.json(toMobileBookingThread(r), { headers: { "Cache-Control": "private, no-store" } });
}

const SendSchema = z.object({ body: z.string(), lang: z.string().max(10).optional() });

/** Mesaj gonderir: `{ body, lang? }`, istege bagli `Idempotency-Key` basligi. Basarida `{ message }` (201; tekrar 200). */
export async function POST(req: NextRequest, { params }: Ctx) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;
  const blocked = forbidWhileImpersonating(auth.user);
  if (blocked) return blocked;
  const { id: bookingId } = await params;
  if (!id.safeParse(bookingId).success) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const parsed = SendSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_data" }, { status: 400 });

  const r = await bookingMessageService.send({ ...auth.user, ip: clientIpFromRequest(req) }, bookingId, parsed.data.body, {
    lang: viewerLang(req, parsed.data.lang),
    idempotencyKey: req.headers.get("idempotency-key")?.trim() || null,
  });
  if (!r.ok) return NextResponse.json({ error: r.reason }, { status: BOOKING_MESSAGE_ERROR_STATUS[r.reason] });
  // Tekrar deneme (ayni `Idempotency-Key`): ilk mesaj 200 ile doner, yeni satir ve bildirim yok.
  return NextResponse.json({ message: toMobileBookingMessage(r.message) }, { status: r.replayed ? 200 : 201 });
}
