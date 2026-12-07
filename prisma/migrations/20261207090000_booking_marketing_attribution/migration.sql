-- TikTok pazarlama atfi: onay ani, tiklama kimligi (ttclid) ve pixel tarayici kimligi (_ttp).
-- Ekleyici, yalnizca NULL'lanabilir sutunlar; mevcut satirlar NULL kalir (onay yok).
ALTER TABLE "Booking" ADD COLUMN "marketingConsentAt" TIMESTAMP(3);
ALTER TABLE "Booking" ADD COLUMN "tiktokClickId" TEXT;
ALTER TABLE "Booking" ADD COLUMN "tiktokBrowserId" TEXT;
