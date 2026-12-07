/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url": "https://www.bagajpark.com/tr"}
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ReactNode } from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { COOKIE_CONSENT_STORAGE_KEY } from "@/lib/cookie-consent-storage-key";
import {
  MARKETING_CONSENT_STORAGE_KEY,
  hasMarketingConsent,
  persistMarketingConsent,
  consentRuntime,
  purchaseEventId,
  registrableCookieDomain,
} from "@/lib/marketing-consent";
import { loadTikTokPixel, shopContentProps, trackTikTok } from "@/lib/tiktok-pixel";

vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k }));
vi.mock("next/navigation", () => ({ usePathname: () => "/tr" }));
vi.mock("@/i18n/routing", () => ({
  Link: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

const PIXEL = "CTESTPIXEL123";

function pixelScripts() {
  return document.querySelectorAll('script[src^="https://analytics.tiktok.com/"]');
}

function cookie(name: string): string | undefined {
  return document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${name}=`))
    ?.split("=")[1];
}

function reset() {
  localStorage.clear();
  sessionStorage.clear();
  for (const c of document.cookie.split("; ")) {
    const name = c.split("=")[0];
    if (name) {
      document.cookie = `${name}=; path=/; max-age=0`;
      document.cookie = `${name}=; path=/; max-age=0; domain=.bagajpark.com`;
    }
  }
  document.head.innerHTML = "";
  delete (window as unknown as { ttq?: unknown }).ttq;
}

let reload: ReturnType<typeof vi.fn<() => void>>;
const realReload = consentRuntime.reload;

beforeEach(() => {
  reset();
  vi.resetModules();
  reload = vi.fn<() => void>();
  consentRuntime.reload = reload;
  // jsdom'da yok; serit yuksekligini olcmek icin kullaniliyor.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  consentRuntime.reload = realReload;
});

describe("pixel yukleyici", () => {
  it("pazarlama onayi yoksa yuklenmez", () => {
    expect(loadTikTokPixel(PIXEL)).toBe(false);
    expect(pixelScripts()).toHaveLength(0);
  });

  it("eski `all` cerez onayi pazarlama SAYILMAZ", () => {
    localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, "all");
    expect(hasMarketingConsent()).toBe(false);
    expect(loadTikTokPixel(PIXEL)).toBe(false);
    expect(pixelScripts()).toHaveLength(0);
  });

  it("onayla yuklenir, ikinci cagri ikinci script eklemez", () => {
    persistMarketingConsent(true);
    expect(loadTikTokPixel(PIXEL)).toBe(true);
    expect(loadTikTokPixel(PIXEL)).toBe(true);
    const scripts = pixelScripts();
    expect(scripts).toHaveLength(1);
    expect((scripts[0] as HTMLScriptElement).src).toBe(
      `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${PIXEL}&lib=ttq`,
    );
    expect(cookie("bp_mkt")).toBe("1");
  });

  it("olay kuyruga `event_id` ile girer; onay geri alininca olay atilmaz", () => {
    persistMarketingConsent(true);
    loadTikTokPixel(PIXEL);
    const eventId = purchaseEventId("booking-1");
    trackTikTok("Purchase", { value: 240, currency: "TRY", ...shopContentProps("shop-1") }, eventId);
    const queue = (window as unknown as { ttq: unknown[] }).ttq;
    expect(queue).toContainEqual([
      "track",
      "Purchase",
      {
        value: 240,
        currency: "TRY",
        content_type: "product",
        contents: [{ content_id: "shop-1", content_type: "product" }],
      },
      { event_id: "purchase-booking-1" },
    ]);

    persistMarketingConsent(false);
    const before = queue.length;
    trackTikTok("Search");
    expect(queue.length).toBe(before);
    expect(cookie("bp_mkt")).toBeUndefined();
  });
});

describe("TikTokPixel bileseni", () => {
  async function mountPixel(enabled: boolean, search = "") {
    vi.stubEnv("NEXT_PUBLIC_TIKTOK_PIXEL_ID", PIXEL);
    window.history.replaceState(null, "", `/tr${search}`);
    const { default: TikTokPixel } = await import("@/components/TikTokPixel");
    render(<TikTokPixel enabled={enabled} />);
  }

  it("bayrak kapaliyken onay olsa da yuklenmez ve ttclid saklanmaz", async () => {
    persistMarketingConsent(true);
    await mountPixel(false, "?ttclid=CLICKID12345");
    expect(pixelScripts()).toHaveLength(0);
    expect(cookie("bp_ttclid")).toBeUndefined();
  });

  it("pixel kimligi bossa bayrak acik olsa da yuklenmez", async () => {
    persistMarketingConsent(true);
    vi.stubEnv("NEXT_PUBLIC_TIKTOK_PIXEL_ID", "");
    const { default: TikTokPixel } = await import("@/components/TikTokPixel");
    render(<TikTokPixel enabled />);
    expect(pixelScripts()).toHaveLength(0);
  });

  it("bayrak + onay: yuklenir ve ttclid cereze yazilir", async () => {
    persistMarketingConsent(true);
    await mountPixel(true, "?ttclid=CLICKID12345");
    expect(pixelScripts()).toHaveLength(1);
    expect(cookie("bp_ttclid")).toBe("CLICKID12345");
  });

  it("onaysiz gelen ttclid sekmede bekler, onay verilince cereze gecer", async () => {
    await mountPixel(true, "?ttclid=CLICKID12345");
    expect(pixelScripts()).toHaveLength(0);
    expect(cookie("bp_ttclid")).toBeUndefined();
    act(() => {
      persistMarketingConsent(true);
      window.dispatchEvent(new CustomEvent("bagajpark:cookie-consent", { detail: { scope: "all", marketing: true } }));
    });
    expect(cookie("bp_ttclid")).toBe("CLICKID12345");
    expect(pixelScripts()).toHaveLength(1);
  });
});

describe("cerez seridi: pazarlama secenegi", () => {
  async function mountBanner(tiktokEnabled: boolean) {
    vi.stubEnv("NEXT_PUBLIC_TIKTOK_PIXEL_ID", PIXEL);
    const { default: CookieConsent } = await import("@/components/CookieConsent");
    render(<CookieConsent tiktokEnabled={tiktokEnabled} />);
    await act(async () => {
      await Promise.resolve();
    });
  }

  it("bayrak kapaliyken kutu yok ve eski `all` secimi seridi yeniden acmaz", async () => {
    localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, "all");
    await mountBanner(false);
    expect(screen.queryByTestId("cookie-consent-banner")).toBeNull();
  });

  it("bayrak acikken eski `all` secimine serit bir kez daha cikar, kutu isaretsiz gelir", async () => {
    localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, "all");
    await mountBanner(true);
    const box = screen.getByTestId("cookie-consent-marketing") as HTMLInputElement;
    expect(box.checked).toBe(false);
  });

  it("kutu isaretlenmeden kabul: analitik `all`, pazarlama `denied`", async () => {
    await mountBanner(true);
    fireEvent.click(screen.getByTestId("cookie-consent-accept"));
    expect(localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY)).toBe("all");
    expect(localStorage.getItem(MARKETING_CONSENT_STORAGE_KEY)).toBe("denied");
    expect(cookie("bp_mkt")).toBeUndefined();
  });

  it("kutu isaretli kabul pazarlamayi acar; `Sadece zorunlu` kapatir", async () => {
    await mountBanner(true);
    fireEvent.click(screen.getByTestId("cookie-consent-marketing"));
    fireEvent.click(screen.getByTestId("cookie-consent-accept"));
    expect(localStorage.getItem(MARKETING_CONSENT_STORAGE_KEY)).toBe("granted");
    expect(cookie("bp_mkt")).toBe("1");

    act(() => {
      window.dispatchEvent(new Event("bagajpark:cookie-consent-open"));
    });
    fireEvent.click(screen.getByTestId("cookie-consent-essential"));
    expect(localStorage.getItem(MARKETING_CONSENT_STORAGE_KEY)).toBe("denied");
    expect(cookie("bp_mkt")).toBeUndefined();
  });
});

describe("onay geri alma (KVKK)", () => {
  it("kayitli alan: localhost/IP null, www ve com.tr dogru", () => {
    expect(registrableCookieDomain("localhost")).toBeNull();
    expect(registrableCookieDomain("127.0.0.1")).toBeNull();
    expect(registrableCookieDomain("bagajpark.com")).toBe(".bagajpark.com");
    expect(registrableCookieDomain("www.bagajpark.com")).toBe(".bagajpark.com");
    expect(registrableCookieDomain("shop.example.com.tr")).toBe(".example.com.tr");
  });

  it("geri almada pixel onayi kaldirilir, cerezler host ve alan genelinde silinir, sayfa yenilenir", () => {
    persistMarketingConsent(true);
    // Pixel `_ttp`yi alan geneline, ttclid'i host'a yazmis olsun.
    document.cookie = "_ttp=TTP_ID_1234; path=/; domain=.bagajpark.com";
    document.cookie = "bp_ttclid=CLICKID12345; path=/";
    const ttq = { revokeConsent: vi.fn(), disableCookie: vi.fn() };
    (window as unknown as { ttq: unknown }).ttq = ttq;
    const writes: string[] = [];
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")!;
    vi.spyOn(document, "cookie", "set").mockImplementation((v: string) => {
      writes.push(v);
      desc.set!.call(document, v);
    });

    persistMarketingConsent(false);

    expect(ttq.revokeConsent).toHaveBeenCalledOnce();
    expect(ttq.disableCookie).toHaveBeenCalledOnce();
    for (const name of ["bp_mkt", "bp_ttclid", "_ttp"]) {
      expect(writes.some((w) => w.startsWith(`${name}=;`) && w.includes("max-age=0") && !w.includes("domain="))).toBe(true);
      expect(writes.some((w) => w.startsWith(`${name}=;`) && w.includes("domain=.bagajpark.com"))).toBe(true);
    }
    vi.restoreAllMocks();
    expect(cookie("_ttp")).toBeUndefined();
    expect(cookie("bp_ttclid")).toBeUndefined();
    expect(cookie("bp_mkt")).toBeUndefined();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("ilk ziyaretteki red sayfayi yenilemez", () => {
    persistMarketingConsent(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
