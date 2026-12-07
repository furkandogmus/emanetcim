import {defineRouting} from 'next-intl/routing';
import {createNavigation} from 'next-intl/navigation';

/**
 * Desteklenen diller — 14'ten 6'ya (2026-08-22).
 *
 * Search Console (son dönem): TR 197 tıklama, UK 12, US 9, GR 9, DE 8, NL 4,
 * SE 3, FR 2, JP 2, IR. Yunan/Hollandalı/İsveçli ziyaretçi İngilizce okur.
 * Kaldırılan 8 dil (es, it, zh, ar, ko, ru, bg, pl) için hiç etkileşim yoktu;
 * buna karşılık 1 MB çeviri, 106 anahtarlık borç ve hiç denetlenmemiş çeviri
 * kalitesi taşıyorduk. Dosyalar git tarihçesinde; talep gelirse geri alınır
 * (`git log -- src/locales/ru.json`).
 *
 * 2026-11-24: `ru` geri eklendi (7 dil); mobil uygulamanın Rusça kullanıcısı
 * e-posta ve site bağlantılarını İngilizce alıyordu. Çeviri sıfırdan yapıldı.
 *
 * 2026-12-08: `ar` eklendi (8 dil), Farsçadan sonra ikinci sağdan sola dil.
 * Yön kararı tek yerde: `isRtlLocale` (`./locales`).
 */
import { APP_LOCALES, DEFAULT_APP_LOCALE } from './locales';

export const routing = defineRouting({
  // Liste `./locales`te: bu dosya `createNavigation` uzerinden `next/navigation`
  // cekiyor ve dil listesine ihtiyaci olan SUNUCU kodu o zinciri tasiyamaz.
  locales: [...APP_LOCALES],
  defaultLocale: DEFAULT_APP_LOCALE,
  localeDetection: false
});

export const {Link, redirect, usePathname, useRouter, getPathname} =
  createNavigation(routing);
