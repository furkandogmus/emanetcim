"use client";

import { useEffect, useState } from "react";
// Tam dil dosyaları her sayfanın paketine ~760 KB ekliyordu; yalnızca üç metin.
import GLOBAL_ERROR_COPY from "./global-error-copy.json";
import { isRtlLocale } from "@/i18n/locales";
const UI_LOCALES = [
  "tr",
  "en",
  "de",
  "fr",
  "ja",
  "fa",
  "ru",
  "ar",
] as const;

type UiLocale = (typeof UI_LOCALES)[number];

function pathLocale(pathname: string): UiLocale {
  const seg = pathname.split("/").filter(Boolean)[0];
  return UI_LOCALES.includes(seg as UiLocale) ? (seg as UiLocale) : "tr";
}

function commonForLocale(locale: UiLocale) {
  return GLOBAL_ERROR_COPY[locale];
}

function htmlLang(locale: UiLocale): string {
  return locale;
}

/**
 * Kök hata sınırı — layout hatalarında devreye girer (NextIntlProvider yok; path + JSON ile dil).
 * @see https://nextjs.org/docs/app/api-reference/file-conventions/error#global-error
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [locale] = useState<UiLocale>(() => {
    if (typeof window === "undefined") return "tr";
    return pathLocale(window.location.pathname);
  });

  // Kardeş sınır `[locale]/error.tsx` hatayı loglar; bu kök sınır (layout
  // hatalarını da yakalayan SON çare) sessizce yutuyordu -- tam da en kritik
  // çökmede hiçbir teşhis izi kalmıyordu.
  useEffect(() => {
    console.error(error);
  }, [error]);

  const c = commonForLocale(locale);

  return (
    <html
      lang={htmlLang(locale)}
      dir={isRtlLocale(locale) ? "rtl" : "ltr"}
    >
      <body className="min-h-screen flex flex-col items-center justify-center gap-6 bg-gray-50 p-8 font-sans">
        <h1 className="text-2xl font-black text-gray-900">{c.errorTitle}</h1>
        <p className="text-sm text-gray-600 text-center max-w-md">{c.errorDescription}</p>
        <button
          type="button"
          onClick={() => reset()}
          className="rounded-2xl bg-gray-900 px-8 py-3 text-sm font-bold text-white hover:bg-gray-800"
        >
          {c.errorRetry}
        </button>
      </body>
    </html>
  );
}
