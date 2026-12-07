import { loadScheduleParts } from "@/services/ShopScheduleService";
import { formatDateInZone, bookingTimeZone } from "@/lib/format-datetime";
import { auth } from "@/auth";
import prisma from "@/lib/db";
import { notFound, redirect } from "next/navigation";
import {
  Calendar,
  Package,
  MapPin,
  CheckCircle2,
  Clock,
  ChevronLeft,
  Hash,
} from "lucide-react";
import { Link } from "@/i18n/routing";
import { getTranslations, setRequestLocale } from "next-intl/server";
import PrintButton from "@/components/guest/PrintButton";
import BagPhotos from "@/components/bag-photos/BagPhotos";
import BookingChat from "@/components/booking-messages/BookingChat";
import { bookingMessageService } from "@/services/BookingMessageService";
import BookingQrDisplay from "@/components/guest/BookingQrDisplay";
import BookingDetailActions from "@/components/guest/BookingDetailActions";
import { moneyToNumber } from "@/lib/money";
import { getPricingRules } from "@/lib/platform-settings";
import BookingDetailModifySection from "@/components/guest/BookingDetailModifySection";
import BagRevisionApproval, { type PendingBagRevisionInfo } from "@/components/guest/BagRevisionApproval";
import type { Metadata } from "next";
import { bcp47ForUiLocale } from "@/lib/intl-locale";
import { formatTryCurrency } from "@/lib/currency";
import { bookingShortCode } from "@/lib/booking-code";
import { isBookingExpired, isNotDroppedStatus } from "@/lib/booking-closure";
import { guestLateNotice } from "@/lib/late-dropoff";
import { buildCheckoutReturnPath } from "@/lib/checkout-return-url";
import { formatTimeInZone } from "@/lib/format-datetime";
import ExpiredBookingPanel from "@/components/guest/ExpiredBookingPanel";
import WalletButtons from "@/components/guest/WalletButtons";
import { walletPassService } from "@/services/WalletPassService";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Guest" });
  return {
    title: t("bookingDetailMetaTitle"),
    robots: { index: false, follow: false },
  };
}

/**
 * Booking Detail Page - Rezervasyon Detayı (Server Component)
 * Responsive, minimalist and print-friendly design using plain Tailwind.
 */
