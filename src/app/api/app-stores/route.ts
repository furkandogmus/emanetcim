import { NextResponse } from "next/server";
import { getAppStoreFlags } from "@/lib/app-stores";
import { getPricingRulesForStaticRender } from "@/lib/platform-settings";
import { normalizeAppDiscountPct } from "@/lib/app-discount";

/**
 * Hangi magaza yayinda (+ uygulama indirimi) — altbilgi rozetleri ve mobil bant icin.
 * Altbilgi kok layout'ta ve cogu sayfa build aninda (veritabani olmadan) statik
 * uretiliyor; bayrak oraya gomulseydi, ac/kapa bir sonraki deploy'a kadar gorunmezdi.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const [flags, rules] = await Promise.all([getAppStoreFlags(), getPricingRulesForStaticRender()]);
  return NextResponse.json(
    { ...flags, appDiscountPct: normalizeAppDiscountPct(rules.appBookingDiscountPct) },
    { headers: { "Cache-Control": "public, max-age=60, s-maxage=60" } },
  );
}
