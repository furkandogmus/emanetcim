/**
 * Hizmet vermedigimiz ulkelerdeki sehir yazilarinin slug listesini uretir:
 * `src/lib/blog-noindex-slugs.generated.ts`. Sehir sayfalarindaki "yalniz TR
 * indekslenir" kurali (`isStorageCityIndexed`) blogda da gecerli olsun diye.
 *
 * Slug onekinden tahmin edilemez (`abu-dabi` -> `abu-dhabi-...`); ulke
 * `prelaunch-points.ts`ten, sehir `content/blog/cities/*.ts` `cityKey`inden gelir.
 *
 *   npx tsx scripts/blog-noindex-slugs.ts          # dosyayi yazar
 *   npx tsx scripts/blog-noindex-slugs.ts --check  # fark varsa cikis 1
 */

import fs from "node:fs";
import path from "node:path";
import { readPrelaunchCities } from "./prelaunch-city-index";
import type { CityBlogEntry } from "../content/blog/types";

const ROOT = process.cwd();
const CITIES_DIR = path.join(ROOT, "content/blog/cities");
export const GENERATED_PATH = path.join(ROOT, "src/lib/blog-noindex-slugs.generated.ts");

/** Hizmet verdigimiz ulkeler; `isStorageCityIndexed` ile ayni. */
const SERVED_COUNTRIES = new Set(["TR"]);

export async function computeNoindexBlogSlugs(): Promise<string[]> {
  const countryByKey = new Map(readPrelaunchCities().map((c) => [c.key, c.country]));
  const slugs: string[] = [];
  for (const f of fs.readdirSync(CITIES_DIR).filter((x) => x.endsWith(".ts")).sort()) {
    const { entry } = (await import(path.join(CITIES_DIR, f))) as { entry?: CityBlogEntry };
    if (!entry) throw new Error(`${f}: \`export const entry\` yok`);
    const country = countryByKey.get(entry.cityKey);
    // Bilinmeyen ulke sessizce indekse girmesin: prelaunch listesinde olmayan sehir hata.
    if (!country) throw new Error(`${f}: cityKey "${entry.cityKey}" prelaunch-points.ts icinde yok`);
    if (!SERVED_COUNTRIES.has(country)) slugs.push(...entry.posts.map((p) => p.slug));
  }
  return slugs.sort();
}

export function renderGenerated(slugs: string[]): string {
  return [
    "// URETILMIS DOSYA -- elle duzenleme. Kaynak: scripts/blog-noindex-slugs.ts",
    "// Hizmet verilmeyen ulkelerdeki sehir yazilari: noindex + site haritasi disi.",
    "export const NOINDEX_BLOG_SLUGS: readonly string[] = [",
    ...slugs.map((s) => `  ${JSON.stringify(s)},`),
    "];",
    "",
  ].join("\n");
}

async function main() {
  const expected = renderGenerated(await computeNoindexBlogSlugs());
  const current = fs.existsSync(GENERATED_PATH) ? fs.readFileSync(GENERATED_PATH, "utf8") : "";
  if (process.argv.includes("--check")) {
    if (current !== expected) {
      console.error("blog-noindex-slugs.generated.ts guncel degil: npx tsx scripts/blog-noindex-slugs.ts");
      process.exitCode = 1;
    }
    return;
  }
  fs.writeFileSync(GENERATED_PATH, expected);
  console.log(`${GENERATED_PATH}: ${expected.split("\n").length - 5} slug`);
}

if (process.argv[1]?.endsWith("blog-noindex-slugs.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
