import { getTranslations, setRequestLocale } from 'next-intl/server';
import { shopService } from '@/services/ShopService';
import { getPricingRules } from '@/lib/platform-settings';
import { roundedSlotPrices } from '@/lib/bag-pricing';
import { isInsuranceEnabled } from '@/lib/commerce-context';
import SearchClient from '@/components/guest/SearchClient';
import type { Metadata } from 'next';
import {
  SEARCH_ALL_RADIUS_KM,
  SEARCH_DEFAULT_CENTER,
  SEARCH_NEARBY_RADIUS_KM,
} from '@/lib/search-defaults';
import {
  addDays,
  calendarDaysInclusive,
  dateOnlyFromParam,
  searchWindowForDays,
  todayInZone,
} from "@/lib/stay-days";
import { getSiteBaseUrl } from "@/lib/site-urls";
import { alternatesForPath } from "@/lib/seo-alternates";
import { socialMetadata } from "@/lib/social-metadata";

/**
 * `explicit`: merkez URL'den mi geldi, yoksa varsayilana mi dusuldu.
 *
 * Bu ayrim, tarayici konumunun merkezi ne zaman EZEBILECEGINI belirler:
 * kullanici bir sehir baglantisiyla ya da paylasilmis bir aramayla geldiyse
 * o merkez bilincli bir tercihtir. Koordinatlari varsayilanla karsilastirmak
 * yeterli degil -- birisi tam da Istanbul merkezini elle gecirebilir.
 */
function parseCenter(
  latRaw: string | undefined,
  lngRaw: string | undefined,
): { lat: number; lng: number; explicit: boolean } {
  const fallback = {
    lat: SEARCH_DEFAULT_CENTER.lat,
    lng: SEARCH_DEFAULT_CENTER.lng,
    explicit: false,
  };
  const lat = latRaw != null ? Number(latRaw) : NaN;
  const lng = lngRaw != null ? Number(lngRaw) : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return fallback;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return fallback;
  return { lat, lng, explicit: true };
}

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ q?: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const t = await getTranslations({ locale, namespace: "Guest" });
  const base = getSiteBaseUrl();
  const title = q
    ? t("searchTitle", { query: q })
    : t("searchTitleBrowse");
  const description = q
    ? t("searchDescription", { query: q })
    : t("searchDescriptionBrowse");
  const searchCanonical = `${base}/${locale}/search`;
  return {
    title,
    description,
    alternates: alternatesForPath(locale, "/search"),
    ...socialMetadata({
      url: searchCanonical,
      title,
      description,
    }),
  };
}

/**
 * Guest Search Page - Harita Tabanlı Arama Ekranı (Server Component)
 */
export default async function SearchPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ q?: string; lat?: string; lng?: string; checkIn?: string; checkOut?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const sp = await searchParams;
  const center = parseCenter(sp.lat, sp.lng);
  const initialQuery = (sp.q ?? "").trim();

  /*
    Ana sayfa `?checkIn=&checkOut=` ile GUN gonderiyor; eskiden bu sayfa onlari
    hic okumuyor ve her zaman kendi varsayilanini kullaniyordu. Varsayilan:
    bugun birak, bugun al.
  */
  const today = todayInZone();
  let dropDate = dateOnlyFromParam(sp.checkIn) ?? today;
  if (dropDate < today) dropDate = today;
  let pickupDate = dateOnlyFromParam(sp.checkOut) ?? dropDate;
  if (calendarDaysInclusive(dropDate, pickupDate) < 1) pickupDate = dropDate;
  let stay = searchWindowForDays(dropDate, pickupDate);
  if (!stay) {
    // Bugun icin artik gec (gun bitiyor): yarina kaydir.
    dropDate = addDays(today, 1);
    pickupDate = dropDate;
    stay = searchWindowForDays(dropDate, pickupDate)!;
  }
  const { checkIn, checkOut } = stay;

  const [hits, rules] = await Promise.all([shopService.findShopsForSearch({
    centerLat: center.lat,
    centerLng: center.lng,
    // `null` DEGIL: bkz. SEARCH_ALL_RADIUS_KM -- sinirsiz liste, aranan yere
    // 1.128 km uzaktaki noktalari "tum noktalar" diye sayiyordu.
    radiusKm: SEARCH_ALL_RADIUS_KM,
    checkIn,
    checkOut,
    requestedBags: 1,
    ignoreOpenHours: true,
    stayDays: { drop: dropDate, pickup: pickupDate },
  }), getPricingRules()]);
  /*
    Boy fiyatlari ILK yuklemede de: yoksa liste "₺250'den" (orta valizin taban
    fiyati) gosteriyordu, kucuk valiz ₺200 iken. Arama action'i (`search-shops.ts`)
    zaten ekliyordu; iki tasiyici ayni govdeyi vermeli.
  */
  const allShops = hits.map((h) => ({ ...h, slotPrices: roundedSlotPrices(h.pricePerDay, rules) }));

  const nearbyShops = allShops.filter(s => s.distanceKm <= SEARCH_NEARBY_RADIUS_KM);

  return (
    <SearchClient
      initialNearby={JSON.parse(JSON.stringify(nearbyShops))}
      initialAll={JSON.parse(JSON.stringify(allShops))}
      defaultDropDate={dropDate}
      defaultPickupDate={pickupDate}
      initialSearchQuery={initialQuery}
      searchCenter={{ lat: center.lat, lng: center.lng }}
      hasExplicitCenter={center.explicit}
      insuranceEnabled={isInsuranceEnabled(rules)}
    />
  );
}

