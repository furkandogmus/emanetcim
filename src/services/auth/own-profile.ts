import prisma from "@/lib/db";
import { isPrismaUniqueViolation } from "@/lib/prisma-errors";
import { partnerProfileService } from "@/services/PartnerProfileService";
import { readImageDimensions, sniffImageKind } from "@/lib/storage/image-validation";
import { stripJpegMetadata } from "@/lib/storage/jpeg-strip";

/**
 * Kullanicinin kendi ad / telefon / avatar-kaldirma duzenlemesi: mobil
 * `PUT /auth/me` ve web profil sayfasi AYNI govdeyi cagirir.
 *
 * `undefined` alan = dokunma. Telefon ONCE yazilir: is kurali redleri (giris
 * kilidi, cakisma) hicbir sey yazmadan doner, ad yarim kalmaz. Goruntuleme
 * (impersonation) kapisi tasiyicida kalir; bu govde kimin cagirdigini bilmez.
 */
export type UpdateOwnProfileInput = {
  userId: string;
  name?: unknown;
  phone?: unknown;
  removeImage?: boolean;
};

export type UpdateOwnProfileResult =
  | { ok: true }
  | {
      ok: false;
      reason: "invalid_name" | "invalid_phone" | "phone_taken" | "phone_locked" | "no_fields";
    };

export const MAX_PROFILE_NAME_LENGTH = 100;

export async function updateOwnProfile(input: UpdateOwnProfileInput): Promise<UpdateOwnProfileResult> {
  const data: { name?: string; image?: null } = {};

  if (input.name !== undefined) {
    if (
      typeof input.name !== "string" ||
      !input.name.trim() ||
      input.name.trim().length > MAX_PROFILE_NAME_LENGTH
    ) {
      return { ok: false, reason: "invalid_name" };
    }
    data.name = input.name.trim();
  }

  if (input.phone !== undefined && input.phone !== null && typeof input.phone !== "string") {
    return { ok: false, reason: "invalid_phone" };
  }
  const phone = input.phone as string | null | undefined;

  if (input.removeImage) data.image = null;

  if (Object.keys(data).length === 0 && phone === undefined) {
    return { ok: false, reason: "no_fields" };
  }

  try {
    if (phone !== undefined) {
      const result = await partnerProfileService.updatePhone(input.userId, phone);
      if (!result.ok) {
        if (result.reason === "already_registered") return { ok: false, reason: "phone_taken" };
        if (result.reason === "login_phone_locked") return { ok: false, reason: "phone_locked" };
        return { ok: false, reason: "invalid_phone" };
      }
    }
    if (Object.keys(data).length > 0) {
      await prisma.user.update({ where: { id: input.userId }, data });
    }
    return { ok: true };
  } catch (err) {
    // Numara baskasinda kayitliysa bu sunucu hatasi degil, cakismadir.
    if (isPrismaUniqueViolation(err)) return { ok: false, reason: "phone_taken" };
    throw err;
  }
}

/** Avatar `User.image`a data URL olarak yazilir ve her profil isteginde doner; kucuk kalmali. */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
/** Istemci 320 px'e indiriyor (`prepareAvatar`); pay birakilmis ust sinir. */
export const MAX_AVATAR_DIMENSION_PX = 1024;

export type SetOwnAvatarResult =
  | { ok: true; image: string }
  | { ok: false; reason: "empty" | "too_large" | "unsupported_type" | "dimensions_too_large" };

/**
 * Kullanicinin kendi avatari. Tur ISTEMCININ `Content-Type`indan degil ilk
 * baytlardan okunur; yalniz JPEG (istemci her zaman JPEG'e cevirir) ve EXIF/GPS
 * sunucuda silinir (`BagPhotoService` ile ayni yol). Eskiden uc istemcinin
 * bildirdigi turu `data:` onekine yaziyor, baytlara hic bakmiyordu.
 */
export async function setOwnAvatar(userId: string, bytes: Uint8Array): Promise<SetOwnAvatarResult> {
  if (bytes.length === 0) return { ok: false, reason: "empty" };
  if (bytes.length > MAX_AVATAR_BYTES) return { ok: false, reason: "too_large" };
  if (sniffImageKind(bytes) !== "jpeg") return { ok: false, reason: "unsupported_type" };
  const dims = readImageDimensions(bytes, "jpeg");
  if (!dims || dims.width <= 0 || dims.height <= 0) return { ok: false, reason: "unsupported_type" };
  if (dims.width > MAX_AVATAR_DIMENSION_PX || dims.height > MAX_AVATAR_DIMENSION_PX) {
    return { ok: false, reason: "dimensions_too_large" };
  }
  const body = stripJpegMetadata(bytes);
  if (!body) return { ok: false, reason: "unsupported_type" };

  const image = `data:image/jpeg;base64,${Buffer.from(body).toString("base64")}`;
  await prisma.user.update({ where: { id: userId }, data: { image } });
  return { ok: true, image };
}
