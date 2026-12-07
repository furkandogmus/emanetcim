import { setRequestLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import prisma from "@/lib/db";
import { bookingService } from "@/services/BookingService";
import { analyticsService } from "@/services/AnalyticsService";
import { partnerEarningsService } from "@/services/PartnerEarningsService";
import { partnerDashboardService } from "@/services/PartnerDashboardService";
import { bookingSourceService } from "@/services/BookingSourceService";
import { bookingMessageService } from "@/services/BookingMessageService";
import { getEffectiveCommission } from "@/lib/commission";
import { getPricingRules } from "@/lib/platform-settings";
import { isStorageConfigured } from "@/lib/storage";
import { moneyToNumber } from "@/lib/money";
import { requireShopOperatorPage } from "@/lib/page-auth";
import { resolvePartnerShops } from "@/lib/partner-shop";
import PartnerClient from "@/components/partner/PartnerClient";
import { bookingTimeZone } from "@/lib/format-datetime";
import { redactMoneyPropsForStaff, redactPulseForStaff } from "@/lib/partner-panel-redaction";

/**
 * Esnaf Ana Sayfası — Partner Dashboard (Server Component)
 * Query: ?booking=<uuid> check-in akışı, ?checkoutBooking=<uuid> teslim onayı,
 *        ?shop=<uuid> aktif dükkan
 */
export default async function PartnerPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams?: Promise<{
    booking?: string;
    checkoutBooking?: string;
    shop?: string;
  }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("Partner");

  const sp = (await searchParams) ?? {};
  const initialBookingId = sp.booking?.trim() || undefined;
  const initialCheckoutBookingId = sp.checkoutBooking?.trim() || undefined;

  const actor = await requireShopOperatorPage(locale, "/partner");

  /**
   * Panel eskiden koşulsuz `shops[0]`'ı gösteriyordu. Çok dükkanlı esnafın
   * ikinci dükkanındaki valizler "İşlem Geçmişi"nde hiç görünmüyordu: check-in
   * `?booking=`/QR ile sahiplik üzerinden çalıştığı için valiz ALINIYOR ama
   * listede bulunamıyor, dolayısıyla teslim edilemiyordu. Seçim artık
   * `partner-shop.ts`'te — alt sayfalarla AYNI kural.
   */
  const { shops, activeShop } = await resolvePartnerShops(actor.id, sp.shop, "operate");
  // Personel: yalniz operasyon. Kazanc toplami ve sahip telefonu hic okunmaz.
  const canManage = activeShop?.relation !== "staff";

  if (!activeShop) {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-10 text-center">
        <h1 className="text-2xl font-black text-gray-900 mb-4">{t("noShopTitle")}</h1>
        <p className="text-gray-500 mb-8 max-w-xs">{t("noShopDesc")}</p>
      </div>
    );
  }

  const [shopDetail, commission] = await Promise.all([
    prisma.shop.findUnique({
      where: { id: activeShop.id },
      select: {
        capacity: true,
        openingTime: true,
        closingTime: true,
        pricePerDay: true,
        timezone: true,
        image: true,
        latitude: true,
        longitude: true,
      },
    }),
    getEffectiveCommission(),
  ]);
  if (!shopDetail) redirect(`/${locale}/partner`);

  const [result, pricingRules, ownerPhoneRow, monthlyShopViews, totals, sourceStats] =
    await Promise.all([
      bookingService.getPartnerBookings(activeShop.id),
      getPricingRules(),
      canManage
        ? prisma.user.findUnique({ where: { id: actor.id }, select: { phone: true } })
        : Promise.resolve(null),
      analyticsService.getShopViewCountThisMonth(activeShop.id),
      /*
        TOPLAM KAZANC ARTIK LISTEDEN DEGIL, TOPLAMADAN.

        Onceki hal `bookings.reduce(...)` ile hesapliyordu; ama `bookings`
        `getPartnerBookings()`in ILK SAYFASI ve varsayilan limiti 100. Yani
        100'den fazla rezervasyonu olan esnafin ana paneldeki "toplam kazanc"i
        sessizce eksikti ve kazanc sayfasindaki rakamla tutmuyordu.
      */
      canManage
        ? partnerEarningsService.getTotals(activeShop.id, commission.rate)
        : Promise.resolve({ gross: 0 }),
      // Yalniz sayi, tutar yok: personel de gorur.
      bookingSourceService.shopStats(activeShop.id, shopDetail.timezone),
    ]);

  /*
    GUNLUK ENSTANTANE. Panel yalnizca omur boyu toplamlari gosteriyordu; esnafin
    dukkani actiginda sordugu sorularin (bugun kac valiz gelecek, kaci alinacak,
    elimde ne var, bu ay nasil gidiyor) hicbiri ekranda yoktu.
  */
  const pulse = redactPulseForStaff(
    await partnerDashboardService.getSnapshot(activeShop.id, shopDetail.timezone, commission.rate),
    canManage,
  );

  /*
    `activeCount` KALDIRILDI (2026-09-01). Panelde "AKTIF EMANETLER" karti
    olarak duruyordu ve gunluk durum blogu eklenince onun kopyasi haline geldi
    -- "Elinde duran" (valiz) ile yan yana iki farkli sayi gosteriyordu.

    Ayrica ayni kesilme hatasini tasiyordu: `result.items` `getPartnerBookings()`
    in ILK SAYFASI (varsayilan limit 100), yani 100'den fazla rezervasyonu olan
    esnafta sayi sessizce eksikti.
  */
  const bookings = result.items;
  // Yalniz aktif dukkanin bu sayfadaki rezervasyonlari; rozet hatasi paneli dusurmez.
  const unreadCounts = await bookingMessageService
    .unreadCounts(actor, "partner", { bookingIds: bookings.map((b) => b.id) })
    .catch(() => ({}));

  const money = redactMoneyPropsForStaff(
    {
      totalEarnings: totals.gross,
      merchantShareRatio: commission.merchantShareRatio,
      initialPricePerDay: moneyToNumber(shopDetail.pricePerDay) || pricingRules.defaultPricePerDay,
      marketPrice: pricingRules.defaultPricePerDay,
      initialPhone: ownerPhoneRow?.phone ?? "",
      commissionActive: commission.rate > 0,
    },
    canManage,
  );

  return (
    <PartnerClient
      shopId={activeShop.id}
      shopName={activeShop.name}
      totalEarnings={money.totalEarnings}
      merchantShareRatio={money.merchantShareRatio}
      initialCapacity={shopDetail.capacity}
      shopTimeZone={bookingTimeZone(shopDetail)}
      initialPricePerDay={money.initialPricePerDay}
      marketPrice={money.marketPrice}
      bookings={JSON.parse(JSON.stringify(bookings))}
      shops={shops.map((s) => ({ id: s.id, name: s.name }))}
      initialBookingId={initialBookingId}
      initialCheckoutBookingId={initialCheckoutBookingId}
      initialPhone={money.initialPhone}
      requireSeals={pricingRules.requireSealsOnCheckIn}
      /* Depolama hazir degilse check-in fotograf alani hic cizilmez. */
      storageReady={isStorageConfigured()}
      monthlyShopViews={canManage ? monthlyShopViews : 0}
      pulse={pulse}
      capacity={shopDetail.capacity}
      commissionActive={money.commissionActive}
      hasShopImage={!!shopDetail.image}
      hasShopLocation={shopDetail.latitude != null && shopDetail.longitude != null}
      canManage={canManage}
      sourceStats={sourceStats}
      unreadCounts={unreadCounts}
    />
  );
}
