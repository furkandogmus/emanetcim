import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireMobileUser, requireRole } from "@/lib/mobile-auth";
import { clientIpFromRequest } from "@/lib/client-ip";
import { toMobileAdminBookingMessages } from "@/lib/mobile-dto";
import { bookingMessageService } from "@/services/BookingMessageService";
import { bookingMessageTranslationService } from "@/services/BookingMessageTranslationService";

/** Moderasyon kuyrugu (`?filter=reported|hidden`) + aylik ceviri karakteri. Bayraktan bagimsiz. */
export async function GET(req: NextRequest) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;
  const forbid = requireRole(auth.user, ["ADMIN"]);
  if (forbid) return forbid;
  const filter = req.nextUrl.searchParams.get("filter") === "hidden" ? "hidden" : "reported";
  const [rows, openReports, usage] = await Promise.all([
    bookingMessageService.listForAdmin({ id: auth.user.id, ip: clientIpFromRequest(req) }, filter),
    bookingMessageService.openReportTotal(),
    bookingMessageTranslationService.monthlyUsage(),
  ]);
  return NextResponse.json(toMobileAdminBookingMessages({ rows, openReports, usage }), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
