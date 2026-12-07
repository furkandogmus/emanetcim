"use client";

import { useTranslations } from "next-intl";
import { Link } from "@/i18n/routing";
import { MapPin, Globe, MessageCircle, Heart } from "lucide-react";
import { STORAGE_CITIES } from "@/lib/storage-cities";
import { hubPath, TRANSIT_HUBS } from "@/lib/transit-hubs";
import { useSession } from "next-auth/react";
import { usePathname } from "@/i18n/routing";
import BrandMark from "@/components/common/BrandMark";
import FooterStoreBadges from "@/components/app-promo/FooterStoreBadges";
import { OPEN_COOKIE_CONSENT_EVENT } from "@/components/CookieConsent";

/** Cerez seridini yeniden acar: verilen onay (pazarlama dahil) geri alinabilmeli. */
function openCookiePreferences() {
  window.dispatchEvent(new Event(OPEN_COOKIE_CONSENT_EVENT));
}

/**
 * Uygulama yüzeyleri: giriş/kayıt, panel, arama, ödeme, rezervasyon, hesap.
 *
 * Bu sayfalarda dört sütunlu pazarlama altbilgisi (şehir listesi, Product Hunt
 * rozeti, sosyal ikonlar) içeriğin kendisinden BÜYÜK çıkıyordu — esnaf
 * panelinde ekranın üçte ikisi altbilgiydi, giriş formu tepede küçücük
 * kalıyordu (2026-08-22 ekran görüntüleri). Burada yalnızca ince bir yasal
 * satır gösterilir; pazarlama altbilgisi pazarlama sayfalarında kalır.
 */
const APP_SURFACE_PREFIXES = [
  "/partner",
  "/admin",
  "/login",
  "/register",
  "/auth",
  "/checkout",
  "/search",
  "/bookings",
  "/account",
];

/**
 * Bu yüzeylerde `MobileNav` (misafir alt gezinme çubuğu) hiç render edilmez
 * (bkz. `MobileNav.tsx`'teki aynı liste) — dolayısıyla altbilgiye o çubuğu
 * temizlemek için fazladan alt boşluk eklemenin anlamı yok. Eklenirse
 * esnaf/admin/giriş gibi kısa sayfalarda içerikle altbilgi arasında
 * kullanıcının "sayfa mı bozuk" diye düşüneceği boş bir alan kalıyordu.
 */
const NO_MOBILE_NAV_PREFIXES = ["/partner", "/admin", "/login", "/register", "/auth"];

/**
 * TELEFONDA ALTBILGI HIC CIZILMEZ.
 *
 * Arama ekrani telefonda tam ekran bir uygulama yuzeyidir: ustte harita, altta
 * suruklenebilir sonuc paneli, en altta gezinme cubugu. Ince yasal satir bile
 * o duzenin altinda bos, kalabalik yapan bir serit olarak duruyor -- kullanici
 * listeyi kaydirinca haritanin ardindan bir "sayfa sonu" cikiyor ve ekran
 * uygulama olmaktan cikip web sayfasina donuyor.
 *
 * Yalnizca `max-md`: masaustunde yanda yer var, orada kalmasinin bir zarari
 * yok. Bagliklar da kaybolmuyor -- ayni baglantilar her pazarlama sayfasinin
 * altbilgisinde ve site haritasinda duruyor.
 */
const MAP_SURFACE_PREFIXES = ["/search"];

/**
 * Footer - Kurumsal Bilgi ve Navigasyon Çubuğu
 */
