import prisma from "@/lib/db";
import logger from "@/lib/logger";
import { moneyToNumber } from "@/lib/money";
import { purchaseEventId } from "@/lib/marketing-consent";
import { TIKTOK_EVENTS, shopContentProps } from "@/lib/tiktok-pixel";
import { sendTikTokEvents, tiktokServerConfig, type TikTokServerConfig } from "@/lib/tiktok-events-api";
import type { MarketingAttribution } from "@/lib/booking-source";
import { featureFlagService } from "@/services/FeatureFlagService";

/**
 * Yonetici panelinden (`/admin/feature-flags`) acilip kapanan anahtar; satir yoksa KAPALI
 * (`isEnabled` eksik satiri kapali sayar, migrasyon satiri `enabled=false` ile acar).
 * Onbellek 60 sn: degisiklik sunucu olaylarina en gec ~1 dakikada yansir.
 */
export const TIKTOK_TRACKING_FLAG = "tiktok_tracking";

/** ASLA FIRLATMAZ: build'de veritabani yok, misafir yuzeyi bayrak yuzunden dusmemeli. */
export async function isTikTokTrackingEnabled(): Promise<boolean> {
  try {
    return await featureFlagService.isEnabled(TIKTOK_TRACKING_FLAG, {});
  } catch {
    return false;
  }
}

let pixelMismatchChecked = false;

/**
 * Tarayici pixel'i derlemede (`NEXT_PUBLIC_TIKTOK_PIXEL_ID`), sunucu calisma aninda
 * (`TIKTOK_PIXEL_ID`, SSM) okur. Farkli iki pixel'de ayni `event_id` tekillesmez ve
 * donusum iki kez sayilir; ilk kullanimda bir kez uyarilir.
 */
export function warnOnPixelIdMismatch(config: TikTokServerConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  const browserPixel = env.NEXT_PUBLIC_TIKTOK_PIXEL_ID?.trim();
  if (!browserPixel || browserPixel === config.pixelId) return false;
  logger.warn({ browserPixel, serverPixel: config.pixelId }, "tiktok_pixel_id_mismatch");
  return true;
}

type BookingForEvent = {
  id: string;
  shopId: string;
  totalPrice: Parameters<typeof moneyToNumber>[0];
};

/**
 * Sunucu tarafi TikTok olayi: yalnizca rezervasyon anindaki `Purchase`. Kapi uc kat:
 * bayrak acik + sunucu anahtari dolu + misafirin o anki pazarlama onayi. Biri eksikse
 * istek atilmaz. TikTok hatalari loglanir, cagiran yine de `.catch` baglar.
 *
 * Teslimde olay YOK (2026-12-07 karari): donusum iki kez sayilmasin ve misafir onayini
 * geri almis olabilecekken veri gitmesin. Rezervasyondaki `marketingConsentAt` /
 * `tiktokClickId` / `tiktokBrowserId` yalnizca atif raporlamasi icin tutulur.
 */
export class TikTokEventsService {
  async trackPurchase(
    booking: BookingForEvent,
    guest: { id: string; email: string | null },
    marketing: MarketingAttribution | null,
    shopName?: string | null,
  ): Promise<void> {
    if (!marketing) return;
    const config = tiktokServerConfig();
    if (!config || !(await isTikTokTrackingEnabled())) return;
    if (!pixelMismatchChecked) {
      pixelMismatchChecked = true;
      warnOnPixelIdMismatch(config);
    }
    const phone = await prisma.user
      .findUnique({ where: { id: guest.id }, select: { phone: true } })
      .then((u) => u?.phone ?? null);
    try {
      const result = await sendTikTokEvents(config, [
        {
          event: TIKTOK_EVENTS.Purchase,
          eventId: purchaseEventId(booking.id),
          eventTime: new Date(),
          user: {
            userId: guest.id,
            email: guest.email,
            phone,
            ttclid: marketing.tiktokClickId,
            ttp: marketing.tiktokBrowserId,
            ip: marketing.ip,
            userAgent: marketing.userAgent,
          },
          properties: {
            value: moneyToNumber(booking.totalPrice),
            currency: "TRY",
            ...shopContentProps(booking.shopId, shopName),
          },
          page: { url: marketing.pageUrl, referrer: marketing.referrer },
        },
      ]);
      if (!result.ok) logger.warn({ bookingId: booking.id, reason: result.reason }, "tiktok_event_rejected");
    } catch (err) {
      logger.warn({ err, bookingId: booking.id }, "tiktok_event_failed");
    }
  }
}

export const tiktokEventsService = new TikTokEventsService();
