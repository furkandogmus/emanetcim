/**
 * Zamanlanmış işlerin TEK KAYIT DEFTERİ.
 *
 * NEDEN VAR (P1-11): iş tanımları üç ayrı yere dağılmıştı — `vercel.json`
 * (uygulamanın çalışmadığı bir platform), Hetzner crontab'ı (gerçek yürütücü) ve
 * hiç var olmayan işler. Hiçbiri diğerini bilmiyordu. Bu tek tek hataların değil,
 * **eksik bir kontrol düzleminin** sonucuydu ve iki kez ısırdı:
 *   - slot üretimi 37 gün durdu, kimse fark etmedi (P0-1)
 *   - ödeme mutabakat cron'u 2 ay boyunca 404 aldı, kimse fark etmedi (P1-1b)
 *
 * Artık tek kaynak burası. Buradan türeyenler:
 *   - `GET /api/health/jobs` — hangi iş gecikmiş, buradaki `maxStaleHours`'a göre
 *   - `scripts/emit-crontab.sh` — crontab satırları
 *   - `scripts/README.md` tablosu
 *
 * YENİ BİR İÇ İŞ EKLERKEN BURAYA DA EKLEYİN. `jobs-registry.test.ts` uç ile
 * kayıt defterinin ayrışmasını CI'da kırmızı yakar — yani unutmak mümkün değil.
 */

export type JobDefinition = {
  /** `/api/internal/<name>` yolu ve `JobRun.job` değeri. */
  readonly name: string;
  /** Ne yaptığı — tek cümle, operatöre yönelik. */
  readonly what: string;
  /**
   * Çalışmadığında ne olur. Bu alan bilerek zorunlu: gerekçesi yazılamayan bir iş
   * ya gereksizdir ya da kimse ne yaptığını bilmiyordur.
   */
  readonly ifItStops: string;
  /** Önerilen cron ifadesi (sunucu yerel saati). */
  readonly cron: string;
  /**
   * Ucun kabul ettiği HTTP metodu.
   *
   * NEDEN KAYIT DEFTERİNDE: `call-internal-job.sh` sabit POST gönderiyordu, ama
   * `booking-reminders` ve `finance-export` yalnızca GET kabul ediyor. İkisi de
   * 405 alıp SESSİZCE düşüyordu — 2026-08-29 duman testinde yakalandı.
   * Metot artık uçla birlikte tek yerde; `jobs-registry.test.ts` route dosyasının
   * gerçekten bu metodu export ettiğini doğruluyor, yani ayrışma CI'da kırmızı olur.
   */
  readonly method: "GET" | "POST";
  /**
   * Son BAŞARILI çalışmanın üzerinden bu kadar saat geçtiyse iş gecikmiş sayılır.
   * Cron periyodunun ~2 katı olmalı: tek bir kaçırılmış çalışma alarm üretmesin,
   * ikincisi üretsin.
   */
  readonly maxStaleHours: number;
  /**
   * `false` ise gecikme sağlık kontrolünü DEGRADED yapmaz, yalnızca raporlanır.
   * Henüz cron'u kurulmamış işler için — kurulmamış bir iş "bozuk" değil,
   * "beklemede"dir ve kalıcı kırmızı, kimsenin bakmadığı bir kontrol demektir.
   */
  readonly enforced: boolean;
  /** Varsa ince sarmalayıcı script. */
  readonly script?: string;
  /**
   * Sunucu betigi tetikler (`ops/crontab.prod` 2. bolum); uc yalniz basari
   * kalp atisini deftere yazar. `emit-crontab.sh` bunun icin satir URETMEZ:
   * uretseydi ucu dogrudan cagiran satir isi calismadan "taze" gosterirdi.
   */
  readonly hostTriggered?: true;
};

