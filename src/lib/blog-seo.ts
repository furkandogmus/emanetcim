import type { Metadata } from "next";
import { routing } from "@/i18n/routing";
import { getSiteBaseUrl } from "@/lib/site-urls";
import { NOINDEX_BLOG_SLUGS } from "@/lib/blog-noindex-slugs.generated";

/** Yazi tasiyan diller (`content/blog/types.ts` `BlogLocale`). Digerlerinde /blog bos. */
export const BLOG_LOCALES: readonly string[] = ["tr", "en"];

const NOINDEX = new Set(NOINDEX_BLOG_SLUGS);

/** Hizmet verilmeyen ulkedeki sehir yazisi degilse indekslenir. */
export function isBlogPostIndexable(slug: string): boolean {
  return !NOINDEX.has(slug);
}

/** /blog listesi icin hreflang: yalniz yazi tasiyan diller. */
export function blogIndexAlternates(locale: string): Metadata["alternates"] {
  const base = getSiteBaseUrl();
  return {
    canonical: `${base}/${locale}/blog`,
    languages: Object.fromEntries([
      ...BLOG_LOCALES.map((loc) => [loc, `${base}/${loc}/blog`] as const),
      ["x-default", `${base}/${routing.defaultLocale}/blog`] as const,
    ]),
  };
}

/**
 * Yazinin tek adresi kendi dilindeki adrestir. Slug tekil ve ceviri cifti baglanmadigi
 * icin hreflang verilmez: eskiden 7 dil onekinin hepsi 200 + kendine canonical donuyordu.
 */
export function blogPostUrl(postLocale: string, slug: string): string {
  return `${getSiteBaseUrl()}/${postLocale}/blog/${slug}`;
}
