/** D9: fr/ja uygulama dili, cihaz dili secimi ve site/e-posta eslemesi. */
import { describe, expect, it } from "@jest/globals";
import i18n from "../i18n";
import { APP_LANGUAGES, deviceLanguage, languageInfo } from "../languages";

describe("deviceLanguage", () => {
  it("Fransizca ve Japonca telefon kendi dilinde acilir", () => {
    expect(deviceLanguage(["fr"])).toBe("fr");
    expect(deviceLanguage(["ja"])).toBe("ja");
  });

  it("ilk desteklenen tercihi alir, desteklenmeyeni atlar", () => {
    expect(deviceLanguage(["es", "fr", "en"])).toBe("fr");
    expect(deviceLanguage(["ko", null, "JA"])).toBe("ja");
  });

  it("hic desteklenen yoksa Ingilizce", () => {
    expect(deviceLanguage(["es", "it"])).toBe("en");
    expect(deviceLanguage([])).toBe("en");
  });
});

describe("languageInfo", () => {
  it("fr/ja site ve e-posta icin kendi dilini kullanir", () => {
    expect(languageInfo("fr")).toMatchObject({ intl: "fr-FR", site: "fr", label: "Français" });
    expect(languageInfo("ja")).toMatchObject({ intl: "ja-JP", site: "ja", label: "日本語" });
  });

  it("her uygulama dilinin cevirisi yuklu", () => {
    for (const { value } of APP_LANGUAGES) expect(i18n.hasResourceBundle(value, "translation")).toBe(true);
  });
});

describe("fr/ja cogul", () => {
  it("Fransizca 0 ve 1 tekil, Japonca tek bicim", () => {
    const fr = i18n.getFixedT("fr");
    const ja = i18n.getFixedT("ja");
    expect(fr("common.day", { count: 1 })).not.toEqual(fr("common.day", { count: 2 }));
    expect(fr("common.day", { count: 0 })).toEqual(fr("common.day", { count: 1 }).replace("1", "0"));
    expect(ja("common.day", { count: 3 })).toContain("3");
  });
});

describe("fa", () => {
  it("Farsca telefon Farsca acilir; site ve tarih fa", () => {
    expect(deviceLanguage(["fa"])).toBe("fa");
    expect(languageInfo("fa")).toMatchObject({ site: "fa", label: "فارسی" });
  });

  it("cogul one/other ve sayi metinde", () => {
    const fa = i18n.getFixedT("fa");
    expect(fa("common.day", { count: 3 })).toContain("3");
    expect(fa("common.day", { count: 3 })).not.toContain("common.day");
  });
});

describe("fa tarih ve sayi", () => {
  it("Gregoryen takvim ve Latin rakam; Hicri-i Semsi degil", () => {
    const intl = languageInfo("fa").intl;
    const s = new Intl.DateTimeFormat(intl, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(
      new Date("2026-11-24T12:00:00Z"),
    );
    expect(s).toContain("2026");
    expect(s).toContain("24");
    expect(s).not.toMatch(/[۰-۹]/);
    expect(new Intl.NumberFormat(intl).format(1234)).toMatch(/1.?234/);
  });

  it("fa.json yalniz Latin rakam tasir", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    expect(JSON.stringify(require("@/locales/fa.json"))).not.toMatch(/[۰-۹٠-٩]/);
  });
});

describe("ar", () => {
  it("Arapca telefon Arapca acilir; site ve e-posta ar", () => {
    expect(deviceLanguage(["ar"])).toBe("ar");
    expect(deviceLanguage(["es", "ar", "en"])).toBe("ar");
    expect(languageInfo("ar")).toMatchObject({ site: "ar", label: "العربية" });
  });

  it("alti cogul bicimi de cevrili ve sayi metinde", () => {
    const ar = i18n.getFixedT("ar");
    // 0 zero, 1 one, 2 two, 3 few, 11 many, 100 other
    const forms = [0, 1, 2, 3, 11, 100].map((count) => ar("common.day", { count }));
    for (const f of forms) expect(f).not.toContain("common.day");
    expect(new Set(forms).size).toBeGreaterThanOrEqual(4);
    expect(ar("common.day", { count: 3 })).toContain("3");
    expect(ar("common.day", { count: 11 })).toContain("11");
  });
});

describe("ar tarih ve sayi", () => {
  it("Gregoryen takvim ve Latin rakam; Hicri ve Arap-Hint rakam degil", () => {
    const intl = languageInfo("ar").intl;
    const s = new Intl.DateTimeFormat(intl, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(
      new Date("2026-11-24T12:00:00Z"),
    );
    expect(s).toContain("2026");
    expect(s).toContain("24");
    expect(s).not.toMatch(/[٠-٩]/);
    expect(new Intl.NumberFormat(intl).format(1234)).toMatch(/1.?234/);
  });

  it("ar.json yalniz Latin rakam tasir", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    expect(JSON.stringify(require("@/locales/ar.json"))).not.toMatch(/[۰-۹٠-٩]/);
  });
});
