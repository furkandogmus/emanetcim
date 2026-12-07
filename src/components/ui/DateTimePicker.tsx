"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { useLocale, useTranslations } from "next-intl";
import {
  ar,
  de,
  enUS,
  faIR,
  fr,
  ja,
  ru,
  tr,
  type Locale as DateFnsLocale,
} from "date-fns/locale";
import { Calendar, Clock } from "lucide-react";
import { parseDatetimeLocal } from "@/lib/datetime-local";
import BottomSheet from "@/components/ui/BottomSheet";
import { useModalBehavior } from "@/lib/hooks/useModalBehavior";
import "react-day-picker/style.css";

/*
  DAYPICKER DINAMIK YUKLENIR (2026-09-10'da bulundu). Ana sayfa
  `HomeSearchWidget` uzerinden bu bileseni statik olarak import ediyor;
  kullanici takvimi HIC ACMASA bile `react-day-picker` (ve stili) ana sayfa
  paketine giriyordu -- ayni desen `LocationPicker`/`SearchMap`/
  `AnalyticsChart` icin zaten uygulanmis, burasi atlanmisti. Tetikleyici
  dugme (asagida) STATIK kalir; yalniz asagida `open`/BottomSheet true
  oldugunda cizilen takvim tembel yuklenir.
*/
const DayPicker = dynamic(
  () => import("react-day-picker").then((m) => m.DayPicker),
  { ssr: false },
);

const LOCALE_MAP: Record<string, DateFnsLocale> = {
  ar,
  de,
  en: enUS,
  fa: faIR,
  fr,
  ja,
  ru,
  tr,
};

interface DateTimePickerProps {
  value: string;
  onChange: (value: string) => void;
  testId?: string;
  ariaLabel?: string;
  placeholder?: string;
  minDate?: Date;
  /** Seçilemeyen günler (örn. dükkanın kapalı olduğu gün). */
  isDateDisabled?: (date: Date) => boolean;
  stepMinutes?: number;
  className?: string;
  icon?: ReactNode;
  iconSize?: number;
  /**
   * Yalnizca GUN secilir; deger `YYYY-MM-DD`. Rezervasyon gun bazli fiyatlandigi
   * icin saat sormak misafiri gereksiz bir karara zorluyordu.
   */
  dateOnly?: boolean;
}

/** Popup genisligi (px). Dar ekranda %94'e kirpilir. */
const POPUP_WIDTH = 340;
/** Takvim + saat satirinin yaklasik yuksekligi; yukari/asagi acma karari icin. */
const POPUP_HEIGHT = 430;

