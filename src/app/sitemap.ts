import type { MetadataRoute } from "next";
import { buildLocalizedUrls, getSiteBaseUrl } from "@/lib/site-urls";
import prisma from "@/lib/db";
import { routing } from "@/i18n/routing";
import { INDEXED_STORAGE_CITIES } from "@/lib/storage-cities";
import { OPERATING_SHOP_FILTER } from "@/lib/public-shop-filter";
import { hubPath, TRANSIT_HUBS } from "@/lib/transit-hubs";
import { indexableHubs } from "@/lib/transit-hub-shops";
import { BLOG_LOCALES, isBlogPostIndexable } from "@/lib/blog-seo";

export const dynamic = 'force-dynamic';

/**
 * Dynamic Sitemap - Statik sayfalar + Tüm Aktif Dükkanlar
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  const base = getSiteBaseUrl();

  // Çok dilli girdiler için hreflang alternatifleri (x-default = varsayılan dil)
  const languagesForPath = (path: string) =>
    Object.fromEntries([
      ...routing.locales.map((loc) => [loc, `${base}/${loc}${path}`] as const),
      ["x-default", `${base}/${routing.defaultLocale}${path}`] as const,
    ]);

  // 1. Statik Lokalize Sayfalar. /blog yalniz yazi tasiyan dillerde (digerleri bos + noindex).
  const staticPages = buildLocalizedUrls()
    .filter(({ path, locale }) => path !== "/blog" || BLOG_LOCALES.includes(locale))
    .map(({ url, path, locale }) => {
    const isHome = path === "";
    const homePriority = locale === routing.defaultLocale ? 1 : 0.92;
    return {
      url,
      lastModified: now,
      changeFrequency: isHome ? "daily" : "weekly",
      priority: isHome ? homePriority : path === "/search" ? 0.9 : 0.7,
      alternates: {
        languages:
          path === "/blog"
            ? Object.fromEntries(
                Object.entries(languagesForPath(path)).filter(
                  ([loc]) => loc === "x-default" || BLOG_LOCALES.includes(loc),
                ),
              )
            : languagesForPath(path),
      },
    } satisfies MetadataRoute.Sitemap[number];
  });

  const cityStorageEntries: MetadataRoute.Sitemap = [];
  for (const locale of routing.locales) {
    // Yalnizca dizine acik sehirler: `noindex` bir sayfayi site haritasinda
    // bildirmek Google'a celiskili sinyal verir (bkz. `isStorageCityIndexed`).
    for (const c of INDEXED_STORAGE_CITIES) {
      cityStorageEntries.push({
        url: `${base}/${locale}/luggage-storage/${c.slug}`,
        lastModified: now,
        changeFrequency: "weekly",
        priority: 0.75,
        alternates: { languages: languagesForPath(`/luggage-storage/${c.slug}`) },
      });
    }
  }

  // Yer sayfalari: sayfanin `noindex` karariyla ayni fonksiyon (`isHubIndexable`).
  const hubEntries: MetadataRoute.Sitemap = [];
  try {
    const hubs = await indexableHubs(TRANSIT_HUBS);
    for (const locale of routing.locales) {
      for (const hub of hubs) {
        hubEntries.push({
          url: `${base}/${locale}${hubPath(hub)}`,
          lastModified: now,
          changeFrequency: "weekly",
          priority: 0.72,
          alternates: { languages: languagesForPath(hubPath(hub)) },
        });
      }
    }
  } catch (error) {
    console.error("Sitemap generation error (Hubs):", error);
  }

  const shopEntries: MetadataRoute.Sitemap = [];
  try {
    // 2. Dinamik Dükkan Sayfaları (Checkout Akışı)
    /*
      OPERATING_SHOP_FILTER: site haritasi ARAMA MOTORUNA "bu sayfalari
      siralayin" demektir. Iki sey disarida kalmali:

      - `isTest` kayitlari. Elle yazilan `isActive: true` bunlari iceriyordu;
        yani kamuya HIC gorunmemesi gereken kayitlar Google'a BILDIRILIYORDU
        (P1-4'un kacirdigi yer).
      - Talep testi noktalari. 482 nokta x 6 dil = 2.892 URL ve hepsi
        rezervasyon almayan, birbirinin neredeyse ayni "yakinda aciliyor"
        sayfasi. Bunlari dizine sokmak hem tarama butcesini uc gercek dukkandan
        calar hem de ince icerik sinyali uretir. Talep testinin trafigi zaten
        site ici aramadan geliyor; /demand sayfasi ise gercek icerik olarak
        dizinde kaliyor.
    */
    const shops = await prisma.shop.findMany({
      where: OPERATING_SHOP_FILTER,
      select: { id: true, updatedAt: true },
    });

    for (const shop of shops) {
      for (const locale of routing.locales) {
        shopEntries.push({
          url: `${base}/${locale}/shop/${shop.id}`,
          lastModified: shop.updatedAt,
          changeFrequency: "weekly",
          priority: 0.68,
          alternates: { languages: languagesForPath(`/shop/${shop.id}`) },
        });
      }
    }
  } catch (error) {
    console.error("Sitemap generation error (Shops):", error);
    // Build sırasında veritabanı erişilemiyorsa sadece statik sayfalarla devam et
  }

  let blogEntries: MetadataRoute.Sitemap = [];
  try {
    // 3. Dinamik Blog Yazıları
    const blogPosts = await prisma.blogPost.findMany({
      where: { isPublished: true },
      select: { slug: true, locale: true, updatedAt: true },
    });

    // Hizmet verilmeyen ulkelerin sehir yazilari noindex; haritaya girmez (bkz. `blog-seo.ts`).
    blogEntries = blogPosts.filter((post) => isBlogPostIndexable(post.slug)).map((post) => ({
      url: `${base}/${post.locale}/blog/${post.slug}`,
      lastModified: post.updatedAt,
      changeFrequency: "weekly",
      priority: 0.8,
    }));
  } catch (error) {
    console.error("Sitemap generation error (Blog):", error);
  }

  return [...staticPages, ...cityStorageEntries, ...hubEntries, ...shopEntries, ...blogEntries];
}
