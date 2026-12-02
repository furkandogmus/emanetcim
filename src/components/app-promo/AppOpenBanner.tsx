"use client";

import { useCallback, useState } from "react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  APP_OPEN_BANNER_STORAGE_KEY,
  appOpenBannerTarget,
  type AppStoreTarget,
} from "@/lib/app-stores-shared";
import { useAppStoreInfo } from "@/lib/hooks/useAppStoreInfo";
import { useStandaloneMode } from "@/lib/hooks/useStandaloneMode";

function readClosedAt(): number | null {
  try {
    const v = Number(localStorage.getItem(APP_OPEN_BANNER_STORAGE_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

function writeClosedAt(): void {
  try {
    localStorage.setItem(APP_OPEN_BANNER_STORAGE_KEY, String(Date.now()));
  } catch {
    /* depolama kapali: bant bu sayfada kapanir, sonraki ziyarette yine cikar */
  }
}

/**
 * Telefonda siteye gelen ziyaretciye "uygulamada ac / siteden devam et" karti.
 * Kim, nerede: `appOpenBannerTarget`. Ustte degil altta: yukleme sonrasi ustte acilan
 * serit sayfayi asagi iterdi (CLS); alt gezinme cubugunun ustundeki PWA davetinin
 * yerini alir, PWA daveti magaza yayindayken zaten cikmaz. 9.5rem: sagdaki Crisp sohbet
 * dugmesi (5.5rem + 3.5rem) ortulmesin.
 */
export default function AppOpenBanner() {
  const t = useTranslations("AppOpenBanner");
  const pathname = usePathname() ?? "";
  const { isStandalone } = useStandaloneMode();
  const info = useAppStoreInfo();
  const [closed, setClosed] = useState(false);
  // Ilk cizimde bir kez okunur; sunucuda localStorage yok (null), ama `loaded` orada hep false.
  const [{ closedAt, now }] = useState(() => ({ closedAt: readClosedAt(), now: Date.now() }));

  const close = useCallback(() => {
    writeClosedAt();
    setClosed(true);
  }, []);

  // `loaded` yalnizca istemcide, istek dondukten sonra true: navigator ve localStorage burada guvenli.
  const target: AppStoreTarget | null =
    info.loaded && !closed
      ? appOpenBannerTarget({
          userAgent: navigator.userAgent,
          flags: info,
          pathname,
          closedAt,
          now,
          standalone: isStandalone,
        })
      : null;

  if (!target) return null;

  return (
    <div
      className="fixed inset-x-3 z-[46] bottom-[calc(9.5rem+env(safe-area-inset-bottom)+var(--consent-h,0px))] md:hidden"
      role="region"
      aria-labelledby="app-open-banner-title"
      data-testid="app-open-banner"
    >
      <div className="flex items-center gap-3 rounded-2xl border border-gray-100 bg-white p-3 shadow-xl shadow-gray-200/50">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-orange-50">
          <Image src="/brand/logo-mark.svg" alt="" width={28} height={28} unoptimized className="h-7 w-7" />
        </span>
        <div className="min-w-0 flex-1">
          <p id="app-open-banner-title" className="text-sm font-bold text-gray-900">
            {t("title")}
          </p>
          <p className="text-xs leading-snug text-gray-600">
            {info.appDiscountPct > 0 ? t("bodyDiscount", { pct: info.appDiscountPct }) : t("body")}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <a
            href={`/app?kaynak=web-mobil-bant&magaza=${target}`}
            onClick={close}
            className="rounded-full bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-700"
          >
            {t("open")}
          </a>
          <button
            type="button"
            onClick={close}
            className="px-1 text-xs text-gray-500 underline-offset-2 hover:underline"
          >
            {t("continueWeb")}
          </button>
        </div>
      </div>
    </div>
  );
}