export default async function BookingDetailPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;

  setRequestLocale(locale);
  const session = await auth();
  const t = await getTranslations("Guest");
  const dateLocale = bcp47ForUiLocale(locale);

  if (!session?.user?.id) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/bookings/${id}`);
  }

  const [booking, pricingRules] = await Promise.all([
    prisma.booking.findUnique({
      where: { id },
      select: {
        id: true, guestId: true, shopId: true, checkInTime: true, checkOutTime: true,
        totalPrice: true, bagCountS: true, bagCountM: true, bagCountXl: true,
        status: true, qrCodeToken: true, createdAt: true, pendingBagRevision: true,
        checkedInAt: true, lateHoldUntil: true,
        shop: { select: { name: true, pricePerDay: true, address: true, latitude: true, longitude: true, timezone: true, openingTime: true, closingTime: true, open247: true, owner: { select: { phone: true } } } },
        seals: { orderBy: { bagIndex: "asc" } },
      },
    }),
    getPricingRules(),
  ]);

  const scheduleParts = booking
    ? (await loadScheduleParts([booking.shopId], new Date().toISOString().slice(0, 10))).get(booking.shopId)
    : undefined;
  const isAdmin = session?.user?.role === 'ADMIN';
  const isOwner = booking?.guestId === session?.user?.id;

  if (!booking || (!isOwner && !isAdmin)) {
    notFound();
  }

  /*
    DEFECT_BACKLOG D5: yalnizca FIYAT ARTIRAN bir oneri misafirin onayini
    bekler -- azaltan bir oneri esnaf tarafindan zaten dogrudan uygulanabilir
    (bkz. bag-revision.ts kapisi), burada gosterilmesine gerek yok.
  */
  const pendingRevision = booking.pendingBagRevision as Partial<PendingBagRevisionInfo> | null;
  const revisionAwaitingApproval: PendingBagRevisionInfo | null =
    pendingRevision &&
    typeof pendingRevision.extraAmount === "number" &&
    pendingRevision.extraAmount > 0 &&
    typeof pendingRevision.bagCountS === "number" &&
    typeof pendingRevision.bagCountM === "number" &&
    typeof pendingRevision.bagCountXl === "number" &&
    typeof pendingRevision.newTotal === "number" &&
    typeof pendingRevision.previousTotal === "number"
      ? (pendingRevision as PendingBagRevisionInfo)
      : null;

  const isPaidFlow =
    booking.status === "PAID" ||
    booking.status === "CHECKED_IN" ||
    booking.status === "CHECKED_OUT";
  const confirmedAtShop = booking.status === "APPROVED";
  const waitingShop = booking.status === "WAITING_APPROVAL";
  // Liste (BookingsClient) ile ayni kume: onay bekleyen talep de iptal edilebilir.
  /*
    Mobil ile ayni iki kural (`isBookingExpired`, `guestLateNotice`): suresi dolan
    rezervasyonda QR, degistir ve iptal gizlenir, yerine "yeniden rezervasyon" ve
    "kapat" gelir; gec kalan misafir otomatik kapanisi ya da esnafin bekletmesini gorur.
  */
  const now = new Date();
  const expired = isBookingExpired(booking, now);
  const late = expired ? null : guestLateNotice(booking, now);
  const tParity = await getTranslations("GuestBookingParity");
  // Mesajlasma yalniz rezervasyon sahibine ve bayrak aciksa; yonetici konusmayi yonetici sayfasinda okur.
  const messagingOn = isOwner && (await bookingMessageService.isEnabledForBooking(booking).catch(() => false));
  const shopZone = bookingTimeZone(booking.shop);
  const lateTime = late
    ? formatTimeInZone(late.holdUntil ?? late.closeAt, { locale: dateLocale, timeZone: shopZone })
    : null;
  const rebookHref = buildCheckoutReturnPath(locale, booking.shopId, {
    bagS: booking.bagCountS,
    bagM: booking.bagCountM,
    bagXl: booking.bagCountXl,
  });
  const canCancel = !expired && isNotDroppedStatus(booking.status);
  // Kart misafirin cuzdanina girer: yonetici goruntulemesinde dugme yok.
  const walletLinks = isOwner && !expired ? await walletPassService.linksForVerifiedOwner(booking) : [];

  return (
    <div className="min-h-screen bg-gray-50 pt-32 pb-20 px-6 font-sans">
      <div className="max-w-md mx-auto flex flex-col gap-6 print-area">
        {/*
          `print:hidden` -- YAZDIRILAN FIS temiz olsun.

          `.print-area` butun sutunu sariyor (bkz. globals.css `@media print`),
          yani buradaki her sey kagida basiliyordu: geri baglantisi, iptal/
          degistir dugmeleri ve "Fisi indir" dugmesinin kendisi. Fis otelde ya
          da havalimaninda basilip esnafa gosterilen bir BELGE; ustunde
          islemez dugmeler olmasi onu belge olmaktan cikariyor -- ozellikle
          basili bir "Iptal et" dugmesi kafa karistirici.
        */}
        <Link
          href="/bookings"
          className="print:hidden inline-flex items-center gap-2 text-xs id-eyebrow text-gray-400 hover:text-orange-600"
        >
          <ChevronLeft size={16} aria-hidden />
          {t("backToBookings")}
        </Link>

        {expired && (
          <div className="print:hidden">
            <ExpiredBookingPanel
              bookingId={booking.id}
              rebookHref={rebookHref}
              canClose={isNotDroppedStatus(booking.status)}
            />
          </div>
        )}

        {late && lateTime && (
          <div
            role="status"
            data-testid="late-dropoff-banner"
            className={`print:hidden rounded-4xl border p-5 ${late.holdUntil ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}
          >
            <p className="font-bold text-gray-900">
              {late.holdUntil ? tParity("partnerWaitingTitle") : tParity("lateTitle")}
            </p>
            <p className="text-sm text-gray-700">
              {late.holdUntil
                ? tParity("lateDropoffHold", { time: lateTime })
                : tParity("lateDropoff", { time: lateTime })}
            </p>
          </div>
        )}

        {/* Status header */}
        <div className="flex flex-col items-center text-center gap-2 mb-4">
          {isPaidFlow ? (
            <>
              <div className="w-16 h-16 bg-green-100 text-green-600 rounded-full flex items-center justify-center mb-2">
                <CheckCircle2 size={32} />
              </div>
              <h1 className="text-2xl font-black text-gray-900">{t("bookingSuccess")}</h1>
              <p className="text-gray-500 text-sm font-medium px-8">{t("showToPartner")}</p>
            </>
          ) : confirmedAtShop ? (
            <>
              <div className="w-16 h-16 bg-orange-100 text-orange-600 rounded-full flex items-center justify-center mb-2">
                <CheckCircle2 size={32} />
              </div>
              <h1 className="text-2xl font-black text-gray-900">{t("bookingDetailPayAtShopTitle")}</h1>
              <p className="text-gray-500 text-sm font-medium px-8">{t("bookingDetailPayAtShopSub")}</p>
            </>
          ) : waitingShop ? (
            <>
              <div className="w-16 h-16 bg-orange-100 text-orange-600 rounded-full flex items-center justify-center mb-2">
                <Clock size={32} />
              </div>
              <h1 className="text-2xl font-black text-gray-900">{t("bookingDetailWaitingTitle")}</h1>
              <p className="text-gray-500 text-sm font-medium px-8">{t("requestSentSub")}</p>
            </>
          ) : (
            <>
              <div className="w-16 h-16 bg-gray-100 text-gray-600 rounded-full flex items-center justify-center mb-2">
                <Package size={32} />
              </div>
              <h1 className="text-2xl font-black text-gray-900">{t("bookingDetailMetaTitle")}</h1>
            </>
          )}
        </div>

        {/* QR & ID Card */}
        {(isPaidFlow || confirmedAtShop) && !expired ? (
        <div className="bg-white rounded-4xl p-8 shadow-xl shadow-gray-200/50 border border-gray-100 flex flex-col items-center gap-6">
           <BookingQrDisplay token={booking.qrCodeToken} />
           <div className="text-center">
              <p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.3em] mb-1">{t("bookingCodeLabel")}</p>
              <code className="text-xl font-mono font-black text-orange-600 tracking-widest">{bookingShortCode(booking.id)}</code>
           </div>
           <div className="print:hidden w-full">
             <WalletButtons links={walletLinks} />
           </div>
        </div>
        ) : (
          <div className="rounded-4xl border border-gray-100 bg-white p-6 text-center shadow-sm">
            <p className="id-eyebrow text-gray-400">{t("bookingCodeLabel")}</p>
            <code className="mt-2 block text-lg font-mono font-black text-orange-600 tracking-widest">
              {bookingShortCode(booking.id)}
            </code>
            <p className="mt-3 text-xs font-medium text-gray-500">{t("bookingDetailQrAfterPayment")}</p>
          </div>
        )}

        {/* Details Card */}
        <div className="bg-white rounded-4xl p-8 shadow-xl shadow-gray-200/50 border border-gray-100 flex flex-col gap-6">
           <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-orange-50 text-orange-600 rounded-2xl flex items-center justify-center">
                 <MapPin size={24} />
              </div>
              <div className="flex-1">
                 <p className="id-eyebrow text-gray-400 leading-none mb-1">{t("depositPointLabel")}</p>
                 <h3 className="font-bold text-gray-900 leading-tight">{booking.shop.name}</h3>
              </div>
           </div>

           <div className="grid grid-cols-2 gap-4">
              <div className="p-4 bg-gray-50 rounded-2xl">
                 <div className="flex items-center gap-2 mb-1">
                    <Calendar size={14} className="text-gray-400" />
                    <span className="id-eyebrow text-gray-400">{t("checkIn")}</span>
                 </div>
                 <p className="text-sm font-bold text-gray-900">{formatDateInZone(booking.checkInTime, { locale: dateLocale, timeZone: bookingTimeZone(booking.shop) })}</p>
              </div>
              <div className="p-4 bg-gray-50 rounded-2xl">
                 <div className="flex items-center gap-2 mb-1">
                    <Calendar size={14} className="text-gray-400" />
                    <span className="id-eyebrow text-gray-400">{t("checkOut")}</span>
                 </div>
                 <p className="text-sm font-bold text-gray-900">{formatDateInZone(booking.checkOutTime, { locale: dateLocale, timeZone: bookingTimeZone(booking.shop) })}</p>
              </div>
           </div>

           <div className="flex items-center justify-between p-4 bg-orange-600 text-white rounded-2xl shadow-lg shadow-orange-100">
              <div className="flex items-center gap-3">
                 <Package size={20} />
                 <span className="font-bold">{booking.bagCountS + booking.bagCountM + booking.bagCountXl} {t("bagsUnit")}</span>
              </div>
              <span className="font-black text-lg">
                {formatTryCurrency(moneyToNumber(booking.totalPrice), locale)}
              </span>
           </div>
        </div>

        {booking.seals && booking.seals.length > 0 ? (
          <div className="flex flex-col gap-4 rounded-4xl border border-orange-100 bg-orange-50/40 p-8 shadow-sm">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-orange-100 text-orange-700">
                <Hash size={22} aria-hidden />
              </div>
              <div>
                <p className="id-eyebrow text-orange-800/80">
                  {t("guestSealNumbersTitle")}
                </p>
                <p className="text-xs font-medium text-gray-600">{t("guestSealNumbersHint")}</p>
              </div>
            </div>
            <ul className="flex flex-col gap-2">
              {booking.seals.map((s) => (
                <li
                  key={s.id}
                  className="flex items-center justify-between rounded-2xl border border-orange-100/80 bg-white px-4 py-3 text-sm"
                >
                  <span className="font-bold text-gray-800">
                    {t("guestSealRow", {
                      index: s.bagIndex,
                      size: s.bagSize,
                    })}
                  </span>
                  <span className="font-mono text-base font-black text-orange-600 tabular-nums">
                    #{s.sealNumber}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="print:hidden">
          <BagPhotos bookingId={booking.id} audience={isAdmin && !isOwner ? "admin" : "guest"} />
        </div>

        {messagingOn && (
          <div className="print:hidden">
            <BookingChat bookingId={booking.id} audience="guest" timeZone={bookingTimeZone(booking.shop)} />
          </div>
        )}

        {revisionAwaitingApproval && (
          <div className="print:hidden">
            <BagRevisionApproval bookingId={booking.id} revision={revisionAwaitingApproval} />
          </div>
        )}

        {!expired && <BookingDetailModifySection
          booking={JSON.parse(
            JSON.stringify({
              id: booking.id,
              bagCountS: booking.bagCountS,
              bagCountM: booking.bagCountM,
              bagCountXl: booking.bagCountXl,
              checkInTime: booking.checkInTime,
              checkOutTime: booking.checkOutTime,
              totalPrice: booking.totalPrice,
              status: booking.status,
              shop: {
                name: booking.shop.name,
                pricePerDay: booking.shop.pricePerDay,
                timezone: booking.shop.timezone,
                openingTime: booking.shop.openingTime,
                closingTime: booking.shop.closingTime,
                open247: booking.shop.open247,
                weekly: scheduleParts?.weekly ?? [],
                closures: scheduleParts?.closures ?? [],
              },
            })
          )}
          pricingRules={JSON.parse(JSON.stringify(pricingRules))}
        />}

        <div className="print:hidden">
          <BookingDetailActions
            bookingId={booking.id}
            canCancel={canCancel}
            checkInIso={booking.checkInTime.toISOString()}
            checkOutIso={booking.checkOutTime.toISOString()}
            shopName={booking.shop.name}
            shopAddress={booking.shop.address}
            shopLat={booking.shop.latitude}
            shopLng={booking.shop.longitude}
            shopPhone={booking.shop.owner?.phone ?? null}
          />
        </div>

        <div className="print:hidden">
          <PrintButton label={t('downloadReceipt')} />
        </div>
      </div>
    </div>
  );
}
