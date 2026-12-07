import { describe, expect, it } from "@jest/globals";
import ar from "@/locales/ar.json";
import en from "@/locales/en.json";

type Tree = { [k: string]: string | string[] | Tree };
const flat = (o: Tree, p = ""): Record<string, string | string[]> =>
  Object.entries(o).reduce<Record<string, string | string[]>>((acc, [k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(acc, flat(v, `${p}${k}.`));
    else acc[`${p}${k}`] = v;
    return acc;
  }, {});
const vars = (s: string | string[]) =>
  [...new Set([...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]))].sort();
const SUFFIX = /_(zero|one|two|few|many|other)$/;
const base = (k: string) => k.replace(SUFFIX, "");
// Arapca CLDR'de alti cogul bicimi var; en'in one/other'i yetmez, eksik bicim Ingilizceye duser.
const AR_FORMS = ["zero", "one", "two", "few", "many", "other"];

describe("ar.json", () => {
  const E = flat(en as Tree);
  const A = flat(ar as Tree);
  const plural = new Set(Object.keys(E).filter((k) => SUFFIX.test(k)).map(base));
  const expected = Object.keys(E)
    .flatMap((k) => (SUFFIX.test(k) ? AR_FORMS.map((f) => `${base(k)}_${f}`) : [k]))
    .filter((k, i, all) => all.indexOf(k) === i)
    .sort();

  it("en.json anahtarlarini tasir; cogullarda alti Arapca bicim", () => {
    expect(Object.keys(A).sort()).toEqual(expected);
  });

  it("her ceviri ayni {{degisken}}leri tasir ve bos degildir", () => {
    for (const [k, v] of Object.entries(A)) {
      const b = base(k);
      const source = E[k] ?? E[`${b}_other`];
      let want = vars(source);
      let got = vars(v);
      // "يوم واحد", "يومان": zero/one/two sayiyi sozcukle soyleyebilir.
      if (plural.has(b) && /_(zero|one|two)$/.test(k)) {
        want = want.filter((x) => x !== "count");
        got = got.filter((x) => x !== "count");
      }
      expect([k, got]).toEqual([k, want]);
      expect(String(v).trim()).not.toBe("");
    }
  });
});