export const JOB_REGISTRY: readonly JobDefinition[] = [
  {
    name: "generate-slots",
    what: "Aktif dükkanlar için 30 gün ileriye zaman slotu üretir; mevcut slotları takvime ve kapasiteye uzlaştırır.",
    ifItStops:
      "Saatlik ürün seçilemez hâle gelir (slot seçici boşalır) ve per-slot kapasite kontrolü yerini kaba, dükkan geneli bir kontrole bırakır. 2026-07-14'te oldu, 37 gün fark edilmedi.",
    method: "POST",
    cron: "17 4 * * *",
    maxStaleHours: 48,
    enforced: true,
    script: "scripts/generate-slots.sh",
  },
  {
    name: "overdue-scan",
    what: "Çıkış saatini geçtiği hâlde açık kalan rezervasyonları bulur ve olay yazar.",
    ifItStops:
      "Yaşam döngüsünün sonlanmayan ucu görünmez kalır. 19 rezervasyonun 18'i böyleydi ve üç müşterinin bavulu Haziran'dan beri 'dükkanda' görünüyordu.",
    method: "POST",
    cron: "47 4 * * *",
    maxStaleHours: 48,
    // Cron henüz kurulmadı — bkz. scripts/README.md 3. adım.
    enforced: true,
    script: "scripts/overdue-scan.sh",
  },
  {
    name: "late-dropoff-scan",
    what: "Valizini bırakma saatinde bırakmamış misafire +15/+30/+45 dk'da hatırlatma (+45'te esnafa da) gönderir, +60 dk'da (ya da esnafın bekletmesi bitince) rezervasyonu kapatır.",
    ifItStops:
      "Gelmeyen misafirin rezervasyonu açık kalır: slot kapasitesi ve kupon hakkı tutulur, başka misafir o yeri alamaz, misafir hesabını silemez, esnaf listesi şişer.",
    method: "POST",
    // 5 dakikada bir (hatırlatma pencereleri 15 dk). Adımlı ifade :00 ve :30'a da
    // düşerdi (`booking-reminders` notu); liste aynı periyodu tepe dakikalara girmeden verir.
    cron: "2,7,12,17,22,27,32,37,42,47,52,57 * * * *",
    maxStaleHours: 1,
    enforced: true,
  },
  {
    name: "booking-reminders",
    what: "Yaklaşan rezervasyonlar için misafire hatırlatma gönderir.",
    ifItStops: "Misafir check-in saatini kaçırır; no-show ve destek yükü artar.",
    method: "GET",
    /*
      GÜNDE BİR DEĞİL, 15 DAKİKADA BİR (2026-09-02'de düzeltildi).

      Uç `2 saat içinde check-in yapacaklar` diye sorguluyor; bu pencere ancak
      periyottan büyükse anlamlı. `7 9 * * *` ile iş 09:07'de bir kez çalışıp
      yalnızca 09:07–11:07 arasını tarıyordu: günün kalan 22 saatinde check-in
      yapan hiçbir misafir hatırlatma ALMIYORDU. Uç dosyasının kendi başlığı
      "her 15 dakikada bir çalışacak şekilde tasarlanmıştır" diyordu — iki yer
      ayrışmıştı ve iş bu haliyle her gün "başarılı" raporluyordu.

      Sıklaştırma tek başına spam üretirdi (aynı rezervasyon 2 saatlik pencerede
      sekiz çalışmaya girer); bu yüzden aynı değişiklikte tekrar kontrolü de
      eklendi — `NotificationLog` üzerinden, geç teslim uyarısıyla aynı kalıp.
    */
    // `*/15` DEGIL: o, isi :00 ve :30'a da koyar -- kayit defterinin butun
    // isleri o iki dakikadan bilerek kaciniyor (aynikayittaki yigilma testi).
    // Bu liste ayni 15 dakikalik periyodu verir, tepe dakikalara girmeden.
    cron: "7,22,37,52 * * * *",
    // Periyodun ~2 katı kuralı 30 dakika verir; alan saat cinsinden olduğu
    // için en küçük anlamlı değer 1 saat (dört çalışma kaçarsa alarm).
    maxStaleHours: 1,
    enforced: true,
  },
  {
    name: "consistency-check",
    what: "İki kaydın sessizce ayrıştığı rezervasyon ve dükkanları sayar (okur, düzeltmez).",
    ifItStops:
      "Kapasite defteri, mühür sayısı ve tahsil edilen tutar gibi ayrışmalar hiçbir ekranda görünmez; ilk belirtileri tezgâhta ortaya çıkar.",
    method: "GET",
    /*
      Günlük yeter: bu tarama bir ALARM değil, bir DEFTER. Ayrışma anında
      yakalanacak bir şey değil — kodda kapıları var; buradaki amaç, kapılar
      konmadan ÖNCE üretilmiş kayıtları ve gözden kaçan yeni bir yolu görünür
      kılmak.
    */
    cron: "41 5 * * *",
    maxStaleHours: 72,
    enforced: true,
  },
  {
    name: "cleanup",
    what: "Süresi geçmiş doğrulama token'larını, oturumları, 90 günden eski analitik olaylarını ve /app isabetlerini siler.",
    ifItStops:
      "Tablolar sınırsız büyür — süresi geçmiş token'lar gereğinden uzun yaşar, AnalyticsEvent ve AppLinkHit hiç küçülmez.",
    method: "POST",
    cron: "23 3 * * *",
    maxStaleHours: 72,
    enforced: true,
  },
  {
    name: "seal-forecast",
    what: "Dükkanların mühür ihtiyacını öngörür ve azalanları bildirir.",
    ifItStops:
      "Dükkanın mührü biter ve check-in yapılamaz; mühür tedariki 3 gün sürüyor.",
    method: "POST",
    cron: "37 6 * * 1",
    maxStaleHours: 24 * 9,
    enforced: true,
  },
  {
    name: "classify-inbox",
    what: "Sınıflandırılmamış gelen kutusu mesajlarını destek/toplu/otomatik olarak ayırır.",
    ifItStops:
      "Soğuk pazarlama destek kutusunu doldurur ve gerçek bir misafir şikâyeti aralarında kaybolur. 2026-08-22'de 67 mesajın 57'si okunmamıştı.",
    method: "POST",
    cron: "13 5 * * *",
    maxStaleHours: 48,
    enforced: true,
  },
  {
    name: "response-times",
    what: "Dükkanların 'yanıt süresi' rozetini geçmiş onay verisinden yeniden hesaplar.",
    ifItStops:
      "Rozet donar: dükkan yavaşlasa da eski hızlı sayıyı göstermeye devam eder. Çalışmadan hiç, `responseTimeMinutes` platform genelinde 0'dı ve rozet hiçbir ölçüme dayanmıyordu (P2-7).",
    method: "POST",
    cron: "29 3 * * *",
    maxStaleHours: 72,
    enforced: true,
  },
  {
    name: "booking-message-digest",
    what: "Rezervasyon mesajı 15 dakikadır okunmamışsa alıcıya konuşma başına tek e-posta özeti gönderir.",
    ifItStops:
      "Push'u kapalı ya da uygulaması olmayan alıcı mesajı hiç görmez; misafir dükkanın sorusuna yanıt vermeden bırakma saati gelir. `booking_messaging` kapalıyken iş bir şey yapmadan başarılı döner.",
    method: "POST",
    // 5 dk; :00 ve :30'a dusmeyen liste (late-dropoff-scan'den bir dakika once).
    cron: "1,6,11,16,21,26,31,36,41,46,51,56 * * * *",
    maxStaleHours: 1,
    // Sunucuda crontab kurulana kadar kapali (aksi halde /api/health/jobs 503).
    enforced: false,
  },
  {
    name: "booking-message-retention",
    what: "Yazma penceresi kapanalı 2 yıl olan rezervasyon konuşmalarını (mesaj, çeviri, okuma durumu, şikâyet) siler.",
    ifItStops:
      "Mesajlar gizlilik metninde vaat edilen 2 yıldan uzun saklanır (KVKK). Acil değil; iş geri gelince birikmiş olanları siler.",
    method: "POST",
    cron: "53 3 * * *",
    maxStaleHours: 72,
    // Sunucuda crontab kurulana kadar kapali.
    enforced: false,
  },
  {
    name: "finance-export",
    what: "Finans/mutabakat verisini dışa aktarır.",
    ifItStops: "Mutabakat elle yapılmak zorunda kalır.",
    method: "GET",
    cron: "53 2 * * *",
    maxStaleHours: 72,
    enforced: true,
  },
  {
    name: "bag-photo-retention",
    what: "Teslimden (ya da kapanan itirazdan) 30 gün sonra valiz durumu fotoğraflarını S3'ten ve tablodan siler.",
    ifItStops:
      "Hasar kanıtı fotoğrafları vaat edilen 30 günden uzun saklanır (KVKK); S3 yaşam döngüsü kuralı 365 günde yine siler ama tablo satırları kalır.",
    method: "POST",
    cron: "43 3 * * *",
    maxStaleHours: 72,
    enforced: true,
  },
  {
    name: "backup-heartbeat",
    what: "Postgres yedegi S3'e yuklendiginde backup-s3.sh bu uca basari kaydi yazar.",
    ifItStops:
      "Yedek sessizce durur: sifreleme ayari eksik, age kurulu degil, S3 yetkisi ya da disk sorunu. Sunucu kaybinda geri donulecek yedek eski kalir.",
    method: "POST",
    cron: "7 */6 * * *",
    maxStaleHours: 13,
    enforced: true,
    hostTriggered: true,
  },
] as const;

export function findJob(name: string): JobDefinition | undefined {
  return JOB_REGISTRY.find((j) => j.name === name);
}

/** Cron'u kurulmuş ve gecikmesi alarm üretmesi gereken işler. */
export function enforcedJobs(): readonly JobDefinition[] {
  return JOB_REGISTRY.filter((j) => j.enforced);
}
