import { NextResponse } from "next/server";
import { isBlockedSignupEmail } from "@/lib/disposable-emails";
import type { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/db";
import type { User } from "@prisma/client";
import { signAccessToken, signRefreshToken } from "@/lib/mobile-auth";
import { normalizeTrGsm10 } from "@/lib/netgsm";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/internal-api-guard";
import { notificationService } from "@/services/NotificationService";
import { analyticsService } from "@/services/AnalyticsService";
import { resolveServerSessionId } from "@/lib/analytics-server";
import logger from "@/lib/logger";
import { toMobileUser } from "@/lib/mobile-dto";
import { markEmailVerifiedByLogin } from "@/services/auth/verify-email";
import { resolveRequestLocale } from "@/lib/request-locale";
import { recordMobileLegalAcceptance } from "@/services/auth/legal-acceptance";
import { smsLoginEnabled } from "@/lib/sms-login";
import { findUserByMobileIdentity, verifyMobileLoginCode } from "@/services/auth/mobile-login-code";

const schema = z.union([
  z.object({
    email: z.string().email(),
    code: z.string().length(6),
    acceptedLegal: z.boolean().optional(),
  }),
  z.object({ phone: z.string().min(10), code: z.string().length(6) }),
  z.object({ email: z.string().email(), password: z.string().min(1) }),
  z.object({ phone: z.string().min(10), password: z.string().min(1) }),
]);

type AuthRequestBody = {
  email?: string;
  phone?: string;
  code?: string;
  password?: string;
  acceptedLegal?: boolean;
};

export async function POST(req: NextRequest) {
  /*
    IP KOVASI (2026-08-31). Asagidaki kovalar KIMLIK basinaydi: bir hesaba 15
    dakikada bes deneme. Bu, tek hesabi zorlamayi engelliyor ama SIFRE
    SERPMESINI (password spraying) hic engellemiyordu: saldirgan binlerce
    farkli e-postayi ayni tek sifreyle deneyince her istek AYRI kovaya
    dusuyordu ve toplam bir sinir yoktu. Depo acik kaynak oldugu icin uc
    adresleri ve govde semasi zaten herkese acik; sinirlamayi kodun gizliligi
    tasiyamaz.

    Iki kova birlikte: kimlik basina (tek hesabi zorlama) + IP basina (cok
    hesaba serpme).
  */
  const ip = clientIp(req);
  if (!(await rateLimit(`mobile_session:ip:${ip}`, 30, 15 * 60_000))) {
    return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
  }

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }

  const data = parsed.data as AuthRequestBody;
  const isEmail = "email" in data;
  const rawIdentity = isEmail ? data.email : data.phone;
  const normalizedIdentity = isEmail ? rawIdentity!.toLowerCase() : normalizeTrGsm10(rawIdentity!);

  if (!normalizedIdentity) {
    return NextResponse.json({ error: "invalid_format" }, { status: 400 });
  }

  const { code, password } = data;
  // SMS yok: telefonla kod dogrulamasi kapali (bkz. `lib/sms-login.ts`).
  if (code && !isEmail && !smsLoginEnabled()) {
    return NextResponse.json({ error: "sms_unavailable" }, { status: 400 });
  }

  let user: User | null = null;

  if (code) {
    if (!(await rateLimit(`mobile_otp_verify:${normalizedIdentity}`, 5, 15 * 60_000))) {
      return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
    }

    /*
      Bot kalibi / gecici domain: yeni hesap acilmayacaksa kodu TUKETMEDEN
      reddet (eskiden once kod siliniyor, sonra 403 donuyordu).
    */
    if (isEmail && isBlockedSignupEmail(normalizedIdentity)) {
      const existing = await prisma.user.findUnique({
        where: { email: normalizedIdentity },
        select: { id: true },
      });
      if (!existing) {
        return NextResponse.json({ error: "invalid_email" }, { status: 403 });
      }
    }

    // Tek aktif kod, kod basina ve kimlik basina deneme siniri: `mobile-login-code.ts`.
    const verified = await verifyMobileLoginCode(normalizedIdentity, isEmail ? "email" : "phone", code, ip);
    if (!verified.ok) {
      if (verified.code === "TOO_MANY_ATTEMPTS") {
        return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
      }
      if (verified.code === "ADMIN_OTP_DISABLED") {
        // Yalnizca dogru kodla ulasilir: rol bilgisi kodu bilmeyene sizmaz.
        return NextResponse.json({ error: "password_login_required" }, { status: 403 });
      }
      return NextResponse.json({ error: "invalid_code" }, { status: 401 });
    }
    user = verified.user;

    if (!user) {
      // Kodla kayit da ayni kurala tabi: bot kalibi ve gecici domain yeni hesap acamaz.
      if (isEmail && isBlockedSignupEmail(normalizedIdentity)) {
        return NextResponse.json({ error: "invalid_email" }, { status: 403 });
      }
      user = await prisma.user.create({
        data: {
          email: isEmail ? normalizedIdentity : null,
          // Kodla giris e-postanin sahibini kanitlar (bkz. `markEmailVerifiedByCode`).
          emailVerified: isEmail ? new Date() : null,
          phone: !isEmail ? normalizedIdentity : null,
          role: "GUEST",
          // E-posta yerel kismi ad degildir: esnaf listesinde "Misafir" yazilir.
          name: isEmail ? null : `User ${normalizedIdentity.slice(-4)}`,
        },
      });
      const newUserId = user.id;
      if (data.acceptedLegal === true) {
        // Kabul kaydi yazilamazsa giris dusmez: hesap ve kod zaten tuketildi, yeniden
        // denemede kullanici "var" sayilir ve kayit hic yazilmazdi.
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
          source: "mobile_otp",
        })
        .catch((err) => logger.error({ err, userId: newUserId }, "notify_admins_new_guest_failed"));
      analyticsService.track({
        name: "user_signed_up",
        sessionId: await resolveServerSessionId(newUserId),
        userId: newUserId,
        metadata: { source: "mobile_otp", role: "GUEST" },
      });
    }
    // Her kodla giriste: dogrulanmis hesapta da hesapsiz rezervasyonlar baglanir.
    // Kanittan once konmus sifre de duser; token yeni `tokenVersion` ile imzalanir.
    if (isEmail) {
      const proof = await markEmailVerifiedByLogin(user.id, resolveRequestLocale(req.headers.get("accept-language")));
      if (proof.passwordDropped) {
        user = { ...user, passwordHash: null, emailVerified: user.emailVerified ?? new Date(), tokenVersion: proof.tokenVersion ?? user.tokenVersion + 1 };
      }
    }
  } else if (password) {
    /*
      Kimlik + IP: kimligin telefonu/e-postasini bilen biri baska IP'den hesabi
      kilitleyemez. Yalniz-kimlik kovasi (yuksek) dagitik denemeye karsi yedek.
    */
    if (
      !(await rateLimit(`mobile_pwd:${normalizedIdentity}:${ip}`, 5, 15 * 60_000)) ||
      !(await rateLimit(`mobile_pwd:${normalizedIdentity}`, 40, 15 * 60_000))
    ) {
      return NextResponse.json({ error: "too_many_attempts" }, { status: 429 });
    }

    user = await findUserByMobileIdentity(normalizedIdentity, isEmail ? "email" : "phone");

    if (!user || !user.passwordHash) {
      return NextResponse.json({ error: "invalid_credentials" }, { status: 401 });
    }

    const { verifyPassword } = await import("@/lib/auth-password");
    const isValid = await verifyPassword(password, user.passwordHash);
    if (!isValid) {
      return NextResponse.json({ error: "invalid_credentials" }, { status: 401 });
    }
  } else {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }

  // Diger tum token-uretme uclariyla (apple/google/refresh) AYNI kontrol —
  // burada eksikti (2026-09-10'da bulundu).
  if (user.isBanned) {
    return NextResponse.json({ error: "account_banned" }, { status: 403 });
  }

  const access = await signAccessToken(user.id, user.role, user.tokenVersion);
  const refresh = await signRefreshToken(user.id, user.role, user.tokenVersion);

  return NextResponse.json({
    accessToken: access,
    refreshToken: refresh,
    user: toMobileUser(user),
  });
}
