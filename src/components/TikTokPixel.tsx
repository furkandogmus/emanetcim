"use client";

import { useEffect } from "react";
import { captureTikTokClickId, tiktokPixelIdFromEnv } from "@/lib/marketing-consent";
import { loadTikTokPixel } from "@/lib/tiktok-pixel";

/**
 * TikTok pixel. Uc kosul birden: `enabled` (sunucunun okudugu `tiktok_tracking`
 * bayragi), `NEXT_PUBLIC_TIKTOK_PIXEL_ID` ve pazarlama onayi. Biri eksikse ne script
 * yuklenir ne ttclid saklanir; onay sonradan verilirse o anda yuklenir. Sayfa
 * gecisleri pixel'in kendi gecmis gozlemcisiyle sayilir, burada ayrica `page` yok.
 */
export default function TikTokPixel({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    const pixelId = tiktokPixelIdFromEnv(process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID);
    if (!enabled || !pixelId) return;

    captureTikTokClickId(window.location.search);
    const load = () => {
      loadTikTokPixel(pixelId);
    };
    load();
    window.addEventListener("bagajpark:cookie-consent", load);
    return () => window.removeEventListener("bagajpark:cookie-consent", load);
  }, [enabled]);

  return null;
}
