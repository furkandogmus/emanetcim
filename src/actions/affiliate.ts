"use server";

import { assertAdmin, actionSession } from "@/lib/action-auth";
import { getClientIp, getClientIpOrNull } from "@/lib/client-ip";
import { revalidatePathAllLocales } from "@/lib/revalidate-locales";
import logger from "@/lib/logger";
import {
  adminCreateAffiliate,
  adminMarkCommissionsPaid,
  adminUpdateAffiliate,
  affiliateService,
} from "@/services/AffiliateService";

/** Yonetici: yeni araci. Govde `adminCreateAffiliate`da (mobil uc da onu cagirir). */
export async function createAffiliateAction(data: unknown) {
  const actor = await assertAdmin();
  const result = await adminCreateAffiliate(actor, data, { ip: await getClientIpOrNull() });
  if (!result.ok) return { success: false as const, error: result.reason };
  revalidatePathAllLocales("/admin/affiliates");
  return { success: true as const, code: result.code };
}

/** Yonetici: duzenleme ve onay (durum `active`). */
export async function updateAffiliateAction(id: string, data: unknown) {
  const actor = await assertAdmin();
  const result = await adminUpdateAffiliate(actor, id, data, { ip: await getClientIpOrNull() });
  if (!result.ok) return { success: false as const, error: result.reason };
  revalidatePathAllLocales("/admin/affiliates");
  return { success: true as const };
}

/** Yonetici: bir ayin odenmemis komisyonlarini odendi isaretle. */
export async function markAffiliateCommissionsPaidAction(input: unknown) {
  const actor = await assertAdmin();
  const result = await adminMarkCommissionsPaid(actor, input, { ip: await getClientIpOrNull() });
  if (!result.ok) return { success: false as const, error: result.reason };
  revalidatePathAllLocales("/admin/affiliates");
  return { success: true as const, count: result.count, total: result.total };
}

export type AffiliateApplyState =
  | { status: "idle" }
  | { status: "success" }
  | { status: "error"; error: "Errors.invalidInput" | "Errors.tooManyRequests" | "Errors.generic" | "Errors.affiliateAlreadyApplied" };

/** Herkese acik "Araci ol" formu. Giris gerekmez; girisliyse hesap baglanir. */
export async function applyAffiliateAction(_prev: AffiliateApplyState, formData: FormData): Promise<AffiliateApplyState> {
  // Bal kupu: dolduran bottur, basari gibi gorunur.
  if (String(formData.get("website") ?? "").length > 0) return { status: "success" };
  const session = await actionSession();
  try {
    const result = await affiliateService.apply(
      {
        displayName: formData.get("displayName") ?? "",
        type: formData.get("type") ?? "",
        contactEmail: formData.get("contactEmail") ?? undefined,
        contactPhone: formData.get("contactPhone") ?? undefined,
        applicationNote: formData.get("applicationNote") ?? undefined,
      },
      { userId: session?.user?.id ?? null, ip: await getClientIp() },
    );
    if (!result.ok) {
      return {
        status: "error",
        error:
          result.reason === "rate_limited"
            ? "Errors.tooManyRequests"
            : result.reason === "already_applied"
              ? "Errors.affiliateAlreadyApplied"
              : "Errors.invalidInput",
      };
    }
    return { status: "success" };
  } catch (err) {
    logger.error({ err }, "affiliate_apply_failed");
    return { status: "error", error: "Errors.generic" };
  }
}
