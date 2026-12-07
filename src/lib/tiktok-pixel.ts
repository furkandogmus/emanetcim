import { hasMarketingConsent } from "@/lib/marketing-consent";

/**
 * TikTok standart olay adlari (ads.tiktok.com/help/article/standard-events-parameters);
 * Events API ile ayni yazim, tekillestirme adla da eslesir. Donusum tek olay: `Purchase`
 * rezervasyon aninda. Teslimde ikinci bir olay YOK (donusum iki kez sayilmasin).
 */
export const TIKTOK_EVENTS = {
  ViewContent: "ViewContent",
  Search: "Search",
  InitiateCheckout: "InitiateCheckout",
  CompleteRegistration: "CompleteRegistration",
  Purchase: "Purchase",
} as const;
export type TikTokEventName = (typeof TIKTOK_EVENTS)[keyof typeof TIKTOK_EVENTS];

export type TikTokContent = { content_id: string; content_type: "product"; content_name?: string };

/** Urun parametreleri `contents[]` icinde; tekil ust seviye `content_id` gonderilmez. */
export type TikTokEventProps = {
  value?: number;
  currency?: "TRY";
  content_type?: "product";
  contents?: TikTokContent[];
};

/** Dukkan = urun. Tarayici ve sunucu ayni bicimi kurar. */
export function shopContentProps(shopId: string, shopName?: string | null): Required<Pick<TikTokEventProps, "content_type" | "contents">> {
  const content: TikTokContent = { content_id: shopId, content_type: "product" };
  if (shopName) content.content_name = shopName;
  return { content_type: "product", contents: [content] };
}

type TtqQueue = unknown[] & {
  methods: string[];
  setAndDefer: (target: Record<string, unknown>, method: string) => void;
  instance: (id: string) => unknown;
  load: (id: string, opts?: Record<string, unknown>) => void;
  page: () => void;
  track: (event: string, props?: Record<string, unknown>, opts?: { event_id?: string }) => void;
  _i?: Record<string, unknown>;
  _t?: Record<string, number>;
  _o?: Record<string, unknown>;
};

type TikTokWindow = Window & { TiktokAnalyticsObject?: string; ttq?: TtqQueue };

const PIXEL_SRC = "https://analytics.tiktok.com/i18n/pixel/events.js";
const LOADED_ATTR = "data-bagajpark-tiktok";

/**
 * TikTok'un resmi temel kodunun (ttq kuyrugu) satir ici script OLMADAN kurulmus hali:
 * yalnizca-rapor CSP'si `'unsafe-inline'` istemez. Kuyruk, `events.js` gelene kadar
 * cagrilari biriktirir; script onlari `_i`/`_t`/`_o` alanlarindan okur, alan adlari
 * bu yuzden degistirilmez.
 *
 * YALNIZCA pazarlama onayiyla yuklenir. Tekrar cagri ikinci script eklemez.
 */
export function loadTikTokPixel(pixelId: string): boolean {
  if (typeof window === "undefined" || !hasMarketingConsent()) return false;
  if (document.querySelector(`script[${LOADED_ATTR}]`)) return true;

  const w = window as TikTokWindow;
  w.TiktokAnalyticsObject = "ttq";
  const ttq = (w.ttq ?? []) as TtqQueue;
  w.ttq = ttq;
  ttq.methods = [
    "page", "track", "identify", "instances", "debug", "on", "off", "once", "ready",
    "alias", "group", "enableCookie", "disableCookie", "holdConsent", "revokeConsent", "grantConsent",
  ];
  ttq.setAndDefer = (target, method) => {
    target[method] = (...args: unknown[]) => {
      (target as unknown as unknown[]).push([method, ...args]);
    };
  };
  for (const m of ttq.methods) ttq.setAndDefer(ttq as unknown as Record<string, unknown>, m);
  ttq.instance = (id: string) => {
    const inst = (ttq._i?.[id] ?? []) as Record<string, unknown>;
    for (const m of ttq.methods) ttq.setAndDefer(inst, m);
    return inst;
  };
  ttq.load = (id, opts) => {
    ttq._i = ttq._i ?? {};
    ttq._i[id] = Object.assign([] as unknown[], { _u: PIXEL_SRC });
    ttq._t = ttq._t ?? {};
    ttq._t[id] = Date.now();
    ttq._o = ttq._o ?? {};
    ttq._o[id] = opts ?? {};
    const s = document.createElement("script");
    s.async = true;
    s.src = `${PIXEL_SRC}?sdkid=${encodeURIComponent(id)}&lib=ttq`;
    s.setAttribute(LOADED_ATTR, "1");
    document.head.appendChild(s);
  };

  ttq.load(pixelId);
  ttq.page();
  return true;
}

/**
 * Tarayici olayi. Onay yoksa ya da pixel yuklenmediyse hicbir sey yapmaz; `eventId`
 * sunucunun gonderdigiyle ayni olmali (bkz. `purchaseEventId`).
 */
export function trackTikTok(event: TikTokEventName, props?: TikTokEventProps, eventId?: string): void {
  if (typeof window === "undefined" || !hasMarketingConsent()) return;
  const ttq = (window as TikTokWindow).ttq;
  if (!ttq || typeof ttq.track !== "function") return;
  try {
    ttq.track(event, props ?? {}, eventId ? { event_id: eventId } : undefined);
  } catch {
    /* pixel hatasi sayfayi bozmaz */
  }
}
