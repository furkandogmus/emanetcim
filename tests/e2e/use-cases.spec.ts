import { test, expect } from '@playwright/test';
import { waitForCheckoutDatesReady } from './helpers/checkout';
import { openCheckoutFromSearchList } from './helpers/search-to-checkout';

/**
 * Kullanım: `npx playwright test tests/e2e/use-cases.spec.ts -g "UC: Misafir"`
 *
 */

/** Özeti geçip rezervasyonu onaylar. */
async function confirmCheckout(page: import('@playwright/test').Page) {
  await waitForCheckoutDatesReady(page);
  await page.getByTestId('checkout-footer-primary').click();
  await page.getByTestId('checkout-footer-primary').click();
}

test.describe('UC: Misafir — Arama ve harita (seed)', () => {
  test('Yakındaki noktalar ve harita görünür', async ({ page }) => {
    await page.goto('/tr/search');

    await expect(page.getByTestId('nearby-heading').first()).toContainText(/Yakındaki/i);
    await expect(page.getByText(/Galata|BagajPark/i).first()).toBeVisible();
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible({ timeout: 15000 });
  });
});

test.describe('UC: Misafir — Checkout fiyat ve çanta (anonim)', () => {
  test('Varsayılan 1 gün 1×M toplam ₺95', async ({ page }) => {
    await page.goto('/tr/search');
    await openCheckoutFromSearchList(page);
    await waitForCheckoutDatesReady(page);
    await page.getByTestId('checkout-footer-primary').click();
    await expect(page.getByTestId('checkout-total-amount')).toHaveText(/₺80(,00)?/);
  });

  /*
  Valiz +/- dugmeleri `data-testid` ile hedefleniyor, erisilebilirlik adiyla degil.

  ONCEDEN: `getByRole('button', { name: 'Increase' }).nth(0)`. Iki hatasi vardi ve
  ikisi birlikte CI'yi kirmizi tutuyordu:
    1. Erisilebilirlik adi CEVRILIYOR (`Common.increase`). Bu testler `/tr`
       sayfasinda geziyor, orada ad "M artir" -- 'Increase' hicbir zaman
       eslesmiyordu, `locator.click` 30 sn sonra zaman asimina ugruyordu.
    2. `.nth(n)` konum bazliydi: boy sirasi degisirse test sessizce BASKA bir
       dugmeye tiklar ve yanlis tutari dogrular.
  Kanca dilden bagimsiz ve boyu adiyla soyluyor; `aria-label` cevrilmeye devam eder.
*/
  test('Çanta adetleri değişince toplam güncellenir', async ({ page }) => {
    await page.goto('/tr/search');
    await openCheckoutFromSearchList(page);
    await waitForCheckoutDatesReady(page);

    await page.getByTestId('bag-s-increase').click();
    await page.getByTestId('checkout-footer-primary').click();
    await expect(page.getByTestId('checkout-total-amount')).toHaveText(/₺144(,00)?/);

    await page.getByRole('button', { name: 'Geri' }).click();
    await page.getByTestId('bag-xl-increase').click();
    await page.getByTestId('checkout-footer-primary').click();
    await expect(page.getByTestId('checkout-total-amount')).toHaveText(/₺264(,00)?/);
  });

  /** Gun bazli kalis: hizli secim "3 gun" -> fiyat gun sayisiyla carpilir. */
  /*
    Kupon indirimi sunucu onizlemesinden gelir (2026-12-08); eskiden web
    checkout kuponu hic gostermiyordu. Seed kuponu WELCOME10: %10, alt limit 50.
  */
  test('Kupon satırı ve indirimli toplam sunucudan; geçersiz kod açıkça söylenir', async ({ page }) => {
    await page.goto('/tr/search');
    await openCheckoutFromSearchList(page);
    await waitForCheckoutDatesReady(page);

    await page.locator('#checkout-coupon').fill('YOKBOYLE1');
    await expect(page.getByTestId('checkout-coupon-status')).toHaveText(/geçerli değil/);

    await page.locator('#checkout-coupon').fill('WELCOME10');
    await expect(page.getByTestId('checkout-coupon-status')).toHaveText(/uygulandı/);
    await page.getByTestId('checkout-footer-primary').click();
    await expect(page.getByTestId('checkout-coupon-line')).toContainText('WELCOME10');
    await expect(page.getByTestId('checkout-total-amount')).toHaveText(/₺72(,00)?/);
  });

  test('Çok günlük konaklama: 3 gün 1×M (80×3)', async ({ page }) => {
    await page.goto('/tr/search');
    await openCheckoutFromSearchList(page);
    await waitForCheckoutDatesReady(page);

    await page.getByRole('button', { name: '3 gün', exact: true }).click();
    await expect(page.getByTestId('checkout-days-summary')).toHaveText('3 gün');
    await page.getByTestId('checkout-footer-primary').click();
    await expect(page.getByTestId('checkout-total-amount')).toHaveText(/₺240(,00)?/);
    await expect(page.getByTestId('checkout-service-total')).toHaveText(/₺240(,00)?/);
  });
});

