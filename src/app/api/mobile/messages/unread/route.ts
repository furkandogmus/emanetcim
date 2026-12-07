import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireMobileUser } from "@/lib/mobile-auth";
import { toMobileMessageUnread } from "@/lib/mobile-dto";
import { bookingMessageService } from "@/services/BookingMessageService";

/**
 * Okunmamis rozetleri: `?side=guest` (kendi rezervasyonlarim, varsayilan) ya da
 * `?side=partner` (erisebildigim dukkanlar). Bayrak kapaliysa 404 `feature_disabled`.
 */
export async function GET(req: NextRequest) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;
  if (!(await bookingMessageService.isEnabled(auth.user.id))) {
    return NextResponse.json({ error: "feature_disabled" }, { status: 404 });
  }
  const side = req.nextUrl.searchParams.get("side") === "partner" ? "partner" : "guest";
  const counts = await bookingMessageService.unreadCounts(auth.user, side);
  return NextResponse.json(toMobileMessageUnread(counts), { headers: { "Cache-Control": "private, no-store" } });
}
