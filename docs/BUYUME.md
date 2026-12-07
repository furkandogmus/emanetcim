# Büyüme: pazarlama, içerik ve rakipler

Lansman pazarlama planı (2026-06-10), blog içerik kuralları ve rakip karşılaştırması tek
belgede. 2026-11-23'te eski `marketing/MARKETING_PLAN.md`, `docs/BLOG_ICERIK_LISTESI.md` ve
`docs/rakip_analizi.md` burada birleşti.

## Son durum — 2026-11-23

- Teknik SEO yayında: 6 dilde hreflang, sitemap, robots, JSON-LD, 13 şehir sayfası
  (`src/lib/storage-cities.ts`); şehir blog yazıları 265 şehir × TR + EN (§ 3).
- Ölçüm: Plausible, çerez onayına bağlı; olaylar `SearchSubmitted`, `ShopViewed`,
  `CheckoutStarted`, `BookingCreated` (`src/lib/plausible-events.ts`). Esnaf başvurusu için olay yok.
- Uygulama tanıtımı: `/app` akıllı indirme bağı (kaynak etiketli, `AppLinkHit`), `/<dil>/app`
  açılış sayfası, esnaf QR afişi (`/partner/poster`); mağaza rozetleri `iosAppStoreLive` /
  `androidPlayLive` bayraklarıyla açılır. iOS App Review'da (yalnız Türkiye), Android kapalı testte.
- Online ödeme yok (dükkanda ödeme); reklam metinlerinde "online ödeme" vaadi verilmez.

## 1. Konumlandırma ve hedef kitle

**Tek cümle:** "Valizini güvenli bir esnafa bırak, şehri elin boş gez — dakikalar içinde rezervasyon."

| Segment | İhtiyaç | Kanal |
|---|---|---|
| Yabancı turist (İstanbul/Antalya/Kapadokya) | Otel check-in öncesi/sonrası bagaj | Google EN arama, TripAdvisor/Reddit, OTA blogları |
| Yerli gezgin / hafta sonu kaçamağı | Otobüs–uçak arası boş saatler | Google TR arama, Instagram |
| İş seyahati | Toplantı öncesi valiz | Google TR, LinkedIn (düşük öncelik) |
| Esnaf (arz tarafı) | Pasif ek gelir | Yüz yüze saha, become-partner sayfası, esnaf WhatsApp grupları |

Pazar yeri olduğumuz için **arz önce gelir**: reklam harcamasına başlamadan önce İstanbul'da en az 15–20 aktif nokta hedeflenmeli (Sultanahmet, Taksim/Beyoğlu, Kadıköy, havalimanı hatları).

## 2. SEO

Teknik SEO hazır; kalan işler (Bing, Google Business Profile, Unsplash görselleri)
`docs/BACKLOG.md` § 2'de. Her içerik bir şehir landing'ine (`/luggage-storage/{slug}`) ve
`/search`'e iç link verir; başlıkta hedef sorgu geçer; FAQ bloğu + FAQPage JSON-LD.

### Şehir sayfası genişletmesi
- Mevcut 13 şehir slug'ı var (7'si Türkiye, 6'sı Avrupa); TR odaklı eksikler: **bursa, eskişehir, trabzon, alanya, marmaris** (arz açıldıkça eklenir, `storage-cities.ts` + `CityStorage` i18n anahtarları).
- Ana sayfa şehir kartlarındaki Unsplash görselleri yerine yerel/optimize görsel (LCP + telif).

