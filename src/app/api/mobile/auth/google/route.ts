import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { createRemoteJWKSet, jwtVerify } from "jose";
import prisma from "@/lib/db";
import { signAccessToken, signRefreshToken } from "@/lib/mobile-auth";
import { rateLimit } from "@/lib/rate-limit";
import { isBlockedSignupEmail } from "@/lib/disposable-emails";
import { clientIp } from "@/lib/internal-api-guard";
import { notificationService } from "@/services/NotificationService";
import { analyticsService } from "@/services/AnalyticsService";
import { resolveServerSessionId } from "@/lib/analytics-server";
import logger from "@/lib/logger";
import { toMobileUser } from "@/lib/mobile-dto";
import { recordMobileLegalAcceptance } from "@/services/auth/legal-acceptance";
import { markEmailVerifiedByLogin } from "@/services/auth/verify-email";
import { resolveRequestLocale } from "@/lib/request-locale";

const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

const schema = z.object({ idToken: z.string(), acceptedLegal: z.boolean().optional() });

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });

  /*
    KOVA ANAHTARI IP BASINA (2026-08-31): sabit `mobile_google_auth` anahtari
    TEK bir kovada tum kullanicilari sayiyordu. Dakikada on istek atan biri
    Google ile girisi HERKES icin kapatiyordu.
  */
  const ip = clientIp(req);
  if (!(await rateLimit(`mobile_google_auth:ip:${ip}`, 10, 60_000))) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const iosClientId = process.env.GOOGLE_IOS_CLIENT_ID;
  const androidClientId = process.env.GOOGLE_ANDROID_CLIENT_ID;
  const webClientId = process.env.GOOGLE_CLIENT_ID;
  const allowed = [iosClientId, androidClientId, webClientId].filter(Boolean) as string[];
  // Liste bossa jose `audience` kontrolunu ATLAR: herhangi bir uygulamanin
  // Google token'i kabul edilirdi. Yapilandirma eksigi acik kapi olmasin.
  if (allowed.length === 0) {
    return NextResponse.json({ error: "google_not_configured" }, { status: 503 });
  }

  try {
    const { payload } = await jwtVerify(parsed.data.idToken, GOOGLE_JWKS, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: allowed,
    });

    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
    if (!email || payload.email_verified !== true) {
      return NextResponse.json({ error: "email_not_verified" }, { status: 401 });
    }
    const name = typeof payload.name === "string" ? payload.name : null;
    const picture = typeof payload.picture === "string" ? payload.picture : null;

    let user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      if (isBlockedSignupEmail(email)) return NextResponse.json({ error: "invalid_email" }, { status: 403 });
      user = await prisma.user.create({
        data: { email, name, image: picture, role: "GUEST", emailVerified: new Date() },
      });
      const newUserId = user.id;
      if (parsed.data.acceptedLegal === true) {
        // Giris ekraninda kabul cumlesi gosteriliyor (kodla girisle ayni): kayit yazilamazsa giris dusmez.
        await recordMobileLegalAcceptance(newUserId, ip).catch((err) =>
          logger.error({ err, userId: newUserId }, "mobile_legal_acceptance_failed"),
        );
      }
      void notificationService
        .notifyAdminsForNewUser({
          name: user.name,
          email: user.email,
          phone: user.phone,
          role: "GUEST",
          source: "mobile_google",
        })
        .catch((err) => logger.error({ err, userId: newUserId }, "notify_admins_new_guest_failed"));
      analyticsService.track({
        name: "user_signed_up",
        sessionId: await resolveServerSessionId(newUserId),
        userId: newUserId,
        metadata: { source: "mobile_google", role: "GUEST" },
      });
    }

    if (user.isBanned) {
      return NextResponse.json({ error: "account_banned" }, { status: 403 });
    }
    // `email_verified === true` yukarida zorunlu: adres kanitli, hesapsiz rezervasyonlar baglanir.
    // Kanittan once konmus sifre de duser; hata girisi DUSURUR (sifre dururken token verilmez).
    const proof = await markEmailVerifiedByLogin(user.id, resolveRequestLocale(req.headers.get("accept-language")));
    if (proof.passwordDropped) {
      user = { ...user, passwordHash: null, emailVerified: user.emailVerified ?? new Date(), tokenVersion: proof.tokenVersion ?? user.tokenVersion + 1 };
    }

    const access = await signAccessToken(user.id, user.role, user.tokenVersion);
    const refresh = await signRefreshToken(user.id, user.role, user.tokenVersion);
    return NextResponse.json({
      accessToken: access,
      refreshToken: refresh,
      user: toMobileUser(user),
    });
  } catch {
    return NextResponse.json({ error: "invalid_token" }, { status: 401 });
  }
}
