import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireMobileUser } from "@/lib/mobile-auth";
import { bookingService } from "@/services/BookingService";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;
  

  const { id } = await params;

  // Govde istege bagli: eski uygulama bos gonderir.
  const body = (await req.json().catch(() => null)) as { brokenSealNumbers?: unknown } | null;
  const brokenSealNumbers = Array.isArray(body?.brokenSealNumbers)
    ? body.brokenSealNumbers.filter((n): n is number => Number.isInteger(n) && n > 0).slice(0, 50)
    : [];
  const result = await bookingService.checkOut(id, {
    brokenSealNumbers,
    actor: { id: auth.user.id, role: auth.user.role, impersonatedBy: auth.user.impersonatedBy ?? null },
  });

  if (!result.ok) {
    // Yetki ve varlik servisten gelir; eski istemcinin bekledigi govde ve durum korunur.
    if (result.code === "NOT_FOUND") return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (result.code === "FORBIDDEN") return NextResponse.json({ error: "forbidden" }, { status: 403 });
    /* Ham servis METNI gonderilmez; istemci kodu kendi dilinde eslesir. */
    return NextResponse.json({ error: result.code }, { status: 400 });
  }

  // Misafir bildirimi servisin icinde (`notifyGuestOfHandover`).
  return NextResponse.json({
    ok: true,
    refundPending: result.refundPending,
    refundAmount: result.refundAmount,
    // Tezgahta misafirden alinacak gecikme ucreti (0 ise alan yok).
    lateFee: result.lateFee,
  });
}
