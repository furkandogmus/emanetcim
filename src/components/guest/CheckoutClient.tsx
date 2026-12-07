"use client";

import type { ClosureRange, WeeklyDay } from "@/lib/shop-schedule";
import { Fragment, useEffect, useMemo, useState, useRef } from "react";
import { useLocale, useTranslations } from "next-intl";
import QRCode from "qrcode";
import {
  ChevronLeft,
  CheckCircle2,
  QrCode,
  AlertCircle,
  MapPin,
  User,
  Store,
} from "lucide-react";
import { Link } from "@/i18n/routing";
import BagSelector from "@/components/guest/BagSelector";
import BagProtection from "@/components/guest/BagProtection";
import BagSizeGuide from "@/components/guest/BagSizeGuide";
import CheckoutWhatIsIncluded from "@/components/guest/CheckoutWhatIsIncluded";
import { createBookingAction } from "@/actions/booking";
import { validateReferralCodeAction } from "@/actions/referral";
import { previewCheckoutAction, type CheckoutPreview } from "@/actions/checkout-quote";
import { clearReferralCode, readReferralCode } from "@/lib/referral-capture";
import { markBooked } from "@/lib/pwa-install";
import {
  computeDailyBagLineTotal,
  computeServiceTotalForStay,
  roundedSlotPrices,
} from "@/lib/bag-pricing";
import {
  computeStayDaysFromWindow,
  validateBookingStayWindow,
} from "@/lib/booking-server-price";
import { PLATFORM_TIMEZONE } from "@/lib/datetime-local";
import {
  addDays,
  calendarDaysInclusive,
  dateOnlyFromParam,
  resolveStayWindow,
  todayInZone,
} from "@/lib/stay-days";
import type { PricingRules } from "@/lib/pricing-rules";
import { isInsuranceEnabled } from "@/lib/commerce-context";
import {
  PLAUSIBLE_EVENTS,
  trackPlausibleEvent,
} from "@/lib/plausible-events";
import { TIKTOK_EVENTS, shopContentProps, trackTikTok } from "@/lib/tiktok-pixel";
import { purchaseEventId } from "@/lib/marketing-consent";
import { useKeyboardAware } from "@/lib/hooks/useKeyboardAware";
import WebPushOptIn from "@/components/WebPushOptIn";
import StayDaysPicker from "@/components/guest/StayDaysPicker";
import Money from "@/components/common/Money";
import { foreignDisplayCurrency, formatTryCurrency } from "@/lib/currency";
import { useModalBehavior } from "@/lib/hooks/useModalBehavior";
import { buildCheckoutReturnPath, checkoutAuthHref } from "@/lib/checkout-return-url";
import { useActionErrorText } from "@/lib/use-action-error";
import AppDiscountHint from "@/components/app-promo/AppDiscountHint";
interface CheckoutClientProps {
  shopId: string;
  shopName: string;
  shopAddress: string;
  pricePerDay: number;
  pricingRules: PricingRules;
  isLoggedIn?: boolean;
  initialCheckIn?: string;
  initialCheckOut?: string;
  /** Orta boy (M) valiz sayisi. */
  initialBags?: number;
  initialBagS?: number;
  initialBagXl?: number;
  initialCouponCode?: string;
  /**
   * Dükkanın kendi saat dilimi (`Shop.timezone`). `SlotService` müsaitliği bu
   * dilimde üretiyordu ama checkout her yerde platform varsayılanını (İstanbul)
   * kullanıyordu; İstanbul dışı ilk dükkanda ikisi ayrışır ve misafirin seçtiği
   * saat ile dükkanın gördüğü saat kayar. Dilim uçtan uca tek parametre olarak
   * taşınıyor: sayfa → checkout → ızgara.
   */
  timeZone?: string;
  /** Birakis/alis bu saatlere oturtulur; misafire saat sorulmaz. */
  openingTime?: string | null;
  closingTime?: string | null;
  open247?: boolean;
  weekly?: WeeklyDay[];
  closures?: ClosureRange[];
}

/** URL/taslaktan gelen gunleri gecerli bir araliga ceker; bugun artik olmuyorsa yarina kaydirir. */
function normalizeStayDays(
  drop: string | null,
  pickup: string | null,
  hours: Parameters<typeof resolveStayWindow>[2],
): { drop: string; pickup: string } {
  const today = todayInZone(hours.timeZone ?? PLATFORM_TIMEZONE);
  let d = drop && drop >= today ? drop : today;
  let p = pickup && calendarDaysInclusive(d, pickup) >= 1 ? pickup : d;
  if (!resolveStayWindow(d, p, hours)) {
    const len = calendarDaysInclusive(d, p);
    // Yarindan baslayip ilk gune kadar bak: kapali/izinli gunler atlanir.
    d = addDays(today, 1);
    for (let i = 0; i < 60 && !resolveStayWindow(d, d, hours); i++) d = addDays(d, 1);
    p = addDays(d, Math.max(1, len) - 1);
    for (let i = 0; i < 60 && !resolveStayWindow(d, p, hours); i++) p = addDays(p, 1);
  }
  return { drop: d, pickup: p };
}