/*
  Web'de hesapsiz rezervasyon kapali (2026-11-23): oturumsuz misafir fiyati
  gorur ama "tamamla" giris penceresini acar; giris baglantisi secimi tasir.
*/
test.describe('UC: Misafir — Oturumsuz rezervasyon giriş ister', () => {
  test('Tamamla → giriş penceresi, dönüş adresi seçimi korur', async ({ page }) => {
    await page.goto('/tr/search');
    await openCheckoutFromSearchList(page);
    await waitForCheckoutDatesReady(page);
    await page.getByTestId('bag-s-increase').click();
    await page.getByTestId('checkout-footer-primary').click();
    await page.getByRole('button', { name: 'Rezervasyonu tamamla' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const href = await dialog.getByRole('link', { name: 'Giriş Yap' }).getAttribute('href');
    const callback = new URL(href!, 'http://localhost').searchParams.get('callbackUrl')!;
    expect(callback).toMatch(/^\/tr\/checkout\/[^/?]+\?/);
    const sp = new URL(callback, 'http://localhost').searchParams;
    expect(sp.get('bagS')).toBe('1');
    expect(sp.get('bagM')).toBe('1');
    expect(sp.get('checkIn')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

test.describe('UC: Misafir — Demo giriş ve rezervasyonlar', () => {
  test('Misafir demo ile giriş ve seed rezervasyon', async ({ page }) => {
    await page.goto('/tr/login');
    await page.getByRole('button', { name: 'Misafir Demo' }).first().click();
    await expect(page).toHaveURL(/\/tr\/bookings/, { timeout: 20000 });
    await expect(page.getByText(/Galata|BagajPark/i).first()).toBeVisible();
  });
});

test.describe('UC: Misafir — Rezervasyon oluşturma', () => {
  test('Misafir demo → arama → onay → başarı sayfası', async ({ page }) => {
    await page.goto('/tr/login');
    await page.getByRole('button', { name: 'Misafir Demo' }).first().click();
    await expect(page).toHaveURL(/\/tr\/bookings/, { timeout: 20000 });

    await page.goto('/tr/search');
    await openCheckoutFromSearchList(page);
    await waitForCheckoutDatesReady(page);

    await page.getByTestId('checkout-footer-primary').click();
    await expect(page.getByTestId('checkout-total-amount')).toHaveText(/₺80(,00)?/);
    await page.getByRole('button', { name: 'Geri' }).click();
    await page.getByTestId('bag-m-increase').click();
    await confirmCheckout(page);

    await expect(page.getByRole('heading', { name: /Rezervasyon (Başarılı|Onaylandı)/i })).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByText(/Rezervasyon ID|RESERVASYON ID/i)).toBeVisible();
  });
});

test.describe('UC: Esnaf — Partner paneli', () => {
  test('Esnaf girişi ve dükkan özeti', async ({ page }) => {
    await page.goto('/tr/login');
    await page.getByText('Esnaf Girişi').click();
    await expect(page).toHaveURL(/\/tr\/partner/, { timeout: 20000 });
    /*
      İlk dükkan: getShopsByOwner createdAt desc → en son oluşturulan (seed: Sultanahmet).
      `.first()` ŞART: seed demo esnafa ÜÇ dükkan veriyor, panel her biri için bir kart
      çiziyor ve sayfa akışla (streaming) geliyor. `.first()` olmadan eşleşme sayısı
      kartların ne zaman yerleştiğine bağlı oluyordu: bazen 1 (geçer), bazen 3 ("strict
      mode violation: resolved to 2 elements" ile düşer). Aynı komut arka arkaya
      koşturulduğunda düşen testler DEĞİŞİYORDU (2026-08-31: üç koşu, üç farklı sonuç).
      E2E, deploy'un bağlı olduğu `verify` işinde koşuyor -- yani bu kaypaklık rastgele
      dağıtım kesiyor.
    */
    await expect(page.getByTestId('partner-shop-name').first()).toContainText(/sultanahmet|galata/i);
  });

  test('QR teslim al modalı aç/kapat', async ({ page }) => {
    await page.goto('/tr/login');
    await page.getByText('Esnaf Girişi').click();
    await expect(page).toHaveURL(/\/tr\/partner/, { timeout: 20000 });

    // `.first()`: yukarıdaki testle aynı sebep -- her dükkan kartında bir tane var.
    await page.getByText('YENİ VALİZ TESLİM AL').first().click();
    await expect(page.getByRole('heading', { name: 'QR Kodu Okutun' })).toBeVisible();

    await page
      .locator('div.fixed.inset-0.z-50')
      .filter({ has: page.getByRole('heading', { name: 'QR Kodu Okutun' }) })
      .locator('button')
      .first()
      .click();
    await expect(page.getByRole('heading', { name: 'QR Kodu Okutun' })).not.toBeVisible();
  });

  test('Ayarlar: kapasite arayüzü', async ({ page }) => {
    await page.goto('/tr/login');
    await page.getByText('Esnaf Girişi').click();
    await expect(page).toHaveURL(/\/tr\/partner/, { timeout: 20000 });
    // Sayfa akış (streaming) ile gelir; CI'da DOM yerleşmeden ölçmek çift eşleşme veriyordu.
    await page.goto('/tr/partner/settings', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('partner-settings-capacity')).toBeVisible();
    await expect(page.getByTestId('partner-settings-capacity')).toHaveValue(/^(15|25)$/);
  });
});

test.describe('UC: Admin — Yönetim paneli', () => {
  test('Admin demo ile istatistik ve grafik', async ({ page }) => {
    await page.goto('/tr/login');
    await page.getByText('Admin Girişi').click();
    await expect(page).toHaveURL(/\/tr\/admin/, { timeout: 20000 });
    await page.waitForLoadState('networkidle');

    await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(/Yönetim Masası/i);
    await expect(page.getByText(/₺[\d.,]+/).first()).toBeVisible();
    await expect(page.locator('text=Canlı Analiz').first()).toBeVisible();
  });
});

test.describe('UC: Genel — Login sayfası', () => {
  test('Sosyal ve demo seçenekleri görünür', async ({ page }) => {
    await page.goto('/tr/login');

    await expect(page.locator('h1')).toContainText(/Giriş Yap/i);
    await expect(page.getByRole('button', { name: 'Misafir Demo' }).first()).toBeVisible();
  });
});
