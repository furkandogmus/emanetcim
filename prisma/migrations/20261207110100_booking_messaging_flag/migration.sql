-- Rezervasyon mesajlasmasi icin calisma zamani anahtari. VARSAYILAN KAPALI: mobil arayuz
-- (ayri PR) OTA ile cikmadan ya da "once web" karari verilmeden acilmaz. Satir olmasa da
-- kod kapali sayar; satir yalnizca /admin/feature-flags ekraninda gorunsun diye var.
-- Mevcut satira dokunulmaz.
INSERT INTO "FeatureFlag" (id, key, enabled, "rolloutPct", description, "createdAt", "updatedAt")
VALUES (
  'seed_booking_messaging',
  'booking_messaging',
  false,
  100,
  'Rezervasyon basina misafir <-> dukkan mesajlasmasi (otomatik ceviri). Kapaliyken misafir/esnaf girisi gorunmez, uclar 404 doner, bildirim gitmez; yonetici okuma ve moderasyonu acik kalir. Ceviri icin SSM''de GOOGLE_TRANSLATE_API_KEY gerekir (yoksa orijinal gosterilir). Degisiklik ~1 dk icinde yansir.',
  now(),
  now()
)
ON CONFLICT (key) DO NOTHING;
