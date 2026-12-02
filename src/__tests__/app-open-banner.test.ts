import { describe, it, expect } from "vitest";
import {
  APP_OPEN_BANNER_SNOOZE_MS,
  appOpenBannerTarget,
  nativeAppAvailable,
} from "@/lib/app-stores-shared";

const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";
const IOS_SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1";
const IOS_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 CriOS/131.0 Mobile/15E148 Safari/604.1";
const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1.15";
const NOW = 1_800_000_000_000;
const BOTH = { iosAppStoreLive: true, androidPlayLive: true };

function target(over: Partial<Parameters<typeof appOpenBannerTarget>[0]> = {}) {
  return appOpenBannerTarget({
    userAgent: ANDROID,
    flags: BOTH,
    pathname: "/tr",
    closedAt: null,
    now: NOW,
    standalone: false,
    ...over,
  });
}

describe("appOpenBannerTarget", () => {
  it("Android + Play yayinda: android", () => {
    expect(target()).toBe("android");
    expect(target({ pathname: "/tr/shop/abc" })).toBe("android");
  });

  it("magaza kapaliyken, masaustunde ve botta cikmaz", () => {
    expect(target({ flags: { iosAppStoreLive: true, androidPlayLive: false } })).toBeNull();
    expect(target({ userAgent: DESKTOP })).toBeNull();
    expect(target({ userAgent: "Mozilla/5.0 (Linux; Android 15) Googlebot/2.1" })).toBeNull();
  });

  it("iOS Safari'de Safari'nin kendi bandi var; Chrome iOS'ta bizimki", () => {
    expect(target({ userAgent: IOS_SAFARI })).toBeNull();
    expect(target({ userAgent: IOS_CHROME })).toBe("ios");
    expect(target({ userAgent: IOS_CHROME, flags: { iosAppStoreLive: false, androidPlayLive: true } })).toBeNull();
  });

  it("odeme, giris ve /app sayfasinda cikmaz", () => {
    for (const p of ["/tr/checkout/x", "/en/login", "/tr/register", "/tr/auth/verify", "/tr/app"]) {
      expect(target({ pathname: p })).toBeNull();
    }
    expect(target({ pathname: "/tr/application-help" })).toBe("android");
  });

  it("kapatilinca 14 gun susar; PWA icinde hic cikmaz", () => {
    expect(target({ closedAt: NOW - 1000 })).toBeNull();
    expect(target({ closedAt: NOW - APP_OPEN_BANNER_SNOOZE_MS - 1 })).toBe("android");
    expect(target({ standalone: true })).toBeNull();
  });
});

describe("nativeAppAvailable", () => {
  it("cihazin magazasi yayindaysa true", () => {
    expect(nativeAppAvailable(ANDROID, { iosAppStoreLive: false, androidPlayLive: true })).toBe(true);
    expect(nativeAppAvailable(ANDROID, { iosAppStoreLive: true, androidPlayLive: false })).toBe(false);
    expect(nativeAppAvailable(IOS_SAFARI, { iosAppStoreLive: true, androidPlayLive: false })).toBe(true);
    expect(nativeAppAvailable(DESKTOP, BOTH)).toBe(false);
  });
});
