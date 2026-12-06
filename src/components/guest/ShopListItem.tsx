"use client";

import { memo } from 'react';
import { Building2, ChevronRight, MapPin, Star, ShieldCheck } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { motion } from 'framer-motion';
import Image from 'next/image';
import FavoriteButton from '@/components/guest/FavoriteButton';
import Money from "@/components/common/Money";
import { formatDecimal } from "@/lib/currency";
import { ResponseTimeBadge, VerifiedBadge } from "@/components/common/TrustBadge";
import { buildDirectionsUrl } from "@/lib/directions-url";
import { formatDistance } from "@/lib/format-distance";

interface ShopListItemProps {
  id: string;
  name: string;
  /** Vitrin fotoğrafı (`Shop.image`). Yoksa turuncu yer tutucu çizilir. */
  image?: string | null;
  rating: number;
  /** Günlük fiyat (TRY). Sayı olarak taşınır — gösterim `Money` bileşeninin işi. */
  price: number;
  /** Ham mesafe (km). `null` ise mesafe rozeti hic cizilmez. */
  distanceKm?: number | null;
  lat?: number;
  lng?: number;
  bagsAvailable?: number;
  isVerified?: boolean;
  responseTimeMinutes?: number | null;
  slotPrices?: { s: number; m: number; xl: number };
  /** Talep testi noktası: rezervasyon almaz, fiyatı da yoktur. */
  isPrelaunch?: boolean;
  /** Güvence kapalıyken (`insuranceFeeTry = 0`) "GÜVENCELİ" karşılıksız bir vaat olur. */
  insuranceEnabled?: boolean;
  /**
   * `() => void` DEĞİL, `(id: string) => void`: çağıranın (`SearchClient`)
   * satır başına yeni bir kapanış (`() => onSelectShop(shop.id)`) kurmadan,
   * kendi zaten `useCallback` ile sabitlediği handler'ı DOĞRUDAN geçirebilmesi
   * için (2026-09-10'da bulundu — bkz. aşağıdaki `memo` gerekçesi).
   */
  onSelect?: (id: string) => void;
}

/**
 * Fiyatın ve "Yakında" rozetinin ORTAK sınıf dizgesi.
 *
 * Tek `const`ta duruyor çünkü iki dala kopyalamak hem `design-tokens`
 * mandalının saydığı sabit stil borcunu artırırdı hem de ikisinin sessizce
 * ayrışmasına açık kapı bırakırdı — aynı yerde, aynı boyutta iki şey.
 */
const PRICE_SLOT_CLASS = "text-xl font-black text-gray-900";

/**
 * ShopListItem - Misafir Arama Sonucu Kartı
 * Minimalist, fiyat ve güven odaklı tasarım.
 *
 * `memo` İLE SARILI (2026-09-10'da bulundu): `SearchClient` 26 ayrı `useState`
 * taşıyor (arama kutusu, filtreler, harita durumu...) ve her tuş vuruşunda/
 * filtre değişiminde yeniden render oluyor. Memo olmadan bu, GÖRÜNMEYEN her
 * satırın da (10-50 sonuç) tamamen yeniden render edilmesi demekti. `onSelect`
 * artık `id` alan STABİL bir prop olduğundan (çağıran satır başına yeni bir
 * kapanış kurmuyor), shallow-equal prop karşılaştırması gerçek anlamda çalışır.
 */
