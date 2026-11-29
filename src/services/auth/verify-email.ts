/**
 * E-posta doğrulama token'ının tüketilmesi.
 *
 * NEDEN AYRI BİR MODÜL (2026-08-25'te ölçüldü): bu kural **iki kez** yazılmıştı —
 * `src/app/[locale]/auth/verify-email/page.tsx` ve
 * `src/app/api/mobile/auth/verify-email/route.ts`. Otuz beş satır, kelimesi
 * kelimesine aynı: token bul → süresi geçti mi → kullanıcı bul → transaction.
 *
 * Henüz ayrışmamışlardı, ama bu tesadüf: aynı kuralı iki yere yazan diğer
 * çiftlerin **hepsi** ayrışmıştı (mobil "reddet" iadeyi atlıyordu, mobil "teslim
 * aldım" mühür atamıyordu, alıcı e-posta alanı iki tarafta farklıydı). Kimlik
 * doğrulama, ayrışmasını en pahalıya ödeyeceğimiz yer.
 *
 * İkisi de `console.error` kullanıyordu; proje yapılandırılmış `logger` istiyor
 * (`rules/observability`: yapılandırılmamış metin log yok).
 */
import prisma from "@/lib/db";
import logger from "@/lib/logger";
import { sendPasswordRemovedNotice } from "@/lib/mail";
import { linkGuestBookingsToVerifiedUser } from "@/services/booking/guest-link";

/**
 * Bulunamayan, suresi dolan ve hesabi olmayan token TEK kod (`INVALID_TOKEN`).
 * Ayri kodlar bir kahin (oracle) idi: `VerificationToken` baska akislarin
 * satirlarini da tutar ve "hesap yok" yaniti, baska turden bir token'in CANLI
 * oldugunu soyluyordu (2026-11-24 guvenlik incelemesi).
 */
export type VerifyEmailErrorCode = "INVALID_TOKEN" | "UNKNOWN";

/** Dogrulama satirinin kimligi ham e-postadir; onekli (`mobile:`, `password-reset:`) satirlar degil. */
function isEmailVerificationIdentifier(identifier: string): boolean {
  return identifier.includes("@") && !identifier.includes(":");
}

export type VerifyEmailResult =
  | { ok: true; email: string }
  | { ok: false; code: VerifyEmailErrorCode };

/**
 * Token'ı tüketir: kullanıcıyı doğrulanmış yapar ve token'ı SİLER.
 *
 * İkisi TEK transaction'da. Ayrılırlarsa ya token tüketilmeden hesap doğrulanır
 * (aynı bağlantı tekrar kullanılabilir) ya da token silinip hesap doğrulanmaz
 * (kullanıcı kilitlenir ve yeni bağlantı istemek zorunda kalır).
 *
 * `email` alanı da yazılır: kullanıcı e-postasını DEĞİŞTİRDİĞİNDE doğrulama
 * bağlantısı yeni adrese gider ve onay, adresi de taşır.
 */
export async function verifyEmailToken(
  token: string | null | undefined,
): Promise<VerifyEmailResult> {
  const value = token?.trim();
  if (!value) return { ok: false, code: "INVALID_TOKEN" };

  try {
    const existingToken = await prisma.verificationToken.findUnique({
      where: { token: value },
    });
    if (!existingToken || !isEmailVerificationIdentifier(existingToken.identifier)) {
      return { ok: false, code: "INVALID_TOKEN" };
    }
    if (new Date(existingToken.expires) < new Date()) return { ok: false, code: "INVALID_TOKEN" };

    const existingUser = await prisma.user.findUnique({
      where: { email: existingToken.identifier },
    });
    if (!existingUser) return { ok: false, code: "INVALID_TOKEN" };

    await prisma.$transaction([
      prisma.user.update({
        where: { id: existingUser.id },
        data: { emailVerified: new Date(), email: existingToken.identifier },
      }),
      prisma.verificationToken.delete({ where: { token: value } }),
    ]);

    // Adres kanitlandi: ayni e-postayla yapilmis hesapsiz rezervasyonlar baglanir.
    await linkGuestBookingsToVerifiedUser(existingUser.id);
    return { ok: true, email: existingToken.identifier };
  } catch (err) {
    logger.error({ err }, "verify_email_token_failed");
    return { ok: false, code: "UNKNOWN" };
  }
}

