import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireMobileUser } from "@/lib/mobile-auth";
import { bookingService } from "@/services/BookingService";
import { parseCheckInSeals } from "@/lib/seal-payload";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireMobileUser(req);
  if ("error" in auth) return auth.error;


  const { id } = await params;

  /**
   * Mühür gövdesi DOĞRULANIR — eskiden `body` olduğu gibi servise geçiyordu.
   *
   * `if (body?.sealAssignments) sealPayload = body` doğruluk sınaması bile
   * değildi: dizi olmayan bir değer (`"x"`) testi geçiyor, `.length` 1 dönüyor
   * ve valizle mühür sayısı "eşleşmiş" sayılıyordu. `bagSize` sütunu düz
   * `String`, `bagIndex` sınırsız — veritabanı hiçbirini engellemiyor. Web
   * tarafıyla aynı şema kullanılır ki iki uç farklı şeyi kabul etmesin.
   */
  let rawSeals: unknown;
  // Saat disi onay yalnizca kesin `true`; kimin kullanabilecegine servis karar verir.
  let outsideHours = false;
  let overCapacity = false;
  try {
    const body = await req.json();
    if (body && typeof body === "object" && "sealAssignments" in body) {
      rawSeals = body;
    }
    outsideHours = Boolean(body && typeof body === "object" && body.outsideHours === true);
    // "Kapasite dolu, yine de teslim al" onayi; ayni kesin `true` kurali.
    overCapacity = Boolean(body && typeof body === "object" && body.overCapacity === true);
  } catch {
    // Gövde yok veya JSON değil — mühürsüz check-in denemesi.
  }

  const parsedSeals = parseCheckInSeals(rawSeals);
  if (!parsedSeals.ok) {
    return NextResponse.json(
      { error: "SEAL_INVALID", message: "Mühür bilgisi geçersiz." },
      { status: 400 },
    );
  }
  const sealPayload = parsedSeals.value;

  // Aktör: dükkanda tahsilat modunda check-in "parayı aldım" beyanıdır (P1-9).
  /*
    Yonetici "esnaf olarak goruntule" oturumunda da yazabilir (urun karari), ama
    defter dugmeye kimin bastigini bilmeli: `impersonatedBy` olay satirina gider.
  */
  const result = await bookingService.checkIn(
    id,
    sealPayload,
    {
      id: auth.user.id,
      role: auth.user.role,
      impersonatedBy: auth.user.impersonatedBy ?? null,
    },
    { outsideHours, overCapacity },
  );

  if (!result.ok) {
    // Yetki ve varlik servisten gelir; eski istemcinin bekledigi govde ve durum korunur.
    if (result.code === "NOT_FOUND") return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (result.code === "FORBIDDEN") return NextResponse.json({ error: "forbidden" }, { status: 403 });
    /* Ham servis METNI gonderilmez; istemci kodu kendi dilinde eslesir. */
    return NextResponse.json({ error: result.code }, { status: 400 });
  }

  // Misafir bildirimi servisin icinde (`notifyGuestOfHandover`).
  return NextResponse.json({ ok: true });
}
