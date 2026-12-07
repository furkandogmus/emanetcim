import prisma from "@/lib/db";
import logger from "@/lib/logger";
import { moneyToNumber } from "@/lib/money";
import { completePaymentEventId, placeOrderEventId } from "@/lib/marketing-consent";
import { TIKTOK_EVENTS } from "@/lib/tiktok-pixel";
import { sendTikTokEvents, tiktokServerConfig, type TikTokServerEvent } from "@/lib/tiktok-events-api";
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

type BookingForEvent = {
  id: string;
  shopId: string;
  guestId: string | null;
  totalPrice: Parameters<typeof moneyToNumber>[0];
};

/**
 * Sunucu tarafi TikTok olaylari. Kapi uc kat: bayrak acik + sunucu anahtari dolu +
 * misafirin pazarlama onayi. Biri eksikse istek atilmaz. Hicbir metot firlatmaz;
 * cagiran yine de `.catch` baglar (`unhandled-rejection` mandali).
 */
export class TikTokEventsService {
  /** Rezervasyon yazildiktan SONRA; tarayici ayni `event_id` ile gonderir. */
  async trackPlaceAnOrder(
    booking: BookingForEvent,
    guest: { id: string; email: string | null },
    marketing: MarketingAttribution | null,
  ): Promise<void> {
    if (!marketing) return;
    const config = tiktokServerConfig();
    if (!config || !(await isTikTokTrackingEnabled())) return;
    const phone = await this.guestPhone(guest.id);
    await this.send(config, booking.id, {
      event: TIKTOK_EVENTS.PlaceAnOrder,
      eventId: placeOrderEventId(booking.id),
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
      properties: bookingProperties(booking),
    });
  }

  /**
   * Teslimde (odeme dukkanda alinir) yalnizca sunucudan. Onay rezervasyondan okunur:
   * tezgahtaki IP ve tarayici esnafin, misafirin degil; o yuzden gonderilmez.
   */
  async trackCompletePayment(bookingId: string): Promise<void> {
    const config = tiktokServerConfig();
    if (!config || !(await isTikTokTrackingEnabled())) return;
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        shopId: true,
        guestId: true,
        totalPrice: true,
        marketingConsentAt: true,
        tiktokClickId: true,
        tiktokBrowserId: true,
        guest: { select: { email: true, phone: true } },
      },
    });
    if (!booking?.marketingConsentAt || !booking.guestId) return;
    await this.send(config, booking.id, {
      event: TIKTOK_EVENTS.CompletePayment,
      eventId: completePaymentEventId(booking.id),
      eventTime: new Date(),
      user: {
        userId: booking.guestId,
        email: booking.guest?.email ?? null,
        phone: booking.guest?.phone ?? null,
        ttclid: booking.tiktokClickId,
        ttp: booking.tiktokBrowserId,
      },
      properties: bookingProperties(booking),
    });
  }

  private async guestPhone(userId: string): Promise<string | null> {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { phone: true } });
    return u?.phone ?? null;
  }

  private async send(
    config: NonNullable<ReturnType<typeof tiktokServerConfig>>,
    bookingId: string,
    event: TikTokServerEvent,
  ): Promise<void> {
    try {
      const result = await sendTikTokEvents(config, [event]);
      if (!result.ok) logger.warn({ bookingId, event: event.event, reason: result.reason }, "tiktok_event_rejected");
    } catch (err) {
      logger.warn({ err, bookingId, event: event.event }, "tiktok_event_failed");
    }
  }
}

function bookingProperties(b: BookingForEvent) {
  return {
    value: moneyToNumber(b.totalPrice),
    currency: "TRY" as const,
    content_id: b.shopId,
    content_type: "product" as const,
  };
}

export const tiktokEventsService = new TikTokEventsService();