export default function CheckoutClient({
  shopId,
  shopName,
  shopAddress,
  pricePerDay,
  pricingRules,
  isLoggedIn = false,
  initialCheckIn,
  initialCheckOut,
  initialBags,
  initialBagS,
  initialBagXl,
  initialCouponCode,
  timeZone = PLATFORM_TIMEZONE,
  openingTime,
  closingTime,
  open247 = false,
  weekly,
  closures,
}: CheckoutClientProps) {
  const hours = useMemo(
    () => ({ openingTime, closingTime, open247, timeZone, weekly, closures }),
    [openingTime, closingTime, open247, timeZone, weekly, closures],
  );
  const t = useTranslations("Guest");
  const tCommon = useTranslations("Common");
  const errorText = useActionErrorText();
  const locale = useLocale();
  const { keyboardHeight } = useKeyboardAware();
  const slot = roundedSlotPrices(pricePerDay, pricingRules);
  const priceS = slot.s;
  const priceM = slot.m;
  const priceXl = slot.xl;

  const [step, setStep] = useState(1);
  const [showAuthModal, setShowAuthModal] = useState(false);
  /**
   * Modal klavye davranışı: Escape kapatır, arka plan kaydırması kilitlenir,
   * kapanınca odak açan öğeye döner. Bu modal dönüşüm yolunun ortasında.
   */
  const modalRef = useRef<HTMLDivElement>(null);
  useModalBehavior({
    open: showAuthModal,
    onClose: () => setShowAuthModal(false),
    ref: modalRef,
  });

  const [bagS, setBagS] = useState(initialBagS ?? 0);
  const [bagM, setBagM] = useState(initialBags ?? 1);
  const [bagXl, setBagXl] = useState(initialBagXl ?? 0);

  const [stay, setStay] = useState(() =>
    normalizeStayDays(dateOnlyFromParam(initialCheckIn), dateOnlyFromParam(initialCheckOut), hours),
  );
  const dropDate = stay.drop;
  const pickupDate = stay.pickup;

  useEffect(() => {
    trackPlausibleEvent(PLAUSIBLE_EVENTS.CheckoutStarted, { shopId });
    trackTikTok(TIKTOK_EVENTS.InitiateCheckout, { ...shopContentProps(shopId, shopName), currency: "TRY" });
  }, [shopId, shopName]);

  /*
    GUN BAZLI: misafir yalnizca gun secer. Sunucunun istedigi pencere dukkanin
    saatlerinden turetilir (bkz. `resolveStayWindow`); fiyat gun sayisindan.
  */
  const stayWindow = resolveStayWindow(dropDate, pickupDate, hours);
  const checkInDate = stayWindow?.checkIn ?? null;
  const checkOutDate = stayWindow?.checkOut ?? null;
  const windowOk =
    checkInDate !== null &&
    checkOutDate !== null &&
    validateBookingStayWindow(checkInDate, checkOutDate, pricingRules);

  const billableDays =
    checkInDate && checkOutDate
      ? computeStayDaysFromWindow(checkInDate, checkOutDate, pricingRules)
      : 1;
  const displayBillableDays = windowOk ? billableDays : null;

  const [isProcessing, setIsProcessing] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bookingId, setBookingId] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [couponCode, setCouponCode] = useState(initialCouponCode ?? "");
  const [referralCode, setReferralCode] = useState("");
  const [referralPct, setReferralPct] = useState<number | null>(null);
  const [referralReason, setReferralReason] = useState<string | null>(null);

  /* URL bir secim tasiyorsa (giris donusu, arama baglantisi) eski taslak onu ezmez. */
  const urlCarriesSelection = [
    initialCheckIn,
    initialCheckOut,
    initialBagS,
    initialBags,
    initialBagXl,
    initialCouponCode,
  ].some((v) => v !== undefined);

  // Restore draft from localStorage on mount
  useEffect(() => {
    if (urlCarriesSelection) return;
    const saved = localStorage.getItem(`bagajpark_checkout_draft_${shopId}`);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        setTimeout(() => {
          if (parsed.bagS !== undefined) setBagS(parsed.bagS);
          if (parsed.bagM !== undefined) setBagM(parsed.bagM);
          if (parsed.bagXl !== undefined) setBagXl(parsed.bagXl);
          // Eski taslaklar saatli (`checkInLocal`) tutuyordu; gun kismi yeterli.
          const d = dateOnlyFromParam(parsed.dropDate ?? parsed.checkInLocal);
          const p = dateOnlyFromParam(parsed.pickupDate ?? parsed.checkOutLocal);
          if (d || p) setStay(normalizeStayDays(d, p, hours));
          if (parsed.couponCode !== undefined) setCouponCode(parsed.couponCode);
        }, 0);
      } catch (e) {
        console.error("Failed to parse saved checkout draft", e);
      }
    }
  }, [shopId, hours, urlCarriesSelection]);

  // Davet linkinden gelen kod (`?ref=`, bkz. `referral-capture.ts`)
  useEffect(() => {
    const stored = readReferralCode();
    if (stored) setTimeout(() => setReferralCode(stored), 0);
  }, []);

  /*
    Davet kodu onizlemesi: sunucudaki kuralla (`ReferralService.check`) ayni
    cevap. Kupon girildiyse referans uygulanmaz -- sunucu da uygulamaz.
  */
  const referralInput = referralCode.trim();
  const couponEntered = couponCode.trim() !== "";
  useEffect(() => {
    if (!referralInput || couponEntered) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void validateReferralCodeAction(referralInput)
        .then((res) => {
          if (cancelled) return;
          setReferralPct(res.valid ? res.discountPct : null);
          setReferralReason(res.valid ? null : (res.reason ?? "invalid_code"));
        })
        .catch(() => {
          if (!cancelled) setReferralPct(null);
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [referralInput, couponEntered]);
  const referralActive = referralInput !== "" && !couponEntered && referralPct !== null;

  // Save draft to localStorage when inputs change
  useEffect(() => {
    localStorage.setItem(
      `bagajpark_checkout_draft_${shopId}`,
      JSON.stringify({
        bagS,
        bagM,
        bagXl,
        dropDate,
        pickupDate,
        couponCode,
      })
    );
  }, [shopId, bagS, bagM, bagXl, dropDate, pickupDate, couponCode]);

  const dailyLine = computeDailyBagLineTotal(
    pricePerDay,
    bagS,
    bagM,
    bagXl,
    pricingRules
  );
  const totalPrice =
    windowOk && checkInDate && checkOutDate
      ? computeServiceTotalForStay(
          pricePerDay,
          bagS,
          bagM,
          bagXl,
          billableDays,
          pricingRules
        )
      : 0;
  const insuranceFee = totalPrice > 0 ? pricingRules.insuranceFeeTry : 0;
  const subtotal = totalPrice + insuranceFee;
  /*
    Toplam SUNUCUDAN (`previewCheckoutAction`, mobil `checkout/quote` ile ayni
    govde): kupon, davet ve araci indirimi tek kuralla. Rezervasyon bu toplami
    `expectedTotal` olarak gonderir; sunucu farkli hesaplarsa yazmaz. Eskiden
    kupon satiri hic gorunmuyordu ve dusen kupon sessizce tam fiyata donuyordu.
  */
  const [preview, setPreview] = useState<{ key: string; result: CheckoutPreview } | null>(null);
  // `price_changed` sonrasi ayni sepet icin onizlemeyi yeniden ister.
  const [previewNonce, setPreviewNonce] = useState(0);
  const previewKey =
    windowOk && checkInDate && checkOutDate && bagS + bagM + bagXl > 0
      ? JSON.stringify([
          shopId,
          bagS,
          bagM,
          bagXl,
          checkInDate.toISOString(),
          checkOutDate.toISOString(),
          couponCode.trim(),
          couponEntered ? "" : referralInput,
        ])
      : null;
  const fetchPreview = (key: string) => {
    const [, s, m, xl, ci, co, cc, rc] = JSON.parse(key) as [string, number, number, number, string, string, string, string];
    return previewCheckoutAction({
      shopId,
      bagCountS: s,
      bagCountM: m,
      bagCountXl: xl,
      checkInTime: new Date(ci),
      checkOutTime: new Date(co),
      couponCode: cc || undefined,
      referralCode: rc || undefined,
    });
  };
  useEffect(() => {
    if (!previewKey) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void fetchPreview(previewKey)
        .then((result) => {
          if (!cancelled) setPreview({ key: previewKey, result });
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchPreview yalnizca shopId'ye bagli
  }, [previewKey, shopId, previewNonce]);
  const serverPriced =
    previewKey && preview?.key === previewKey && preview.result.ok ? preview.result : null;
  const shownDiscount = serverPriced?.discount ?? null;
  const affiliateDiscount = shownDiscount?.kind === "affiliate" ? shownDiscount : null;
  const couponDiscount = shownDiscount?.kind === "coupon" ? shownDiscount : null;
  const referralDiscount = shownDiscount?.kind === "referral" ? shownDiscount : null;
  // Onizleme gelene kadar indirimsiz ara toplam (yaklasik) gosterilir; rezervasyon onizlemesiz gitmez.
  const grandTotal = serverPriced ? serverPriced.total : subtotal;
  /* Kupon alaninin altindaki acik durum: gecersiz kod tam fiyata sessizce dusmez. */
  const couponNotice = !couponEntered || !serverPriced
    ? null
    : couponDiscount
      ? { ok: true, text: t("checkoutCouponApplied") }
      : serverPriced.codeStatus === "min_price" && serverPriced.minPrice != null
        ? { ok: false, text: t("checkoutCouponMinPrice", { amount: formatTryCurrency(serverPriced.minPrice, locale) }) }
        : affiliateDiscount
          ? { ok: false, text: t("checkoutCouponNotCombinable") }
          : { ok: false, text: t("checkoutCouponInvalid") };
  const insuranceEnabled = isInsuranceEnabled(pricingRules);

  const totalBags = bagS + bagM + bagXl;

  /* Giris/kayittan bu ekrana, ayni secimle donulur (kupon dahil). */
  const authReturnPath = buildCheckoutReturnPath(locale, shopId, {
    checkIn: dropDate,
    checkOut: pickupDate,
    bagS,
    bagM,
    bagXl,
    couponCode,
  });

  const handleBooking = async (skipAuthCheck = false) => {
    if (!isLoggedIn && !skipAuthCheck) {
      setShowAuthModal(true);
      return;
    }

    if (!checkInDate || !checkOutDate || !windowOk) {
      setError(
        t("checkoutDatesInvalid", { max: pricingRules.maxStayDays })
      );
      return;
    }

    setIsProcessing(true);
    setError(null);

    /*
      Gosterilen toplam sunucu onizlemesi olmali. Onizleme henuz gelmediyse
      simdi alinir; ekrandakinden farkliysa misafir yeni toplami gorup yeniden onaylar.
    */
    let quoted = serverPriced;
    if (!quoted && previewKey) {
      const fresh = await fetchPreview(previewKey).catch(() => null);
      if (fresh) setPreview({ key: previewKey, result: fresh });
      if (!fresh || !fresh.ok) {
        setIsProcessing(false);
        setError(errorText(fresh && !fresh.ok ? fresh.error : undefined, t("checkoutUnexpectedError")));
        return;
      }
      if (Math.abs(fresh.total - grandTotal) > 0.005) {
        setIsProcessing(false);
        setError(errorText("Errors.priceChanged", t("checkoutUnexpectedError")));
        return;
      }
      quoted = fresh;
    }
    if (!quoted) {
      setIsProcessing(false);
      setError(t("checkoutDatesInvalid", { max: pricingRules.maxStayDays }));
      return;
    }

    const result = await createBookingAction({
      shopId,
      bagCountS: bagS,
      bagCountM: bagM,
      bagCountXl: bagXl,
      unitPrice: pricePerDay,
      totalPrice: quoted.total,
      expectedTotal: quoted.total,
      insuranceFee,
      checkInTime: checkInDate,
      checkOutTime: checkOutDate,
      couponCode: couponCode.trim() || undefined,
      referralCode: couponEntered ? undefined : referralInput || undefined,
      // Sunucu `Purchase` olayinin `page` alani; yalnizca pazarlama onayi varsa kullanilir.
      pageUrl: window.location.href,
      referrer: document.referrer || undefined,
    });

    setIsProcessing(false);

    if (result.success && result.bookingId) {
      localStorage.removeItem(`bagajpark_checkout_draft_${shopId}`);
      if (referralActive) clearReferralCode();
      setBookingId(result.bookingId);
      trackPlausibleEvent(PLAUSIBLE_EVENTS.BookingCreated, { shopId });
      // Sunucu ayni `event_id` ile gonderir; TikTok ikisini tek olay sayar.
      trackTikTok(
        TIKTOK_EVENTS.Purchase,
        { value: result.totalPrice, currency: "TRY", ...shopContentProps(shopId, shopName) },
        purchaseEventId(result.bookingId),
      );
      if ("qrCodeToken" in result && result.qrCodeToken) {
        QRCode.toDataURL(result.qrCodeToken, { width: 220, margin: 2 })
          .then(setQrDataUrl)
          .catch(() => setQrDataUrl(null));
      }
      setIsSuccess(true);
      // Ana ekrana ekleme davetinin en anlamli ani: QR artik elde.
      markBooked();
    } else if (!result.success && result.code === "login_required") {
      // `isLoggedIn` ilk yuklemedeki oturum; checkout sirasinda dusmus olabilir.
      setShowAuthModal(true);
      setError(null);
    } else if (!result.success && result.code === "price_changed") {
      // Mobil ile ayni: eski onizleme atilir, toplam yeniden sorulur, misafir yeniden onaylar.
      setPreview(null);
      setPreviewNonce((n) => n + 1);
      setError(errorText(result.error, t("checkoutUnexpectedError")));
    } else if (!result.success) {
      setError(errorText(result.error, t("checkoutUnexpectedError")));
    }
  };

  const goNext = () => {
    setError(null);
    if (step === 1) {
      if (!windowOk) {
        setError(
          t("checkoutDatesInvalid", { max: pricingRules.maxStayDays })
        );
        return;
      }
      if (totalPrice === 0 || totalBags === 0) {
        setError(t("checkoutSelectBagsHint"));
        return;
      }
      setStep(2);
      return;
    }
    if (step === 2) {
      if (!isLoggedIn) {
        setShowAuthModal(true);
        return;
      }
      void handleBooking(true);
    }
  };

  const goBack = () => {
    setError(null);
    if (step > 1) setStep((s) => s - 1);
  };

  const totalSteps = 2;

  /*
    2026-08-24: 1. adimin "devam" butonu valiz secilmeden ya da tarih araligi
    gecersizken `disabled` idi. Disabled buton tiklanamadigi icin `goNext()`
    hic calismiyor, dolayisiyla oradaki `setError(...)` aciklamasi da ekrana
    hic dusmuyordu: kullanici sonuk bir butona bakip nedenini ogrenemiyordu.
    Engelin sebebi artik butonun ustunde pasif bir ipucu olarak yaziyor ve
    `aria-describedby` ile butona baglaniyor. */
  const step1Blocker =
    step === 1
      ? totalBags === 0 || totalPrice === 0
        ? t("checkoutSelectBagsHint")
        : !windowOk
          ? t("checkoutDatesInvalid", { max: pricingRules.maxStayDays })
          : null
      : null;
  const stepLabels = [t("checkoutStep1Short"), t("checkoutStep2Short")];
  if (isSuccess) {
    return (
      <div className="min-h-screen bg-green-600 flex items-center justify-center p-6 text-white text-center">
        <div className="max-w-md w-full flex flex-col items-center gap-8 animate-in fade-in zoom-in duration-500">
          <div className="bg-white/20 p-6 rounded-full">
            <CheckCircle2 size={80} strokeWidth={1.5} />
          </div>
          <div className="flex flex-col gap-2">
            <h1 className="text-3xl font-black tracking-tight">
              {t("requestSent")}
            </h1>
            <p className="text-green-50/80 font-medium">{t("requestSentSub")}</p>
          </div>

          <div className="bg-white text-gray-900 rounded-4xl p-10 w-full shadow-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-full h-2 bg-orange-600"></div>
            <div className="flex flex-col items-center gap-6">
              <div className="bg-gray-50 border-2 border-gray-100 p-8 rounded-3xl flex items-center justify-center min-h-[220px]">
                {qrDataUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={qrDataUrl} alt="QR" className="w-[220px] h-[220px]" />
                ) : (
                  <QrCode size={180} strokeWidth={1} className="text-gray-900" />
                )}
              </div>
              <div className="flex flex-col gap-1 text-center">
                <p className="text-[10px] text-gray-400 font-bold uppercase tracking-[0.2em]">
                  {t("checkoutReservationIdLabel")}
                </p>
                <p className="text-sm font-black tracking-widest text-gray-900">
                  {bookingId.substring(0, 8).toUpperCase()}
                </p>
              </div>
              <div className="w-full h-px bg-gray-100 my-2"></div>
              <div className="flex flex-col gap-1 w-full text-left">
                <p className="text-[10px] text-gray-400 font-bold uppercase">
                  {t("checkoutDeliveryPointLabel")}
                </p>
                <p className="font-bold text-sm">{shopName}</p>
                <p className="text-xs text-gray-500">{shopAddress}</p>
              </div>
            </div>
          </div>

          {/*
            "DUKKANDA ODE" HATIRLATMASI (2026-09-11, rakip analizi). Rezervasyon
            onayi ekrani odeme konusunda hic bir sey soylemiyordu; misafir
            (ozellikle yabanci turist) "kartimdan cekildi mi?" diye merak
            edebilir. Incelenen 6 rakibin TAMAMI online on odeme aliyor, bir
            kismi checkout'ta gizli/ek ucret sikayeti aliyor -- bu bizim
            yapisal, ucretsiz farkimiz, tam da paradan endise edilecek anda
            soylenmeli.
          */}
          <p className="flex items-center justify-center gap-2 text-xs font-bold text-white/80">
            <Store size={14} className="shrink-0" aria-hidden />
            {t("homeTrustBadgePayAtShop")}
          </p>

          <div className="w-full max-w-sm">
            <WebPushOptIn />
          </div>

          <p className="flex flex-wrap items-center justify-center gap-2 text-sm text-white/80">
            <span>{t("checkoutSupportIntro")}</span>
            <Link
              href="/faq"
              className="inline-block py-1.5 -my-1.5 font-bold text-white underline underline-offset-4 hover:text-white"
            >
              {t("checkoutSupportFaq")}
            </Link>
            <span aria-hidden className="text-white/50">
              ·
            </span>
            <Link
              href="/contact"
              className="inline-block py-1.5 -my-1.5 font-bold text-white underline underline-offset-4 hover:text-white"
            >
              {t("checkoutSupportContact")}
            </Link>
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3">
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(shopAddress)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-3 text-sm font-black text-green-700"
            >
              <MapPin size={16} />
              {t("getDirections")}
            </a>
            <Link
              href="/bookings/lookup"
              className="rounded-xl border border-white/30 px-4 py-3 text-sm font-black text-white transition-colors hover:bg-white/10"
            >
              {t("checkoutManageBooking")}
            </Link>
            <Link
              href="/bookings"
              className="rounded-xl border border-white/30 px-4 py-3 text-sm font-black text-white transition-colors hover:bg-white/10"
            >
              {t("myBookings")}
            </Link>
          </div>

          <p className="text-xs text-white/50 max-w-[280px] text-center">
            {t("checkoutFreeCancelUntilDropOff")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col bg-white text-gray-900">
      <header className="p-6 border-b border-gray-50 flex flex-col gap-4 bg-white sticky top-0 z-10">
        <div className="flex items-center gap-4">
          <Link
            href="/search"
            className="p-2 hover:bg-gray-100 rounded-full transition-colors"
          >
            <ChevronLeft size={24} />
          </Link>
          <h1 className="text-xl font-black tracking-tight">{t("checkout")}</h1>
        </div>

        <p className="flex flex-wrap items-center justify-center gap-2 text-xs text-gray-500">
          <span>{t("checkoutSupportIntro")}</span>
          <Link
            href="/faq"
            className="inline-block py-1.5 -my-1.5 font-bold text-orange-600 hover:underline"
          >
            {t("checkoutSupportFaq")}
          </Link>
          <span aria-hidden className="text-gray-300">
            ·
          </span>
          <Link
            href="/contact"
            className="inline-block py-1.5 -my-1.5 font-bold text-orange-600 hover:underline"
          >
            {t("checkoutSupportContact")}
          </Link>
        </p>

        <nav
          className="flex items-center max-w-md mx-auto w-full px-1"
          aria-label={t("checkoutStepsLabel")}
        >
          {stepLabels.map((label, i) => {
            const n = i + 1;
            const active = step === n;
            const done = step > n;
            return (
              <Fragment key={n}>
                <div className="flex flex-col items-center gap-1 flex-1 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-black transition-all shrink-0 ${
                      done
                        ? "bg-green-600 text-white"
                        : active
                          ? "bg-orange-600 text-white ring-4 ring-orange-100"
                          : "bg-gray-100 text-gray-400"
                    }`}
                  >
                    {done ? <CheckCircle2 size={18} /> : n}
                  </div>
                  <span
                    className={`text-[10px] font-black uppercase tracking-tighter text-center truncate w-full ${
                      active ? "text-orange-600" : "text-gray-400"
                    }`}
                  >
                    {label}
                  </span>
                </div>
                {i < totalSteps - 1 && (
                  <div
                    className={`h-0.5 flex-1 mb-6 rounded-full min-w-[8px] mx-0.5 ${
                      step > n ? "bg-green-500" : "bg-gray-200"
                    }`}
                  />
                )}
              </Fragment>
            );
          })}
        </nav>
      </header>

      {/* 2026-09-10: `pb-36 sm:pb-40` (144/160px) 1. adımın footer'ının GERÇEK
          yüksekliğinden küçüktü — footer'a sonradan eklenen çalışan-toplam
          satırı (~40px) + `gap-3` (12px) + `.btn-ui-lg` buton (52px) +
          `calc(env(safe-area-inset-bottom)+6rem)` alt boşluğu (96px+çentik)
          toplamda ~216-250px tutuyor. Kupon kodu alanı (1. adımın en altı) bu
          yarı-saydam footer'ın ALTINDA kalıp dokunulamaz hâle geliyordu — aynı
          çakışma sınıfı, footer'ın kendi alt boşluğu için bir kez daha. */}
      <div className="flex-1 max-w-2xl mx-auto w-full p-4 sm:p-6 flex flex-col gap-8 pb-64 sm:pb-72">
        {step === 1 && (
          <>
            <div>
              <h2 className="text-sm id-eyebrow text-gray-900 mb-4">
                {t("checkoutStep1Title")}
              </h2>
              <div className="flex justify-between items-baseline mb-2">
                <span className="text-xs text-gray-400 font-bold">{shopName}</span>
              </div>
              <div className="flex flex-col gap-4">
                <BagSelector
                  size="s"
                  label={t("smallBag")}
                  sublabel={`S / ${formatTryCurrency(priceS, locale)}`}
                  count={bagS}
                  max={pricingRules.maxBagsPerSlot}
                  onIncrease={() => setBagS((b) => Math.min(pricingRules.maxBagsPerSlot, b + 1))}
                  onDecrease={() => setBagS(Math.max(0, bagS - 1))}
                />
                <BagSelector
                  size="m"
                  label={t("mediumBag")}
                  sublabel={`M/L / ${formatTryCurrency(priceM, locale)}`}
                  count={bagM}
                  max={pricingRules.maxBagsPerSlot}
                  onIncrease={() => setBagM((b) => Math.min(pricingRules.maxBagsPerSlot, b + 1))}
                  onDecrease={() => setBagM(Math.max(0, bagM - 1))}
                />
                <BagSelector
                  size="xl"
                  label={t("xlBag")}
                  sublabel={`XL / ${formatTryCurrency(priceXl, locale)}`}
                  count={bagXl}
                  max={pricingRules.maxBagsPerSlot}
                  onIncrease={() => setBagXl((b) => Math.min(pricingRules.maxBagsPerSlot, b + 1))}
                  onDecrease={() => setBagXl(Math.max(0, bagXl - 1))}
                />
              </div>
            </div>

            <section className="flex flex-col gap-3" data-testid="checkout-stay-days">
              <h2 className="text-sm id-eyebrow text-gray-900">
                {t("stayDuration")}
              </h2>

              <StayDaysPicker
                dropDate={dropDate}
                pickupDate={pickupDate}
                onChange={(d, p) => setStay({ drop: d, pickup: p })}
                minDropDate={normalizeStayDays(null, null, hours).drop}
                maxDays={pricingRules.maxStayDays}
                timeZone={timeZone}
                schedule={hours}
              />

              {!windowOk ? (
                <p className="text-xs font-bold text-orange-600">
                  {t("checkoutDatesInvalid", { max: pricingRules.maxStayDays })}
                </p>
              ) : null}
            </section>

            <section className="flex flex-col gap-2">
              {/* aria-label kaldirildi: gorunur etiketten farkli ad veriyordu (WCAG 2.5.3). */}
              <label htmlFor="checkout-coupon" className="text-xs font-black uppercase text-gray-400">
                {t("checkoutCouponOptional")}
              </label>
              <input
                id="checkout-coupon"
                type="text"
                value={couponCode}
                onChange={(e) => setCouponCode(e.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder={t("checkoutCouponPlaceholder")}
                className="w-full bg-gray-50 border border-gray-100 p-4 rounded-2xl text-sm font-semibold uppercase"
              />
              {couponNotice ? (
                <p
                  data-testid="checkout-coupon-status"
                  className={couponNotice.ok ? "text-xs font-bold text-emerald-700" : "text-xs font-semibold text-amber-700"}
                >
                  {couponNotice.text}
                </p>
              ) : null}
            </section>

            <section className="flex flex-col gap-2">
              <label htmlFor="checkout-referral" className="text-xs font-black uppercase text-gray-400">
                {t("checkoutReferralOptional")}
              </label>
              <input
                id="checkout-referral"
                type="text"
                value={referralCode}
                onChange={(e) => setReferralCode(e.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder={t("checkoutReferralPlaceholder")}
                className="w-full bg-gray-50 border border-gray-100 p-4 rounded-2xl text-sm font-semibold uppercase"
              />
              {referralInput && couponEntered ? (
                <p className="text-xs font-semibold text-gray-500">{t("checkoutReferralNotWithCoupon")}</p>
              ) : referralActive ? (
                <p className="text-xs font-bold text-emerald-700">
                  {t("checkoutReferralApplied", { pct: referralPct })}
                </p>
              ) : referralInput && referralReason ? (
                <p className="text-xs font-semibold text-orange-600">
                  {referralReason === "own_code"
                    ? t("checkoutReferralOwnCode")
                    : referralReason === "not_first_booking"
                      ? t("checkoutReferralFirstBookingOnly")
                      : t("checkoutReferralInvalid")}
                </p>
              ) : null}
            </section>
          </>
        )}

        {step === 2 && (
          <>
            <h2 className="text-sm id-eyebrow text-gray-900">
              {t("checkoutStep2Title")}
            </h2>

            {/*
              2026-08-24: fiyat dokumu bu adimin en altindaydi -- kullanici
              odeme onayindan once koruma metni, "neler dahil" karti ve tam bir
              valiz boyut rehberini kaydirmak zorunda kaliyordu. Bir onay
              adiminda en onemli bilgi ne odedigidir; ozet en basa alindi.
            */}
            <section className="flex flex-col gap-4 rounded-2xl border border-gray-100 bg-gray-50/60 p-4">
              <div className="flex justify-between items-start text-sm">
                <div className="flex flex-col gap-0.5">
                  <span className="text-gray-400 font-medium">
                    {t("checkoutServiceFee")}
                  </span>
                  {billableDays > 1 && (
                    <span className="text-[10px] text-gray-400">
                      <Money amount={dailyLine} /> × {billableDays} {t("daysUnit")}
                    </span>
                  )}
                </div>
                <span className="text-gray-900 font-bold" data-testid="checkout-service-total">
                  <Money amount={totalPrice} />
                </span>
              </div>
              {/* Güvence kapalıyken bu satır "Güvence ve koruma ₺0" diyordu. */}
              {insuranceEnabled ? (
                <div className="flex justify-between items-center text-sm">
                  <span className="text-gray-400 font-medium">
                    {t("checkoutInsuranceLine")}
                  </span>
                  <Money amount={insuranceFee} className="text-gray-900 font-bold" />
                </div>
              ) : null}
              {couponDiscount ? (
                <div className="flex justify-between items-center text-sm" data-testid="checkout-coupon-line">
                  <span className="text-emerald-700 font-medium">
                    {t("checkoutCouponLine", { code: couponDiscount.code })}
                  </span>
                  <span className="text-emerald-700 font-bold">
                    −<Money amount={couponDiscount.amount} />
                  </span>
                </div>
              ) : null}
              {referralDiscount ? (
                <div className="flex justify-between items-center text-sm">
                  <span className="text-emerald-700 font-medium">
                    {t("checkoutReferralLine", { pct: referralPct ?? 0 })}
                  </span>
                  <span className="text-emerald-700 font-bold">
                    −<Money amount={referralDiscount.amount} />
                  </span>
                </div>
              ) : null}
              {affiliateDiscount ? (
                <div className="flex justify-between items-center text-sm" data-testid="checkout-affiliate-line">
                  <span className="text-emerald-700 font-medium">
                    {t("checkoutAffiliateLine", { pct: serverPriced?.affiliatePct ?? 0 })}
                  </span>
                  <span className="text-emerald-700 font-bold">
                    −<Money amount={affiliateDiscount.amount} />
                  </span>
                </div>
              ) : null}
              <div className="flex justify-between items-baseline pt-4 border-t border-gray-100">
                <span className="text-lg font-black text-gray-900 uppercase tracking-tighter">
                  {t("total")}
                </span>
                <span
                  data-testid="checkout-total-amount"
                  className="text-3xl font-black text-orange-600 tracking-tighter"
                >
                  <Money amount={grandTotal} approx />
                </span>
              </div>
              {foreignDisplayCurrency(locale) && (
                <p className="mt-2 text-right text-[11px] text-gray-400">{t("chargedInTryNote")}</p>
              )}
              <AppDiscountHint pct={pricingRules.appBookingDiscountPct} source="web-checkout" className="mt-2 text-right" />
            </section>

            <BagProtection variant="checkout" insuranceEnabled={insuranceEnabled} />

            <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-4 text-xs leading-relaxed text-emerald-800 flex items-center gap-2">
              <span className="text-emerald-600 font-black text-base">✓</span>
              <span className="font-semibold">{t("freeCancellationNote")}</span>
            </div>

            <CheckoutWhatIsIncluded insuranceEnabled={insuranceEnabled} />

            <BagSizeGuide
              prices={{
                s: formatTryCurrency(priceS, locale),
                m: formatTryCurrency(priceM, locale),
                xl: formatTryCurrency(priceXl, locale),
              }}
            />

            <section
              className="rounded-2xl border border-gray-100 bg-gray-50/90 p-4 text-xs leading-relaxed text-gray-600"
              aria-labelledby="checkout-policy-callout"
            >
              <p
                id="checkout-policy-callout"
                className="id-eyebrow text-gray-400"
              >
                {t("checkoutPolicyCalloutTitle")}
              </p>
              <p className="mt-2">{t("checkoutPolicyCalloutBody")}</p>
              <Link
                href="/faq"
                className="mt-3 inline-block text-[11px] font-black uppercase tracking-wider text-orange-600 hover:underline"
              >
                {t("checkoutFaqLink")}
              </Link>
            </section>
          </>
        )}

      </div>

      {/* 2026-08-21: pb 4.5rem (72px) mobil alt navigasyonun gercek yuksekliginden
          (~80px, Playwright ile olculdu) kucuktu -> CTA nav'in ustune biniyordu
          (UX_AUDIT_BOUNCE_COMPARISON P0). 6rem'e cikarildi, ~16px pay birakiyor. */}
      <footer style={{ bottom: keyboardHeight }} className="fixed bottom-0 left-1/2 -translate-x-1/2 max-w-2xl w-full p-4 sm:p-6 pb-[calc(env(safe-area-inset-bottom)+6rem)] bg-white/90 backdrop-blur-xl border-t border-gray-50 flex flex-col gap-3 z-20">
        {/*
          2026-08-24: HATA SON ADIMDA GORUNMUYORDU.

          Bu blok `step === 1` ile kisitliydi. Uye girisi yapmis bir misafir 2.
          adimda "gonder"e bastiginda sunucu hatasi (kapasite dolu, gecersiz
          kupon, slot kapali) `setError(...)` ile yaziliyor ama HICBIR YERDE
          render edilmiyordu -- ne footer'da ne 2. adimin govdesinde. Ekranda
          hicbir sey degismedigi icin akis "tikla, hicbir sey olmuyor"a
          donuyordu; modal icin ayni hata sinifi daha once duzeltilmisti.
          Kisit kaldirildi; modal acikken kendi hatasini gosterdigi icin
          yalnizca o durumda gizleniyor.
        */}
        {error && !showAuthModal && (
          <div
            role="alert"
            className="ui-state ui-state-error flex items-center gap-2 rounded-xl"
          >
            <AlertCircle size={14} className="shrink-0" />
            {error}
          </div>
        )}

        {step === 1 && !error && step1Blocker && (
          <p
            id="checkout-step1-blocker"
            className="ui-state ui-state-empty flex items-center gap-2 rounded-xl"
          >
            <AlertCircle size={14} className="shrink-0" />
            {step1Blocker}
          </p>
        )}

        {/*
          Adim 1'de calisan toplam: kullanici valizi ve sureyi burada seciyor
          ama tutari yalnizca 2. adimda goruyordu. Ucu ogrenmek icin bir adim
          ilerlemek gerekiyordu; ozet CTA'nin hemen ustune alindi.
        */}
        {step === 1 && !step1Blocker && (
          <div className="flex items-center justify-between gap-3 px-1">
            <div className="flex flex-col min-w-0">
              <span className="id-eyebrow text-gray-400">
                {t("total")}
              </span>
              <span className="text-[11px] font-bold text-gray-500 truncate">
                {totalBags} {t("bagsUnit")}
                {displayBillableDays ? ` · ${displayBillableDays} ${t("daysUnit")}` : ""}
              </span>
            </div>
            <span data-testid="checkout-running-total" className="shrink-0">
              <Money
                amount={grandTotal}
                className="text-2xl font-black tracking-tighter text-orange-600"
              />
            </span>
          </div>
        )}
        <div className="flex gap-3">
          {step > 1 && (
            <button
              type="button"
              onClick={goBack}
              className="btn-ui btn-ui-lg btn-ui-ghost flex-1 rounded-3xl"
            >
              {t("checkoutBack")}
            </button>
          )}
          {step < totalSteps ? (
            <button
              type="button"
              data-testid="checkout-footer-primary"
              onClick={goNext}
              aria-describedby={
                step === 1 && !error && step1Blocker
                  ? "checkout-step1-blocker"
                  : undefined
              }
              disabled={
                step === 1 && (!windowOk || totalPrice === 0)
              }
              className="btn-ui btn-ui-lg btn-ui-primary flex-1 rounded-3xl bg-gray-900 hover:bg-gray-800 shadow-xl shadow-gray-200"
            >
              {step === 1 ? t("checkoutContinue") : t("sendRequest")}
            </button>
          ) : (
            <button
              type="button"
              data-testid="checkout-footer-primary"
              onClick={() => void handleBooking()}
              /*
                `!windowOk` de kontrol ediliyor: 1. adımdaki "devam" butonu bunu
                kontrol ediyordu ama son gönder butonu etmiyordu. Kullanıcı son
                adımda tarihi geçersiz bir aralığa çevirdiğinde buton etkin
                görünüyor, tıklayınca hata veriyordu — akış "tıkla, reddedil"e
                dönüyordu. Sunucu doğrulaması zaten vardı; sorun arayüzün yanlış
                söylemesiydi.
              */
              disabled={totalPrice === 0 || isProcessing || !windowOk}
              className="btn-ui btn-ui-lg btn-ui-primary flex-1 rounded-3xl bg-gray-900 hover:bg-gray-800 shadow-xl shadow-gray-200"
            >
              {isProcessing ? (
                <div className="w-5 h-5 border-2 border-white/20 border-t-white rounded-full animate-spin"></div>
              ) : (
                <CheckCircle2 size={20} />
              )}
              {t("sendRequest")}
            </button>
          )}
        </div>
      </footer>

      {showAuthModal && (
        <div ref={modalRef} className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[100] flex items-center justify-center p-4 animate-fade-in" onClick={() => setShowAuthModal(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t("checkoutLoginRequiredTitle")}
            className="relative bg-white rounded-3xl shadow-2xl border border-gray-100 max-w-md w-full overflow-hidden p-8 animate-slide-up text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="absolute top-0 left-0 right-0 h-2 bg-gradient-to-r from-orange-500 to-amber-500" />
            
            <button
              onClick={() => setShowAuthModal(false)}
              className="absolute top-6 right-6 text-gray-400 hover:text-gray-900 transition-colors p-1.5 rounded-full hover:bg-gray-50 cursor-pointer"
              aria-label={tCommon("close")}
            >
              <ChevronLeft size={20} className="rotate-180" />
            </button>

            <div className="mx-auto w-12 h-12 bg-orange-50 text-orange-600 rounded-2xl flex items-center justify-center mb-6 border border-orange-100 shadow-md shadow-orange-50">
              <User size={24} />
            </div>

            <h3 className="text-xl font-black text-gray-900 tracking-tight mb-3">
              {t("checkoutLoginRequiredTitle")}
            </h3>

            <p className="text-sm font-semibold text-gray-500 leading-relaxed mb-6">
              {t("checkoutLoginRequiredHint")}
            </p>

            <div className="flex flex-col gap-3 mt-3">
              <div className="flex gap-2">
                <Link
                  href={checkoutAuthHref("login", authReturnPath)}
                  className="flex-1 bg-orange-600 hover:bg-orange-700 text-white py-3 px-4 rounded-2xl font-bold text-xs text-center transition-all"
                >
                  {t("authModalLogin")}
                </Link>
                <Link
                  href={checkoutAuthHref("register", authReturnPath)}
                  className="flex-1 bg-gray-50 hover:bg-gray-100 text-gray-700 py-3 px-4 rounded-2xl font-bold text-xs text-center transition-all"
                >
                  {t("authModalRegister")}
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