function buildTimeOptions(step: number): string[] {
  const out: string[] = [];
  for (let m = 0; m < 24 * 60; m += step) {
    const h = Math.floor(m / 60);
    const mm = m % 60;
    out.push(
      `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
    );
  }
  return out;
}

function subscribeIsMobile(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia("(max-width: 767px)");
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

function getIsMobileSnapshot() {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(max-width: 767px)").matches;
}

function getIsMobileServerSnapshot() {
  return false;
}

/**
 * `datetime-local` duvar saati metnini bileşenlerden doğrudan kurar.
 *
 * `Date` üzerinden geçmez — böylece cihazın saat dilimi ve DST geçişleri sonucu
 * etkileyemez. Bu alan bir DUVAR SAATİDİR; hangi saat diliminde yorumlanacağına
 * çağıran karar verir (`parseDatetimeLocalInTimeZone`).
 */
function wallTimeString(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
}

export default function DateTimePicker({
  value,
  onChange,
  testId,
  ariaLabel,
  placeholder,
  minDate,
  isDateDisabled,
  stepMinutes = 20,
  className,
  icon,
  iconSize = 18,
  dateOnly = false,
}: DateTimePickerProps) {
  const locale = useLocale();
  const disabledMatchers = [
    ...(minDate ? [{ before: minDate }] : []),
    ...(isDateDisabled ? [isDateDisabled] : []),
  ];
  const dfLocale = LOCALE_MAP[locale] ?? enUS;
  const t = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<{
    left: number;
    top: number;
    width: number;
  } | null>(null);
  const isMobile = useSyncExternalStore(
    subscribeIsMobile,
    getIsMobileSnapshot,
    getIsMobileServerSnapshot,
  );

  /**
   * `DATE_LABELS`/`TIME_LABELS` sabit nesnelerdi -- uygulamanin geri kalani
   * `useTranslations` kullanirken burasi atlanmisti. Ikisi de bozuktu:
   * `DATE_LABELS` 14->6 dil gecisinde (2026-08-22) kaldirilmis es/ar/bg/it/
   * ko/pl/ru/zh'yi hala tasiyordu; `TIME_LABELS` ise gercek 6 dilden ikisini
   * (fa, ja) HIC tanimiyordu -- Farsca/Japonca arayuzdeki misafir mobil saat
   * secicide sabit Ingilizce "Select Time" okuyordu. `Common.selectDate`/
   * `selectTime` ile degistirildi.
   */
  const dateLabel = t("selectDate");
  const timeLabel = t("selectTime");

  const parsed = useMemo(() => {
    if (!dateOnly) return parseDatetimeLocal(value);
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }, [value, dateOnly]);
  const timeOptions = useMemo(
    () => buildTimeOptions(stepMinutes),
    [stepMinutes],
  );

  const currentTime = useMemo(() => {
    if (!parsed) return timeOptions[0] ?? "00:00";
    const totalMin = parsed.getHours() * 60 + parsed.getMinutes();
    const snappedMin =
      (Math.round(totalMin / stepMinutes) * stepMinutes) % (24 * 60);
    const h = Math.floor(snappedMin / 60);
    const m = snappedMin % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }, [parsed, timeOptions, stepMinutes]);

  /**
   * Alanın metni. `dateStyle/timeStyle: "short"` BİLEREK — elle kurulan
   * `2-digit` alanları İngilizcede "08/31/2026, 01:00 PM" üretiyordu (21
   * karakter) ve arama panelindeki dar alanda son harf kırpılıyordu: ekranda
   * "01:00 P" yazıyordu, yani saatin öğleden önce mi sonra mı olduğu
   * OKUNAMIYORDU. Kısa biçim aynı bilgiyi "8/31/26, 1:00 PM" ile veriyor.
   * Türkçe çıktı değişmiyor ("31.08.2026 13:00") — her dil kendi kısaltma
   * geleneğini uyguluyor.
   */
  const display = useMemo(() => {
    if (!parsed) return placeholder ?? "";
    return new Intl.DateTimeFormat(
      locale,
      dateOnly
        ? { weekday: "short", day: "numeric", month: "short" }
        : { dateStyle: "short", timeStyle: "short" },
    ).format(parsed);
  }, [parsed, locale, placeholder, dateOnly]);

  /*
    Disari tiklama: popup artik `document.body` altinda (asagidaki portal), yani
    `rootRef` onu ICERMEZ. Yalnizca root'a bakan eski kontrol, takvime her
    tiklamada paneli kapatirdi.
  */
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  /**
   * Popup KONUMU — `position: fixed`, tetikleyicinin ekran koordinatlarindan.
   *
   * NEDEN PORTAL: popup daha once tetikleyicinin yaninda `absolute` duruyordu
   * ve ana sayfada takvimin ALT YARISI hic gorunmuyordu. Sebep z-index degildi;
   * ustteki hero bolumu `overflow-hidden` tasiyor ve mutlak konumlu cocugunu
   * kendi sinirinda KESIYOR. Popup'in dogru calismasi, kullanildigi her yerin
   * `overflow` degerine bagli olamaz -- bir tarih secici sayfanin duzenini
   * bilmek zorunda degil. `document.body`ye tasinmasi bu bagimliligi tamamen
   * ortadan kaldiriyor.
   */
  const place = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(POPUP_WIDTH, window.innerWidth * 0.94);
    // Yatayda ekrandan tasmasin.
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    /*
      Asagida yer yoksa YUKARI ac. Sayfanin altindaki bir alanda popup asagi
      acilirsa kullanici onu gormek icin kaydirmak zorunda kalir -- ve kaydirma
      cogu zaman popup'i kapatan sey olur.
    */
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < POPUP_HEIGHT && rect.top > spaceBelow;
    const top = openUp
      ? Math.max(8, rect.top - POPUP_HEIGHT - 8)
      : rect.bottom + 8;
    setAnchor({ left, top, width });
  }, []);

  useEffect(() => {
    if (!open || isMobile) return;
    place();
    /*
      `true`: kaydirma olayini YAKALAMA fazinda dinliyoruz. Tetikleyici bir ic
      kaydirma kutusunda olabilir (arama panelinin kenar cubugu boyle) ve o
      kutunun kaydirmasi `window`a baloncuk YAPMAZ.
    */
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, isMobile, place]);

  /*
    ESKI ELLE-YAZILMIS Escape DINLEYICI KALDIRILDI (2026-09-10). Masaustu
    popup'i yalnizca Escape'i kendi elleriyle isliyordu; projenin geri
    kalanindaki her diyalogun kullandigi `useModalBehavior` (odak tuzagi,
    kapaninca odagi tetikleyiciye geri verme, acilista popup'a odaklanma)
    burada hic yoktu. Klavye kullanicisi Tab'a basarak takvimden ARKADAKI
    sayfaya gecebiliyordu; kapaninca odak tetikleyici alana DONMÜYORDU.
    Mobil zaten `BottomSheet` uzerinden bu hook'u kullaniyor.
  */
  // Acilir takvim modal DEGIL: sayfa inert yapilmaz (yazilan alan ve dis tiklama calismali).
  useModalBehavior({
    open: open && !isMobile,
    onClose: () => setOpen(false),
    ref: popRef,
    inertBackground: false,
  });


  /**
   * Takvimin ERİŞİLEBİLİRLİK ETİKETLERİ.
   *
   * NEDEN (2026-08-31'de ölçüldü): `react-day-picker` kendi varsayılan ARIA
   * etiketlerini İNGİLİZCE üretiyor ve bunlar `locale` prop'undan etkilenmiyor.
   * Türkçe bir sayfada ekran okuyucu şunları duyuyordu:
   *
   *   nav      → "Navigation bar"
   *   düğmeler → "Go to the Previous Month" / "Go to the Next Month"
   *
   * Yani altı dilin hepsinde takvimin gezinme kontrolleri İngilizceydi.
   *
   * YENİ ÇEVİRİ ANAHTARI EKLENMEDİ, bilerek: ay adını kullanıcının kendi
   * diliyle `Intl` üretiyor ("Eylül 2026"), nav etiketi de zaten var olan
   * `Common.selectDate`. Böylece Farsça ve Japonca dahil altı dilde birden
   * doğru oluyor — benim çeviremeyeceğim diller de dahil.
   */
  const calendarLabels = useMemo(
    () => {
      const monthName = (month: Date | undefined) =>
        month
          ? new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(month)
          : "";
      return {
        labelNav: () => dateLabel,
        labelPrevious: (month: Date | undefined) => monthName(month),
        labelNext: (month: Date | undefined) => monthName(month),
      };
    },
    [locale, dateLabel],
  );

  const applyDate = useCallback(
    (date: Date | undefined) => {
      if (!date) return;
      if (dateOnly) {
        const pad = (n: number) => String(n).padStart(2, "0");
        onChange(`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`);
        setOpen(false);
        return;
      }
      // Tarih seçilen günden, saat mevcut değerden; ikisi de `Date` kurulmadan
      // birleştiriliyor (bkz. `applyTime` yorumu).
      const base = parsed ?? date;
      onChange(
        wallTimeString(
          date.getFullYear(),
          date.getMonth() + 1,
          date.getDate(),
          base.getHours(),
          base.getMinutes(),
        ),
      );
    },
    [onChange, parsed, dateOnly],
  );

  const applyTime = useCallback(
    (time: string) => {
      const [hh, mm] = time.split(":").map((n) => parseInt(n, 10));
      const base = parsed ?? new Date();
      /**
       * SAAT, `Date` üzerinden GEÇMEDEN yazılıyor.
       *
       * Eskiden `new Date(y, m, d, hh, mm)` kuruluyor ve tekrar metne
       * çevriliyordu. Bu, cihazın saat diliminde DST sınırına denk gelen bir
       * saatte sessizce KAYIYOR: örneğin Berlin'de 29 Mart 02:30 "yok"tur ve
       * JS onu 03:30 yapar — kullanıcı 02:30 seçer, alan 03:30 yazar.
       * Duvar saatini doğrudan yazmak bu sınıfı tamamen ortadan kaldırıyor.
       */
      onChange(
        wallTimeString(
          base.getFullYear(),
          base.getMonth() + 1,
          base.getDate(),
          hh,
          mm,
        ),
      );
    },
    [onChange, parsed],
  );

  return (
    <div ref={rootRef} className={`relative ${className ?? ""}`}>
      {testId ? (
        <input
          type={dateOnly ? "date" : "datetime-local"}
          step={dateOnly ? undefined : stepMinutes * 60}
          data-testid={testId}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          tabIndex={-1}
          aria-hidden
          className="absolute inset-0 h-full w-full opacity-0 pointer-events-none"
        />
      ) : null}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={parsed && ariaLabel ? `${ariaLabel} — ${display}` : ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="w-full flex items-center gap-2 text-left bg-transparent outline-none relative rounded-lg focus-visible:ring-2 focus-visible:ring-orange-500/40 transition-colors"
      >
        {icon ?? (
          <Calendar
            size={iconSize}
            className="text-gray-400 shrink-0"
            aria-hidden
          />
        )}
        <span className="flex-1 text-sm font-semibold text-gray-900 min-h-[32px] flex items-center truncate">
          {display || (
            <span className="text-gray-400 font-medium">{placeholder}</span>
          )}
        </span>
      </button>

      {isMobile ? (
        <BottomSheet
          open={open}
          onClose={() => setOpen(false)}
          title={dateLabel}
          snapPoints={[30, 70, 95]}
          initialSnap={1}
          showClose
        >
          <div className="px-2 py-2">
            <DayPicker
              mode="single"
              selected={parsed ?? undefined}
              onSelect={applyDate}
              locale={dfLocale}
              weekStartsOn={1}
              labels={calendarLabels}
              disabled={disabledMatchers}
              defaultMonth={parsed ?? minDate ?? new Date()}
              showOutsideDays
              className="rdp-emanet mx-auto text-sm"
            />
          </div>
          {!dateOnly && (
          <div className="px-2 pb-2">
            <p className="id-eyebrow text-gray-400 mb-2 px-1">
              {timeLabel}
            </p>
            <div className="flex gap-2 overflow-x-auto pb-2 px-1 no-scrollbar">
              {timeOptions.map((t) => {
                const selected = t === currentTime;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => applyTime(t)}
                    className={`shrink-0 px-4 py-2 rounded-full text-xs font-bold transition-all ${
                      selected
                        ? "bg-orange-600 text-white shadow-md"
                        : "bg-gray-50 text-gray-700 border border-gray-200 hover:border-orange-300"
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>
          </div>
          )}
          <div className="px-2 pb-3 flex gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="flex-1 py-3 rounded-2xl bg-gray-900 text-white text-xs font-black uppercase tracking-wider"
            >
              OK
            </button>
          </div>
        </BottomSheet>
      ) : open && anchor ? (
        createPortal(
        <div
          ref={popRef}
          role="dialog"
          className="rounded-2xl border border-gray-100 bg-white shadow-2xl p-3"
          style={
            {
              position: "fixed",
              left: anchor.left,
              top: anchor.top,
              width: anchor.width,
              // Sayfadaki her seyin ustunde: portal `body` altinda oldugu icin
              // baska bir yigilma baglamiyla yarismiyor.
              zIndex: 100,
              "--rdp-accent-color": "#ea580c",
              "--rdp-accent-background-color": "#fff7ed",
              "--rdp-day_button-border-radius": "9999px",
              "--rdp-selected-border": "2px solid #ea580c",
              "--rdp-today-color": "#ea580c",
              "--rdp-day-height": "38px",
              "--rdp-day-width": "38px",
            } as CSSProperties
          }
        >
          <DayPicker
            mode="single"
            selected={parsed ?? undefined}
            onSelect={applyDate}
            locale={dfLocale}
            weekStartsOn={1}
            labels={calendarLabels}
            disabled={disabledMatchers}
            defaultMonth={parsed ?? minDate ?? new Date()}
            showOutsideDays
            className="rdp-emanet mx-auto"
          />
          {!dateOnly && (
          <div className="mt-2 flex items-center gap-2 border-t border-gray-100 pt-3">
            <Clock size={16} className="text-gray-400 shrink-0" aria-hidden />
            <select
              value={currentTime}
              onChange={(e) => applyTime(e.target.value)}
              className="flex-1 rounded-lg border border-gray-200 bg-gray-50 px-2 py-2 text-sm font-semibold text-gray-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20"
              aria-label={ariaLabel ? `${ariaLabel} — time` : "time"}
            >
              {timeOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg bg-orange-600 px-3 py-2 text-xs font-black uppercase tracking-wider text-white hover:bg-orange-700"
            >
              OK
            </button>
          </div>
          )}
        </div>,
        document.body,
        )
      ) : null}
    </div>
  );
}
