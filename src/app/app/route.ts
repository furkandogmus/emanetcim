import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { APP_LOCALES } from "@/i18n/locales";
import { isRateLimited } from "@/lib/internal-api-guard";
import { resolveRequestLocale } from "@/lib/request-locale";
import {
  decideAppLink,
  parseAppStoreTarget,
  detectAppPlatform,
  getAppStoreFlags,
  isBotUserAgent,
  normalizeAppLinkSource,
} from "@/lib/app-stores";
import { recordAppLinkHit } from "@/services/AppLinkService";
import { bookingSourceService } from "@/services/BookingSourceService";
import {
  POSTER_COOKIE,
  POSTER_COOKIE_MAX_AGE_S,
  posterShopIdFromAppLinkSource,
  signPosterAttribution,
} from "@/lib/booking-source";

/**
 * Akilli indirme bagi: afis QR'i, e-posta ve site rozetleri buraya gelir.
 * Platformun magazasi yayindaysa 302 ile magazaya, degilse dilli acilis
 * sayfasina (`/<dil>/app`). Proxy bu yolu next-intl'e sokmaz (`proxy.ts`).
 *
 * Hicbir kosulda hata donmez: kayit ve hiz siniri yalnizca olcumu etkiler.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const ua = req.headers.get("user-agent");
  const platform = detectAppPlatform(ua);
  const sp = req.nextUrl.searchParams;
  const source = normalizeAppLinkSource(sp.get("kaynak"), sp.get("utm_source"));

  const decision = decideAppLink(platform, await getAppStoreFlags(), parseAppStoreTarget(sp.get("magaza")));

  if (!isBotUserAgent(ua) && !(await isRateLimited(req, "app-link", 20, 60_000).catch(() => true))) {
    await recordAppLinkHit({ source, platform, outcome: decision.outcome });
  }

  const posterShopId = posterShopIdFromAppLinkSource(source);
  /*
    Magaza yayinda degilse afisi okutan gezgin genel acilis sayfasi yerine o dukkanin
    rezervasyon sayfasina iner (afis tezgahta asili; Bounce'un dukkan QR'i gibi). Dukkan
    yoksa / pasifse eski davranis.
  */
  const posterLanding =
    decision.outcome === "landing" && posterShopId
      ? await bookingSourceService.resolvePosterShop(posterShopId)
      : null;
  let location: string;
  if (decision.outcome === "redirect") {
    location = decision.url;
  } else {
    const path = posterLanding ? `/${pickLocale(req)}/shop/${posterLanding}` : `/${pickLocale(req)}/app`;
    location = source !== "direct" ? `${path}?${new URLSearchParams({ kaynak: source })}` : path;
  }

  // Goreli Location: konteynerde `req.nextUrl.origin` ic bind adresidir (https://0.0.0.0:3000).
  const res = new NextResponse(null, { status: 302, headers: { Location: location } });
  // Karar UA'ya ve bayraga bagli: ara bellek (nginx/CDN) bir kullanicinin kararini digerine vermesin.
  res.headers.set("Cache-Control", "private, no-store");
  res.headers.set("X-Robots-Tag", "noindex");
  /*
    Afis atfi (son dokunus, 30 dk): ayni tarayicida baslayan web rezervasyonu `poster`
    sayilir. Imzali; dukkanin varligina rezervasyon aninda bakilir. Magazaya giden
    ziyaretcide cerez uygulamaya tasinamaz (ertelenmis derin baglanti native SDK ister).
  */
  if (posterShopId && !isBotUserAgent(ua)) {
    res.cookies.set(POSTER_COOKIE, signPosterAttribution(posterShopId), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: POSTER_COOKIE_MAX_AGE_S,
    });
  }
  return res;
}

function pickLocale(req: NextRequest): string {
  const cookie = req.cookies.get("NEXT_LOCALE")?.value;
  if (cookie && (APP_LOCALES as readonly string[]).includes(cookie)) return cookie;
  return resolveRequestLocale(req.headers.get("accept-language"));
}
