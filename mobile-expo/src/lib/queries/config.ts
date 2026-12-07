import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";
import type { CityCoverage, AppConfig, FeatureFlags } from "../types";

/**
 * Sunucu yapilandirmasi (kimliksiz). Odeme metinleri `paymentMode`a baglanir:
 * kip bilinmiyorsa dukkanda tahsilat (bugun gercek olan) varsayilir, boylece
 * hicbir ekran kartla odeme ya da karta iade vaat etmez.
 */
export function useAppConfig() {
  return useQuery({
    queryKey: ["config"],
    queryFn: () => api<AppConfig>("/config", { auth: false }),
    staleTime: 10 * 60_000,
  });
}

export function useOnlinePayments(): boolean {
  return useAppConfig().data?.paymentMode === "online";
}

/** Dukkani olan sehirler; yeni sehirde esnaf acilinca kendiliginden gelir. */
export function useCities() {
  return useQuery({
    queryKey: ["cities"],
    queryFn: () => api<{ cities: CityCoverage[] }>("/cities", { auth: false }).then((r) => r.cities),
    staleTime: 10 * 60_000,
  });
}

/**
 * `GET /feature-flags`: girisli istekte kullaniciya gore (izin listesi, kademeli acilis).
 * Anahtarda kullanici var; "olarak goruntule"de hedef kullanicinin bayraklari gelir.
 */
export function useFeatureFlags() {
  const { state, impersonating } = useAuth();
  const userId = state.status === "signedIn" ? state.user.id : null;
  return useQuery({
    queryKey: ["feature-flags", userId, impersonating?.user.id ?? null],
    queryFn: () => api<FeatureFlags>("/feature-flags").then((r) => r.flags),
    enabled: userId !== null,
    staleTime: 5 * 60_000,
  });
}

/** Bilinmeyen ya da gelmemis bayrak kapali sayilir. */
export function useFeatureFlag(key: string): boolean {
  return useFeatureFlags().data?.[key] === true;
}