### Yerel SEO
- Her partner dükkân için **Google Business Profile** "luggage storage" kategorisinde kayıt teşviki; profil açıklamasına BagajPark rezervasyon linki (UTM'li).
- `LocalBusiness` JSON-LD shop sayfalarında olduğundan emin olun (varsa koordinat + openingHours alanlarıyla zenginleştirin).

## 3. Blog içeriği

Şehir yazıları koddan üretilir (`scripts/blog-city-posts.ts`, içerik `content/blog/`).
Durum tablosu repoda tutulmaz: 265 satırlık tablo elle güncellenince güvenilmez oluyordu.

```bash
npx tsx scripts/blog-city-posts.ts --verify    # govde, slug, gorsel ve uzunluk denetimi
npx tsx scripts/blog-city-posts.ts             # kuru calisma: neyin yazilacagini gosterir
npx tsx scripts/blog-city-posts.ts --apply     # veritabanina yazar (canli Postgres ister)
npx tsx scripts/blog-city-posts.ts --list-md   # sehir/yazi durum tablosunu basar
npx tsx scripts/blog-images.ts --verify        # gorsel dosyalari ve kredi bilgileri
```

Kurallar: gövdede ham `<img>` yok, `{{img:anahtar}}` yer tutucusu (alt metin ve kredi
`content/blog/images.json`'dan); görselin `cityKey`i yazınınkiyle aynı; ticari olmayan /
türetilemez lisanslı görsel indirilmez; görsel ≤ 400 KB ve WebP; slug ve görsel anahtarı
yalnızca `[a-z0-9-]`; Türkçe yazı en az 350 kelime, kısa kalana dolgu değil o şehre ait
gerçek bölüm eklenir.

## 4. Google Ads — kampanya yapısı

Bütçe önerisi (başlangıç): **günlük 600–900 TL** (~%70 Arama TR/EN, %20 Performance Max, %10 marka koruma). İlk 2 hafta veri toplama; tCPA'ya rezervasyon dönüşümü 30+ olunca geçilir.

### Kampanya 1 — TR Arama (jenerik)
Ad group'lar: `bagaj emanet`, `valiz emanet`, `emanet dolabı`, `şehir + bagaj emanet` (İstanbul/Antalya/İzmir ayrı ad group).

Anahtar kelimeler (phrase/exact): "bagaj emanet", "valiz emanet yeri", "istanbul bagaj emanet", "taksim emanetçi", "sultanahmet bagaj bırakma", "havalimanı emanet ücreti", "valiz nereye bırakılır".

Örnek RSA:
- Başlıklar: "Bagaj Emanet — Dakikada Rezervasyon" · "Valizini Bırak, Şehri Gez" · "Güvenceli Bagaj Emanet Noktaları" · "İstanbul'da Yakınında Emanet Noktası" · "Saatlik Değil, Günlük Sabit Fiyat"
- Açıklamalar: "Merkezi noktalardaki güvenli esnaflara valizini bırak. Online rezervasyon, şeffaf fiyat, 10.000 TL'ye kadar güvence." · "Otel check-in öncesi valiz derdi yok. En yakın BagajPark noktasını bul, 2 dakikada ayırt."

### Kampanya 2 — EN Arama (turist, konum hedefi: Türkiye + kaynak ülkeler)
Ad group'lar: `luggage storage istanbul`, `bag drop istanbul`, `luggage storage antalya/cappadocia`.
Anahtar kelimeler: "luggage storage istanbul", "left luggage istanbul", "bag storage near sultanahmet", "where to leave luggage istanbul", "luggage storage istanbul airport alternative".

### Kampanya 3 — Marka koruma
"bagajpark", "bagaj park" exact; düşük bütçe, rakip teklif girerse savunma.

### Negatif kelimeler (hesap düzeyi)
"iş ilanı", "kiralık dolap satın al", "ikinci el valiz", "bagaj fiyatları thy", "ek bagaj", "bagaj hakkı", "kayıp bagaj" — havayolu bagaj sorguları bütçeyi yer.

### Dönüşüm izleme
- Plausible custom event'leri: `SearchSubmitted`, `ShopViewed`, `CheckoutStarted`, `BookingCreated` (CookieConsent `all` koşuluna dikkat). Esnaf başvurusu için olay yok.
- Google Ads dönüşümü için ya GA4/gtag eklenmeli (çerez onayına bağlı) ya da Plausible→server-side import; **ilk fazda en azından rezervasyon onay sayfası URL hedefi** tanımlayın.
- UTM standardı: `utm_source=google&utm_medium=cpc&utm_campaign=tr-search-{city}`.

## 5. Meta (Instagram/Facebook)
- İlk fazda **retargeting yok** (piksel + çerez onayı işi); bunun yerine organik: haftada 3 Reels — "valizle gezilmez" mini skeçleri, partner dükkân tanıtımları, şehir rehberi carousel'leri.
- Video üretimi: 9:16, 15–30 sn, TR altyazı + EN versiyon.
- Lansmandan 4–6 hafta sonra trafik kampanyası (hedef: İstanbul'a seyahat ilgisi, EN + TR kreatif ayrı).

## 5.1 TikTok reklam ölçümü (2026-12-07, kod hazır, kapalı)

Web için TikTok Pixel + sunucu tarafı Events API. Dört şart birden: `tiktok_tracking`
bayrağı açık, pixel kimliği ve Events API anahtarı dolu, ziyaretçi çerez şeridinde
**pazarlama** kutusunu işaretlemiş. Biri eksikse ne script yüklenir ne istek gider.
Mobil uygulama SDK'sı kapsam dışı.

| Olay | Nerede | Kaynak |
|---|---|---|
| `ViewContent` | dükkan detayı | tarayıcı |
| `Search` | arama sonucu geldiğinde | tarayıcı |
| `InitiateCheckout` | ödeme ekranı açılınca | tarayıcı |
| `CompleteRegistration` | e-postayla misafir kaydı (Google/Apple girişi sayılmaz) | tarayıcı |
| `Purchase` | rezervasyon yazılınca (`value` = toplam, TRY) | tarayıcı + sunucu, aynı `event_id` (`purchase-<bookingId>`) |

Olay adları TikTok'un standart olay listesinden
([standard-events-parameters](https://ads.tiktok.com/help/article/standard-events-parameters));
ürün `contents: [{ content_id: <dükkan>, content_type: "product", content_name }]` +
`content_type: "product"`. Dönüşüm **tek** olaydır: teslimde ikinci olay yok (iki kez
sayılmasın, misafir onayını geri almışken veri gitmesin). Rezervasyondaki
`marketingConsentAt` / `tiktokClickId` / `tiktokBrowserId` yalnızca atıf raporlaması için
tutulur. Sunucu olayı tarayıcının sayfa adresini ve yönlendireni (`page.url`/`referrer`) taşır.

Onay modeli: eski `bagajpark-cookie-consent` (`all`/`essential`) analitik demek, `all`
pazarlama onayı **sayılmaz** (KVKK yurt dışı aktarımda açık rıza). Pazarlama ayrı anahtarda
(`bagajpark-marketing-consent` = `granted`/`denied`) ve sunucunun okuduğu `bp_mkt=1`
çerezinde. Şeridin pazarlama kutusu yalnızca bayrak açık ve pixel yapılandırılmışken görünür;
açıldığında eski seçimi olanlara şerit bir kez daha çıkar. Onay altbilgideki "Çerez
tercihleri" ile geri alınır: geri almada `ttq.revokeConsent`/`disableCookie` çağrılır,
`_ttp`, `bp_ttclid`, `bp_mkt` hem host'a özel hem `.bagajpark.com` alanında silinir ve sayfa
yeniden yüklenir (yüklenmiş pixel ancak böyle gider). `ttclid` ve `_ttp` yalnızca onayla
rezervasyona yazılır.
E-posta (kırpılmış, küçük harf), telefon (E.164) ve kullanıcı kimliği SHA-256 ile gider.

**Açma sırası (sahip):**

1. TikTok Ads Manager → Events Manager → Web → pixel oluştur (manuel kurulum). Pixel kimliğini al.
2. Aynı pixel'de Settings → Events API → **Generate access token**.
3. SSM'ye yaz (`ops/SECRETS.md` akışı): `TIKTOK_PIXEL_ID`, `TIKTOK_EVENTS_ACCESS_TOKEN` ve
   Test Events sekmesindeki `TIKTOK_TEST_EVENT_CODE`. GitHub → Settings → Variables'a
   `NEXT_PUBLIC_TIKTOK_PIXEL_ID` (aynı pixel kimliği). Deploy et (yeni imaj gerekir).
4. `/admin/feature-flags` → `tiktok_tracking` aç. Değişiklik sunucu olaylarına ~1 dk'da,
   önbellekli sayfalardaki pixel'e en geç ~5 dk'da yansır (bayrak 60 sn önbellek, sayfa ISR).
5. Pazarlama kutusunu işaretleyip bir dükkânı açın, rezervasyon yapın; Test Events'te
   `Purchase` tarayıcı ve sunucudan **tek** olay olarak görünmeli (deduplicated). Sunucu
   logunda `tiktok_pixel_id_mismatch` uyarısı olmamalı.
6. Doğrulanınca `TIKTOK_TEST_EVENT_CODE`'u SSM'den silip render/deploy edin; yoksa gerçek
   olaylar test sekmesine düşer.

Kapatmak için yalnızca bayrağı kapatın (redeploy gerekmez). Açık sekmede yüklenmiş pixel
sayfa yenilenene kadar durur; sunucu olayları ~1 dk içinde kesilir. Veritabanı düşükken
bayrak okuması 10 sn önbellekte hata olarak kalır ve TikTok kapalı sayılır.

## 6. Ücretsiz/PR kanalları (ilk 30 gün)
- TripAdvisor forum + Reddit r/istanbul "where to store luggage" başlıklarında **bilgilendirici** yanıtlar (spam değil; tek link, şehir landing'ine).
- Ekşi Sözlük "bagaj emanet" başlığı; Webrazzi/StartupCentrum lansman haberi pitch'i.
- Otel resepsiyonları ile anlaşma: doluyken BagajPark'a yönlendirme kartı (QR → UTM'li link).
- App Store / Play Store (mobil uygulama yayınlanınca): ASO başlık "BagajPark: Bagaj & Valiz Emanet", anahtar kelime alanına TR+EN sorgular. Mağaza bağlantıları `/app?kaynak=<etiket>` üzerinden verilir ki kanal ölçülsün (izinli etiketler `docs/URUN_VE_IS_KURALLARI.md` § Mağaza yayın bayrakları).

## 7. Ölçüm ve hedefler (ilk 90 gün)

| Metrik | 30 gün | 90 gün |
|---|---|---|
| Aktif nokta (İstanbul) | 15 | 50 (betadan çıkış eşiği) |
| Organik tıklama/ay (GSC) | 500 | 3.000 |
| Ücretli dönüşüm maliyeti | öğrenme | < ortalama sepetin %50'si |
| Rezervasyon/ay | 30 | 250 |
| Blog yayını | 8 | 24 |

Haftalık rutin: GSC sorgu raporu → yeni içerik fikri; Ads arama terimleri raporu → negatif kelime ekleme; Plausible funnel kontrolü.

## 8. Esnaf (arz) kazanımı

Pazar yerinde arz önce gelir: talep reklamı ancak bir bölgede yeterli nokta olunca para
eder.

### 8.1 Pilot bölge (hiper-lokal lansman)

Tüm şehre yayılmak yerine tek bir pilot hatla başlanır: **Galata–Karaköy**. O hatta
yaklaşık 20 esnafı ikna etmek yeter; kazanan esnafın sözü komşusuna yayılır.

### 8.2 Aday listesi ve telefonla ulaşım

Pilot hattaki kafe, hediyelik eşya, büfe vb. işletmelerin listesi
`scripts/find-esnaf-leads.ts` ile çıkarılır (`scripts/README.md`), telefonla aranır ve
`/become-partner` bağlantısı WhatsApp'tan gönderilir. Başvurular `PartnerLead` olarak
`/admin/partner-leads`'e düşer.

### 8.3 Saha yönlendiricileri

Tur rehberleri ve öğrenciler için "getirdiğin ve ilk valizini alan esnaf başına prim"
modeli düşünüldü; kodda karşılığı yok, ortaklık programı (PR #207) birleşince yeniden
değerlendirilir.

### 8.4 Misafir tarafı fiziksel çapalar

Airbnb yoğun sokaklarda ve anlaşmalı dükkan camlarında QR afişi (`/partner/poster`);
host'lara "misafirine bu bağlantıyı gönder" önerisi. Komisyonlu host/otel payı da
ortaklık programına bağlı.

**Bilerek yapılmayanlar:** App Clip / Instant App (Expo uygulaması tam sürüm), yabancı
kartla online ödeme vaadi (PSP yok).

## 9. Rakipler (2026-09-10/11 taraması, yeniden taranmadı)

| Platform | Odak | Ödeme | Güvence | Türkçe | Zayıf nokta |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Bounce | Küresel (30.000+ nokta) | Online ön ödeme | $10.000 | Yok (İstanbul'da EN/RU, EUR) | Gizli booking fee şikâyetleri |
| Stasher | UK / Avrupa / ABD | Online, zorunlu | £10.000 (çanta başı £1.000) | Yok | Drop-off sonrası iade yok |
| LuggageHero | Avrupa / ABD | Online + "service fee" | $500 + isteğe bağlı $3.000 | İstanbul'da bile yok | Ayrı ücret kalemleri sürpriz hissi |
| Radical Storage | Avrupa / Akdeniz | Online ön ödeme | €10.000 | Yok (EUR) | Kanal-arası tutarsız güvence rakamı |
| Nannybag | Fransa / Batı Avrupa | Online ön ödeme | €10.000 (App Store'da €1.000) | Yok | Kanal-arası tutarsızlık; esnafa ayrı uygulama |
| Vertoe | ABD, 2026'da kapandı | Online ön ödeme | $5.000 | Yok | Gizli ücret ve operasyon güvenilirliği kapanma nedeni |

**BagajPark'ın koddan doğrulanmış farkları:** dükkanda öde, kart bilgisi istenmez (incelenen
altı rakibin hepsi ön ödeme alıyor); gün bazlı fiyat (saatlik seçim 2026-09-23'te kaldırıldı,
Bounce/Radical'ın "saatlik değil günlük" mesajıyla aynı konum); TL fiyat ve tam Türkçe; web 6
dil (Farsça, Japonca dahil), mobil 4 dil; fiziksel mühür + isteğe bağlı kanıt fotoğrafı (yalnız
web check-in, misafire gösterilmiyor); kupon + davet indirimi; güvence rakamı 6 dilde mandal
testiyle tutarlı (`coverage-amount-consistency.test.ts`).

**Açık rekabet boşlukları:** WhatsApp yalnızca rezervasyon detayında, genel destek kanalı değil;
büyük/özel eşya politikası net iletilmiyor; sigorta ile güvence farkını anlatan SSS yok; 10.000
TL güvence dövizle düşük algılanabilir (fiyat kararı); esnaf paneli mağazada ayrı konumlanmıyor
(ASO, yalnızca metadata).
