-- TikTok olcumu (pixel + Events API) icin yonetici anahtari. VARSAYILAN KAPALI:
-- pixel kimligi ve Events API anahtari SSM'ye girip test olay koduyla dogrulanmadan
-- acilmaz (docs/BUYUME.md). Satir olmasa da kod kapali sayar; satir yalnizca
-- /admin/feature-flags ekraninda gorunsun diye var. Mevcut satira dokunulmaz.
INSERT INTO "FeatureFlag" (id, key, enabled, "rolloutPct", description, "createdAt", "updatedAt")
VALUES (
  'seed_tiktok_tracking',
  'tiktok_tracking',
  false,
  100,
  'TikTok reklam olcumu: pazarlama onayi veren web ziyaretcisinde TikTok pixel ve sunucu tarafi Events API (PlaceAnOrder, CompletePayment). SSM''de TIKTOK_* anahtarlari yoksa acmak bir sey degistirmez. Degisiklik ~1 dk icinde (onbellekli sayfalarda ~5 dk) yansir.',
  now(),
  now()
)
ON CONFLICT (key) DO NOTHING;