/**
 * E-postaya gelen kodla giris, adresin sahibi oldugunu kanitlar: kodu alan kisi
 * o kutuya erisiyor. Mobil OTP girisi bunu hic isaretlemiyordu; kodla giren her
 * misafir "dogrulanmamis" kaliyordu (2026-10-18). Yalnizca bos alani doldurur.
 *
 * Zaten dogrulanmis hesapta da cagrilir: aradaki hesapsiz rezervasyonlar baglanir.
 */
export async function markEmailVerifiedByCode(userId: string): Promise<void> {
  await prisma.user.updateMany({
    where: { id: userId, emailVerified: null },
    data: { emailVerified: new Date() },
  });
  await linkGuestBookingsToVerifiedUser(userId);
}

export type LoginProofResult = {
  /** Kanitsiz konmus sifre silindi mi. */
  passwordDropped: boolean;
  /** Sifre silindiyse yeni `tokenVersion`; cagiran token'i bununla imzalar. */
  tokenVersion?: number;
};

/**
 * GIRISLE gelen ilk e-posta kaniti (mobil kod, Google, Apple): `markEmailVerifiedByCode`
 * + kanittan ONCE konmus sifrenin dusurulmesi.
 *
 * NEDEN (2026-11-28 guvenlik taramasi): `registerGuestAction` e-posta kaniti
 * istemeden sifreli hesap aciyor. Baskasinin adresiyle hesap acan biri, adresin
 * sahibi sonradan mobilden kodla / Google / Apple ile girdiginde AYNI hesapta
 * kaliyordu: giris hesabi "dogrulanmis" yapiyor, hesapsiz rezervasyonlari (QR
 * dahil) bagliyor, ama hesabi acanin sifresi gecerli kalmaya devam ediyordu.
 *
 * Kural: `emailVerified` BOSKEN konmus sifreyi adresin sahibi koymamis olabilir.
 * Sahiplik ilk kez kanitlandiginda o sifre silinir ve `tokenVersion` artar (acik
 * web/mobil oturumlar duser). Gercek sahip sifresini "sifremi unuttum" ya da
 * profilden yeniden koyar; silme ona e-postayla bildirilir.
 *
 * KABUL EDILEN ARTIK RISK: `verifyEmailToken` (baglantiya tiklama) sifreyi SILMEZ.
 * Istemedigi bir "hesabinizi dogrulayin" e-postasina tiklayan kisi, hesabi acanin
 * sifresini gecerli birakir. Baglanti, sifreyi koyan kisinin kendi kayit akisinin
 * parcasi oldugu icin orada silmek gercek kullaniciyi her kayitta sifresiz birakirdi.
 *
 * Sifre sifirlama BUNU CAGIRMAZ: orada sifreyi kaniti getiren kisi koyuyor.
 * Tek `updateMany`: kosul ve yazma atomik, es zamanli iki giris iki kez artirmaz.
 */
export async function markEmailVerifiedByLogin(userId: string, locale: string = "tr"): Promise<LoginProofResult> {
  const dropped = await prisma.user.updateMany({
    where: { id: userId, emailVerified: null, passwordHash: { not: null } },
    data: { emailVerified: new Date(), passwordHash: null, tokenVersion: { increment: 1 } },
  });
  let result: LoginProofResult = { passwordDropped: false };
  if (dropped.count > 0) {
    const fresh = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true, email: true } });
    result = { passwordDropped: true, tokenVersion: fresh?.tokenVersion };
    logger.warn({ userId }, "unverified_password_dropped_on_first_login_proof");
    // Sessiz silme yok: sifreyi kendi koymus gercek sahip web'de neden giremedigini bilmeli.
    // `sendPasswordRemovedNotice` firlatmaz ve zaman asimli; beklenir ki surec dusse de gitmis olsun.
    if (fresh?.email) await sendPasswordRemovedNotice(fresh.email, locale);
  }
  await markEmailVerifiedByCode(userId);
  return result;
}
