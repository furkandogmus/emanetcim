/** Mesajlasma hata kodlari ekranda kendi metniyle gorunur; ham kod ya da genel hata degil. */
import { beforeAll, describe, expect, it, jest } from "@jest/globals";

import { ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import i18n from "@/lib/i18n";

jest.mock("expo-secure-store", () => ({}));

const CODES = ["read_only", "blocked", "rate_limited", "too_long", "empty", "feature_disabled", "no_thread", "forbidden", "invalid_reason"];
const LANGS = ["tr", "en", "de", "fr", "ja", "ru", "fa"];

describe("bookingMessages errors", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("tr");
  });

  it.each(CODES)("%s has its own text in every language", (code) => {
    for (const lng of LANGS) expect(i18n.exists(`bookingMessages.errors.${code}`, { lng })).toBe(true);
    const text = errorMessage(new ApiError(409, code), "bookingMessages");
    expect(text).not.toBe(i18n.t("common.genericError"));
    expect(text).not.toContain(code);
    expect(text).not.toContain("{{");
  });

  it("maps the codes the composer surfaces", () => {
    expect(errorMessage(new ApiError(409, "read_only"), "bookingMessages")).toBe("Konuşma kapandı; yeni mesaj gönderilemez.");
    expect(errorMessage(new ApiError(429, "rate_limited"), "bookingMessages")).toMatch(/Çok hızlı/);
    expect(errorMessage(new ApiError(400, "too_long"), "bookingMessages")).toMatch(/2000/);
  });

  it("an unknown code falls back to the generic text", () => {
    expect(errorMessage(new ApiError(400, "weird_code"), "bookingMessages")).toBe(i18n.t("common.genericError"));
  });
});
