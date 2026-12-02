"use client";

import { useEffect, useState } from "react";
import { APP_STORES_OFF, type AppStoreFlags } from "@/lib/app-stores-shared";

export type AppStoreInfo = AppStoreFlags & { appDiscountPct: number; loaded: boolean };

const INITIAL: AppStoreInfo = { ...APP_STORES_OFF, appDiscountPct: 0, loaded: false };

// Ayni sayfada bandi ve PWA davetini birlikte cizen layout tek istek atsin.
let pending: Promise<AppStoreInfo> | null = null;

function load(): Promise<AppStoreInfo> {
  pending ??= fetch("/api/app-stores")
    .then((r) => {
      // 5xx de "hata" sayilir: yoksa deploy aninda gelen 502 butun ziyaret boyunca onbellekte kalirdi.
      if (!r.ok) throw new Error(`app-stores ${r.status}`);
      return r.json();
    })
    .then((j: Partial<AppStoreInfo>) => ({
      iosAppStoreLive: j.iosAppStoreLive === true,
      androidPlayLive: j.androidPlayLive === true,
      appDiscountPct: typeof j.appDiscountPct === "number" ? j.appDiscountPct : 0,
      loaded: true,
    }))
    .catch(() => {
      pending = null;
      return { ...INITIAL, loaded: true };
    });
  return pending;
}

/** `/api/app-stores`; yuklenene ya da hata verene kadar her magaza "kapali". */
export function useAppStoreInfo(enabled = true): AppStoreInfo {
  const [info, setInfo] = useState<AppStoreInfo>(INITIAL);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void load()
      .then((i) => {
        if (alive) setInfo(i);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled]);
  return info;
}

/** Yalnizca testler icin. */
export function resetAppStoreInfoCache(): void {
  pending = null;
}