export default function Footer() {
  const t = useTranslations("Footer");
  const tCommon = useTranslations("Common");
  const tCity = useTranslations("CityStorage");
  const tHub = useTranslations("TransitHubs");
  const { data: session } = useSession();
  const hideGuestBookingNav =
    session?.user?.role === "PARTNER" || session?.user?.role === "ADMIN";
  const currentYear = new Date().getFullYear();
  const insuranceLabel = tCommon("navInsurance");
  const pathname = usePathname();
  const isAppSurface = APP_SURFACE_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
  const needsMobileNavClearance = !NO_MOBILE_NAV_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
  const isMapSurface = MAP_SURFACE_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );

  if (isAppSurface) {
    return (
      <footer
        className={`border-t border-gray-100 bg-white px-6 py-6 font-sans [&_li_a]:inline-block [&_a]:py-1.5 [&_a]:-my-1.5 [&_a]:px-1 [&_a]:-mx-1 ${
          isMapSurface ? "max-md:hidden" : needsMobileNavClearance ? "max-md:pb-28" : ""
        }`}
      >
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 text-[11px] font-bold text-gray-400 sm:flex-row">
          <p>© {currentYear} {tCommon("appName")}. {t("rights")}</p>
          <nav
            aria-label={t("legalNavLabel")}
            className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 id-eyebrow"
          >
            <Link href="/terms" className="transition-colors hover:text-orange-600">{t("terms")}</Link>
            <Link href="/privacy" className="transition-colors hover:text-orange-600">{t("privacy")}</Link>
            <Link href="/contact" className="transition-colors hover:text-orange-600">{t("contact")}</Link>
            <button type="button" onClick={openCookiePreferences} className="py-1.5 -my-1.5 transition-colors hover:text-orange-600">
              {t("cookiePreferences")}
            </button>
          </nav>
        </div>
      </footer>
    );
  }

  /*
    `[&_a]:py-1.5 -my-1.5` KOK SEVIYEDE: footer icindeki HER baglanti yeterli
    dokunma hedefi alsin. Onceki turda yalnizca iki liste ve bir nav
    kapsanmisti; regresyon taramasi footer'da BASKA baglantilar da oldugunu
    gosterdi (sehir bolumu 187x12 px). Kokte uygulamak yarin eklenecek
    baglantiyi da kapsar. Gorunum degismiyor: `-my` yerlesimi aynen birakiyor,
    yalnizca tiklanabilir alan buyuyor.

    AMA `inline-block` KOKTE KALAMAZDI. `[&_a]:inline-block` bir torun
    seciciye derleniyor (0,1,1) ve baglantinin KENDI `.flex` sinifini (0,1,0)
    ozgullukle yeniyor -- CDP `CSS.getMatchedStylesForNode` ile dogrulandi
    (2026-09-12): uc sosyal ikon baglantisi 40x40 daire olarak ciziliyor ama
    `display:inline-block` aldiklari icin `items-center justify-center`
    calismiyordu, ikon dairenin icinde ORTALANMIYORDU.

    Daraltma `[&_li_a]`: `inline-block`a gercekten ihtiyaci olan tek grup
    liste icindeki METIN baglantilari (varsayilan `inline` olduklari icin
    dikey dolgu kutularini buyutmez). Footer'daki diger tum baglantilar zaten
    bir flex kapsayicinin cocugu -- sosyal ikonlar, sehir cipleri, "tumunu
    gor", yasal nav -- ve flex cocugunun `display`i blok seviyesine yukseltilir,
    yani dolgu onlarda zaten calisiyor. Boylece dokunma hedefi hicbir yerde
    kucullmuyor, sosyal ikonlarin `flex`i de kaziniyor.
  */
  return (
    <footer className="bg-white border-t border-gray-100 pt-20 pb-10 max-md:pb-28 px-6 font-sans overflow-hidden [&_li_a]:inline-block [&_a]:py-1.5 [&_a]:-my-1.5 [&_a]:px-1 [&_a]:-mx-1">
      <div className="max-w-7xl mx-auto">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-12 mb-20">
          <div className="col-span-1 md:col-span-1">
            <div className="flex items-center gap-2 mb-6">
              <BrandMark size={32} className="h-8 w-auto shrink-0" />
              <span className="text-xl font-black tracking-tighter text-gray-900 italic">
                {tCommon("appName")}
              </span>
            </div>
            <p className="text-sm font-bold text-gray-400 mb-8 leading-relaxed">{t("tagline")}</p>
            <div className="flex gap-4">
              <Link
                href="/"
                className="w-10 h-10 rounded-full bg-gray-50 flex items-center justify-center text-gray-400 hover:bg-orange-50 hover:text-orange-600 transition-all"
                aria-label={t("ariaHome")}
              >
                <Globe size={18} />
              </Link>
              <Link
                href="/contact"
                className="w-10 h-10 rounded-full bg-gray-50 flex items-center justify-center text-gray-400 hover:bg-orange-50 hover:text-orange-600 transition-all"
                aria-label={t("ariaContact")}
              >
                <MessageCircle size={18} />
              </Link>
              <a
                href="mailto:destek@bagajpark.com"
                className="w-10 h-10 rounded-full bg-gray-50 flex items-center justify-center text-gray-400 hover:bg-orange-50 hover:text-orange-600 transition-all"
                aria-label={t("ariaEmail")}
              >
                <Heart size={18} />
              </a>
            </div>
            
            <div className="mt-8">
              <a
                href="https://www.producthunt.com/products/bagaj-emanet-ve-valiz-depolama?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-bagaj-emanet-ve-valiz-depolama"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block hover:opacity-90 transition-opacity"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  alt="Bagaj Emanet ve Valiz Depolama - Drop Your Bags, Explore Freely | Product Hunt"
                  width="250"
                  height="54"
                  loading="lazy"
                  src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1168828&theme=light&t=1781124802196"
                />
              </a>
            </div>
            <FooterStoreBadges />
          </div>

          <div>
            <h2 className="text-xs id-eyebrow text-gray-900 mb-6">{t("about")}</h2>
            <ul className="flex flex-col gap-4 text-sm font-bold text-gray-400">
              <li>
                <Link href="/about" className="hover:text-orange-600 transition-colors">
                  {t("about")}
                </Link>
              </li>
              <li>
                <Link href="/contact" className="hover:text-orange-600 transition-colors">
                  {t("contact")}
                </Link>
              </li>
              <li>
                <Link href="/faq" className="hover:text-orange-600 transition-colors">
                  {t("faq")}
                </Link>
              </li>
              <li>
                <Link href="/insurance" className="hover:text-orange-600 transition-colors">
                  {insuranceLabel}
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h2 className="text-xs id-eyebrow text-gray-900 mb-6">{t("corporate")}</h2>
            <ul className="flex flex-col gap-4 text-sm font-bold text-gray-400">
              {!hideGuestBookingNav && (
                <li>
                  <Link href="/esnaf" className="hover:text-orange-600 transition-colors">
                    {t("becomePartner")}
                  </Link>
                </li>
              )}
              <li>
                <Link href="/terms" className="hover:text-orange-600 transition-colors">
                  {t("terms")}
                </Link>
              </li>
              <li>
                <Link href="/privacy" className="hover:text-orange-600 transition-colors">
                  {t("privacy")}
                </Link>
              </li>
              <li>
                <Link href="/cancellation" className="hover:text-orange-600 transition-colors">
                  {tCommon("footerCancellationPolicy")}
                </Link>
              </li>
              <li>
                <Link href="/bookings/lookup" className="hover:text-orange-600 transition-colors">
                  {tCommon("footerManageBooking")}
                </Link>
              </li>
              <li>
                <Link href="/kvkk" className="hover:text-orange-600 transition-colors">
                  {t("kvkk")}
                </Link>
              </li>
              <li>
                <button type="button" onClick={openCookiePreferences} className="hover:text-orange-600 transition-colors">
                  {t("cookiePreferences")}
                </button>
              </li>
              <li>
                <a href="/sitemap.xml" className="hover:text-orange-600 transition-colors">
                  {t("sitemap")}
                </a>
              </li>
            </ul>
          </div>

          {/*
            `self-start` + `flex flex-col justify-between` kaldirildi.

            Olculdu (2026-09-12, 1440x900): grid'in dort hucresi de 284x276 px
            geliyordu -- `align-items` varsayilani `stretch`, ve yuksekligi 7
            baglantili "Kurumsal" sutunu belirliyordu. Bu panelin ic icerigi ise
            yalnizca 218x85 px; geri kalan 127 px BOS GRI ALAN olarak
            ciziliyordu, yani ekranda en cok yer kaplayan sey bir hicti.
            `justify-between` de bunu goruntuyu duzeltmek yerine pekistiriyordu:
            tek cocugu yaslayacak yer olmayinca bosluk altta toplaniyordu.
            `self-start` paneli kendi icerigi kadar yuksek birakir.
          */}
          <div className="self-start bg-gray-50 p-8 rounded-3xl border border-gray-100">
            <div>
              <h2 className="id-eyebrow text-gray-400 mb-4">
                {t("securityProtocol")}
              </h2>
              <div className="flex items-center gap-2 mb-2">
                <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></div>
                <span className="text-xs font-black text-gray-900">{t("sslProtection")}</span>
              </div>
              <p className="text-[10px] font-bold text-gray-400">{t("securityNote")}</p>
            </div>
          </div>
        </div>

        {!hideGuestBookingNav && (
          <div className="mb-16 pb-16 border-b border-gray-100">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <h2 className="text-xs id-eyebrow text-gray-900">
                {t("citiesTitle")}
              </h2>
              <Link
                href="/luggage-storage"
                className="id-eyebrow text-orange-600 hover:underline"
              >
                {t("citiesViewAll")}
              </Link>
            </div>
            <div className="flex flex-wrap gap-2">
              {STORAGE_CITIES.map((c) => (
                <Link
                  key={c.slug}
                  href={`/luggage-storage/${c.slug}`}
                  /* `min-w-11 text-center`: ana sayfadaki cip listesiyle AYNI sinir.
                     Olculdu: Farsca "رم" (Roma) burada 21x30 px kaliyordu. Iki
                     listeden yalnizca birini duzeltmek, ayni hatayi ikinci bir
                     yerde acik birakmakti. */
                  className="min-w-11 rounded-full border border-gray-100 bg-gray-50 px-3 py-1.5 text-center text-xs font-bold text-gray-600 transition hover:border-orange-200 hover:bg-white hover:text-orange-600"
                >
                  {tCity(`${c.slug}.label`)}
                </Link>
              ))}
            </div>
            <h2 className="mt-8 mb-4 text-xs id-eyebrow text-gray-900">{tHub("footerHubsTitle")}</h2>
            <div className="flex flex-wrap gap-2">
              {TRANSIT_HUBS.map((h) => (
                <Link
                  key={h.slug}
                  href={hubPath(h)}
                  className="min-w-11 rounded-full border border-gray-100 bg-gray-50 px-3 py-1.5 text-center text-xs font-bold text-gray-600 transition hover:bg-white hover:underline"
                >
                  {tHub(`hubs.${h.slug}.name`)}
                </Link>
              ))}
            </div>
          </div>
        )}

        <div className="pt-10 border-t border-gray-100 flex flex-col md:flex-row justify-between items-center gap-6">
          <p className="text-xs font-bold text-gray-400">
            © {currentYear} {tCommon("appName")}. {t("rights")}
          </p>
          {/* `text-gray-300` (kimlik nötrü) beyaz zeminde 1.48:1 veriyordu
              (WCAG AA eşiği 4.5:1, Lighthouse 2026-09-05) — bu satır için
              `text-gray-500`'e çekildi; token'ın diğer ~30 kullanımının çoğu
              dekoratif ikon/disabled durum olduğu için global olarak
              değiştirilmedi. */}
          <div className="flex items-center gap-4 id-eyebrow text-gray-500">
            <span className="flex items-center gap-1">
              <MapPin size={12} /> {t("location")}
            </span>
            <span className="w-1 h-1 bg-gray-200 rounded-full"></span>
            <span className="flex items-center gap-1 underline underline-offset-4 decoration-orange-200 decoration-2">
              {t("supportHub")}
            </span>
          </div>
        </div>
      </div>
    </footer>
  );
}
