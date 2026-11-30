import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";

/*
  Search Console (2026-11-30): blog yazilari 7 dil onekinin hepsinde 200 + kendine
  canonical donuyor ve hreflang ile 7 kopyayi duyuruyordu; 534 yazi ~3.200 kopya URL.
  Hizmet verilmeyen ulkelerin ~450 sehir yazisi da indekse aday gosteriliyordu.
*/

const { shopFindMany, blogFindMany } = vi.hoisted(() => ({
  shopFindMany: vi.fn(async () => []),
  blogFindMany: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  default: { shop: { findMany: shopFindMany }, blogPost: { findMany: blogFindMany } },
}));
vi.mock("@/i18n/routing", async () => {
  const { APP_LOCALES, DEFAULT_APP_LOCALE } = await import("@/i18n/locales");
  return { routing: { locales: [...APP_LOCALES], defaultLocale: DEFAULT_APP_LOCALE } };
});
vi.mock("@/lib/shop-distance-postgis", () => ({ getActiveShopsOrderedByDistanceKm: vi.fn(async () => []) }));
vi.mock("@/services/ShopScheduleService", () => ({ loadScheduleParts: vi.fn(async () => new Map()) }));
vi.mock("@/services/PrelaunchInterestService", () => ({
  prelaunchInterestService: { wantCount: vi.fn(async () => 0) },
}));

import { BLOG_LOCALES, isBlogPostIndexable } from "@/lib/blog-seo";
import sitemap from "@/app/sitemap";
import { computeNoindexBlogSlugs, renderGenerated, GENERATED_PATH } from "../../scripts/blog-noindex-slugs";

describe("blog indeks politikasi", () => {
  it("uretilmis noindex listesi icerikle senkron (npx tsx scripts/blog-noindex-slugs.ts)", async () => {
    expect(fs.readFileSync(GENERATED_PATH, "utf8")).toBe(renderGenerated(await computeNoindexBlogSlugs()));
  });

  it("yabanci sehir yazisi noindex; Turkiye ve genel yazi indekste", () => {
    expect(isBlogPostIndexable("bangkok-skytrain-merdiven-khao-san-valiz")).toBe(false);
    expect(isBlogPostIndexable("abu-dhabi-luggage-storage-grand-mosque")).toBe(false);
    expect(isBlogPostIndexable("istanbul-valiz-emanet-rehberi")).toBe(true);
    expect(isBlogPostIndexable("how-to-pack-light-travel")).toBe(true);
  });

  it("site haritasi: /blog yalniz yazi tasiyan dillerde, yabanci sehir yazisi yok", async () => {
    blogFindMany.mockResolvedValueOnce([
      { slug: "istanbul-valiz-emanet-rehberi", locale: "tr", updatedAt: new Date() },
      { slug: "bangkok-luggage-storage-skytrain-stairs", locale: "en", updatedAt: new Date() },
    ]);
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    const blogIndex = urls.filter((u) => /\/[a-z]{2}\/blog$/.test(u)).map((u) => u.split("/").at(-2));
    expect(blogIndex.sort()).toEqual([...BLOG_LOCALES].sort());
    expect(urls.some((u) => u.endsWith("/tr/blog/istanbul-valiz-emanet-rehberi"))).toBe(true);
    expect(urls.some((u) => u.includes("bangkok"))).toBe(false);
    const langs = Object.keys(entries.find((e) => e.url.endsWith("/tr/blog"))!.alternates!.languages!);
    expect(langs.sort()).toEqual([...BLOG_LOCALES, "x-default"].sort());
  });

  it("yazi baska dil onekinde acilmaz, kendi diline kalici yonlenir", () => {
    const src = fs.readFileSync("src/app/[locale]/blog/[slug]/page.tsx", "utf8");
    expect(src.match(/if \(post\.locale !== locale\) permanentRedirect\(/g)).toHaveLength(2);
    expect(src).not.toMatch(/alternatesForPath/);
  });
});