function ShopListItem({
  id,
  name,
  image,
  rating,
  price,
  distanceKm,
  lat,
  lng,
  bagsAvailable,
  isVerified,
  responseTimeMinutes,
  slotPrices,
  isPrelaunch,
  insuranceEnabled = false,
  onSelect,
}: ShopListItemProps) {
  const t = useTranslations('Guest');
  const locale = useLocale();
  return (
    <motion.div
      data-testid="shop-list-item"
      onClick={() => onSelect?.(id)}
      whileTap={{ scale: 0.97 }}
      transition={{ type: "spring", stiffness: 400, damping: 17 }}
      className="bg-white border border-gray-100 rounded-3xl p-5 shadow-sm hover:shadow-md transition-shadow cursor-pointer flex gap-5 items-center group"
    >
      {/*
        Vitrin fotoğrafı (2026-10-18): kart her zaman sabit ikon çiziyordu;
        esnafın/adminin yüklediği fotoğraf yalnızca detay sayfasında görünüyordu.
        Veri (`ShopWithDistance.image`) zaten listeye geliyordu.
      */}
      <div className="relative w-20 h-20 bg-gradient-to-br from-orange-100 to-amber-50 rounded-2xl flex items-center justify-center text-orange-400 shrink-0 overflow-hidden">
        {image ? (
          <Image src={image} alt="" fill sizes="80px" className="object-cover" />
        ) : (
          <Building2 size={28} strokeWidth={1.5} />
        )}
      </div>

      {/*
        `min-w-0`: flex öğesi varsayılan olarak `min-width: auto` alır, yani uzun
        bir dükkan adı KÜÇÜLMEZ ve sağdaki puan rozetini karttan dışarı iter.
        Uzun isimler gerçek: "BagajPark Sultanahmet Emanet ve Valiz Depolama
        Noktası" gibi bir ad bu kartı bozuyordu.
      */}
      <div className="min-w-0 flex-1 flex flex-col gap-1">
        <div className="flex justify-between items-start gap-2">
          {/* `h3`, `h4` DEGIL: sayfa h1 (gizli baslik) + bolum h2 ("Yakindaki")
              zincirinden sonra kart basligi h3 olmali. `h4` iki seviye atlama
              uretiyordu ve ekran okuyucuda "bir baslik kacirdim mi" hissi veriyor. */}
          {/*
            `line-clamp-2`, `truncate` DEGIL: tek satir yuksekligi koruyordu ama
            adin anlamli kismini yiyordu. Talep noktalarinin adi "Tour Eiffel —
            Consigne a Bagages" bicimindedir, yani ayirt edici sozcuk tirenin
            SONRASINDA durur; tek satirda misafir 482 noktanin hepsini
            "BagajPark ..." diye ayni goruyordu. 2026-08-31'de olculdu: 360-1440
            px arasi her genislikte 76-193 px metin kirpiliyordu.
            Iki satir hem adi gosteriyor hem karti sinirli tutuyor.
          */}
          <h3 className="min-w-0 line-clamp-2 font-bold text-gray-900 group-hover:text-orange-600 transition-colors">{name}</h3>
          <div className="shrink-0 flex items-center gap-1">
            <FavoriteButton shopId={id} className="!w-7 !h-7" />
            {rating > 0 ? (
              <span className="flex items-center gap-1 text-xs font-bold bg-orange-50 text-orange-600 px-2 py-1 rounded-lg">
                <Star size={12} fill="currentColor" />
                {formatDecimal(rating, locale)}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-400 font-medium">
          {/*
            Mesafe BILINMIYORSA rozet hic cizilmiyor. Onceki hali "— m uzakta"
            yaziyordu: hem bir sey soylemiyor hem de bir olcum gibi duruyor.
          */}
          {distanceKm != null ? (
            <span className="inline-flex items-center gap-1">
              <MapPin size={12} />
              {(() => {
                const d = formatDistance(distanceKm, locale);
                return t(d.key, { distance: d.value });
              })()}
            </span>
          ) : null}
          {/* Talep testi noktasında ölçülecek bir kapasite yok; "~49 müsait"
              yazmak olmayan bir stoku ilan etmek olurdu. */}
          {bagsAvailable != null && !isPrelaunch ? (
            <span className="text-[10px] font-black uppercase tracking-tight text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
              {t("searchBagsAvailable", { count: bagsAvailable })}
            </span>
          ) : null}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {insuranceEnabled ? (
              <div className="flex items-center gap-1 text-[10px] text-green-600 font-bold uppercase tracking-wider">
                <ShieldCheck size={10} />
                {t("insured")}
              </div>
            ) : null}
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-md">
              {t("searchFreeCancelBadge")}
            </span>
            {/*
              Bu iki rozet burada İKİNCİ kez, elle çiziliyordu: "Doğr." ve
              "≤{n}dk" sabit TÜRKÇEYDİ, yani arama sonuçlarında 6 dilin
              hepsinde Türkçe görünüyordu. `TrustBadge` aynı ikiliyi zaten
              yerelleştirilmiş ve ölçüme bağlı biçimde çiziyor (P2-7); iki
              kopya olması hatanın kendisiydi.
            */}
            <VerifiedBadge isVerified={!!isVerified} />
            <ResponseTimeBadge minutes={responseTimeMinutes ?? null} />
          </div>

          <div className="text-right">
            {/*
              PRELAUNCH'TA FİYAT YOK. `pricePerDay` burada şema varsayılanıdır
              (₺250) — esnafla anlaşılmadığı için gerçek bir fiyat değil, üstelik
              nokta Tokyo'daysa yanlış para biriminde. Detay sayfası da aynı
              yerde "Yakında" gösteriyor; ikisi ayrışmamalı.
            */}
            {isPrelaunch ? (
              <span className={PRICE_SLOT_CLASS}>{t("prelaunchBadge")}</span>
            ) : slotPrices ? (
              <div className="flex items-center gap-1.5">
                <span className="flex flex-col items-center"><span className="text-[9px] text-gray-400 font-bold uppercase">S</span><Money amount={slotPrices.s} compact className="text-xs font-black text-gray-900" /></span>
                <span className="text-gray-300 text-xs">|</span>
                <span className="flex flex-col items-center bg-orange-50/50 rounded-lg px-1.5 py-0.5"><span className="text-[9px] text-orange-500 font-bold uppercase">M/L</span><Money amount={slotPrices.m} compact className="text-sm font-black text-orange-600" /></span>
                <span className="text-gray-300 text-xs">|</span>
                <span className="flex flex-col items-center"><span className="text-[9px] text-gray-400 font-bold uppercase">XL</span><Money amount={slotPrices.xl} compact className="text-xs font-black text-gray-900" /></span>
              </div>
            ) : (
              <>
                <span className="text-[10px] text-gray-400 font-bold uppercase block -mb-0.5">{t("from")}</span>
                <Money amount={price} approx className={PRICE_SLOT_CLASS} />
                <span className="text-[10px] text-gray-400 font-bold uppercase ml-1">/ {t("day")}</span>
              </>
            )}
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-gray-100 pt-3">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect?.(id);
            }}
            className="btn-ui btn-ui-sm bg-orange-600 text-white rounded-full px-4 py-2 text-[10px] font-black uppercase tracking-wider hover:bg-orange-700 transition-colors flex-1"
          >
            {/* Tutamayacağımız sözü kartta da vermiyoruz: bu düğme misafiri
                "haber ver" formunun olduğu detay sayfasına götürüyor. */}
            {isPrelaunch ? t("prelaunchSubmit") : t("bookNow")}
          </button>
          {lat && lng && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const url = buildDirectionsUrl({ latitude: lat, longitude: lng });
              if (url) window.open(url, '_blank');
              }}
              className="btn-ui btn-ui-sm btn-ui-icon bg-gray-50 hover:bg-orange-50 text-gray-400 hover:text-orange-600 shrink-0"
              title={t("getDirections")}
            >
              <MapPin size={16} />
            </button>
          )}
          <ChevronRight size={16} className="text-orange-500 transition-transform group-hover:translate-x-1 shrink-0" />
        </div>
      </div>
    </motion.div>
  );
}

export default memo(ShopListItem);
