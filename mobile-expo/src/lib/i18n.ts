import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { getLocales } from "expo-localization";
import * as SecureStore from "expo-secure-store";

import ar from "@/locales/ar.json";
import de from "@/locales/de.json";
import en from "@/locales/en.json";
import fa from "@/locales/fa.json";
import fr from "@/locales/fr.json";
import ja from "@/locales/ja.json";
import ru from "@/locales/ru.json";
import tr from "@/locales/tr.json";

import { deviceLanguage, isAppLanguage, type AppLanguage } from "./languages";
import { syncLayoutDirection } from "./rtl";

// Adlandirilmis `use` export'u this'siz; ornek uzerinden cagrilmali.
// eslint-disable-next-line import/no-named-as-default-member
void i18n.use(initReactI18next).init({
  resources: {
    tr: { translation: tr },
    en: { translation: en },
    de: { translation: de },
    fa: { translation: fa },
    ar: { translation: ar },
    fr: { translation: fr },
    ja: { translation: ja },
    ru: { translation: ru },
  },
  lng: deviceLanguage(getLocales().map((l) => l.languageCode)),
  // Eksik ceviri once Ingilizceye duser: yabanci kullaniciya Turkce metin gostermez.
  fallbackLng: ["en", "tr"],
  interpolation: { escapeValue: false },
  returnObjects: true,
});

/** Kullanicinin profilden sectigi dil cihaz dilini ezer; turistin telefonu Turkce olmayabilir. */
const LANG_KEY = "app_language";

// Promise icinde: modul yuklenirken SecureStore yoksa (test, eski build) hata yutulur.
void Promise.resolve()
  .then(() => SecureStore.getItemAsync(LANG_KEY))
  .then((lang) => {
    // eslint-disable-next-line import/no-named-as-default-member
    if (isAppLanguage(lang) && i18n.language !== lang) void i18n.changeLanguage(lang);
    return syncLayoutDirection(isAppLanguage(lang) ? lang : i18n.language);
  })
  .catch(() => undefined);

export async function setAppLanguage(lang: AppLanguage) {
  // eslint-disable-next-line import/no-named-as-default-member
  await i18n.changeLanguage(lang);
  await SecureStore.setItemAsync(LANG_KEY, lang).catch(() => undefined);
  // Farsca/Arapca'ya girip cikmak yerlesimi aynalar; yeniden yukleme gerekir.
  await syncLayoutDirection(lang, true).catch(() => undefined);
}

export default i18n;
