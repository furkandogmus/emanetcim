/**
 * `booking_messaging` kapaliyken hicbir giris noktasi gorunmez: bayrak kapali ve rozet ucu
 * 404 `feature_disabled` donerse kancalar "kapali" der, bilesenler hic cizilmez.
 */
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor } from "@testing-library/react-native";

import { BookingChatEntry } from "@/components/BookingChatEntry";
import { PartnerUnreadMessages } from "@/components/PartnerUnreadMessages";
import { ApiError } from "@/lib/api";
import i18n from "@/lib/i18n";
import { useGuestMessaging, usePartnerMessaging } from "@/lib/queries/booking-messages";

jest.setTimeout(20_000);

jest.mock("expo-secure-store", () => ({}));
jest.mock("expo-haptics", () => ({ selectionAsync: () => Promise.resolve() }));
jest.mock("expo-router", () => ({ router: { push: jest.fn() }, useFocusEffect: jest.fn() }));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/lib/auth", () => ({
  useAuth: () => ({ state: { status: "signedIn", user: { id: "u1", role: "GUEST" } }, impersonating: null }),
}));
jest.mock("@/lib/api", () => ({
  ...jest.requireActual<object>("@/lib/api"),
  api: jest.fn(),
}));

// Bilesen testleri icin: kancalarin sonucu dogrudan verilir.
let mockGuest = { enabled: false, unread: new Map<string, number>() };
let mockPartner = { enabled: false, unread: new Map<string, number>(), total: 0 };
jest.mock("@/lib/queries", () => ({
  useGuestMessaging: () => mockGuest,
  usePartnerMessaging: () => mockPartner,
}));

const { api } = jest.requireMock<{ api: jest.Mock<(path: string) => Promise<unknown>> }>("@/lib/api");

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function serve(flags: Record<string, boolean>, unread: "disabled" | { total: number; bookings: { bookingId: string; unread: number }[] }) {
  api.mockImplementation(async (path: string) => {
    if (path === "/feature-flags") return { flags };
    if (path.startsWith("/messages/unread")) {
      if (unread === "disabled") throw new ApiError(404, "feature_disabled");
      return unread;
    }
    throw new Error(`unexpected ${path}`);
  });
}

beforeAll(async () => {
  await i18n.changeLanguage("tr");
});

describe("messaging hooks", () => {
  beforeEach(() => {
    api.mockReset();
  });

  it("flag off: guest is disabled and the unread endpoint is never called", async () => {
    serve({ booking_messaging: false }, "disabled");
    const { result } = await renderHook(() => useGuestMessaging(), { wrapper });
    await waitFor(() => expect(api).toHaveBeenCalledWith("/feature-flags"));
    expect(result.current.enabled).toBe(false);
    expect(api.mock.calls.some(([p]) => p.startsWith("/messages/unread"))).toBe(false);
  });

  it("flag off everywhere: partner is disabled when the badge endpoint answers feature_disabled", async () => {
    serve({}, "disabled");
    const { result } = await renderHook(() => usePartnerMessaging(), { wrapper });
    await waitFor(() => expect(api.mock.calls.some(([p]) => p === "/messages/unread?side=partner")).toBe(true));
    expect(result.current.enabled).toBe(false);
    expect(result.current.unread.size).toBe(0);
  });

  it("flag on for some guests: partner sees the entry point and badges even if its own flag is off", async () => {
    serve({ booking_messaging: false }, { total: 3, bookings: [{ bookingId: "b1", unread: 3 }] });
    const { result } = await renderHook(() => usePartnerMessaging(), { wrapper });
    await waitFor(() => expect(result.current.enabled).toBe(true));
    expect(result.current.unread.get("b1")).toBe(3);
  });

  it("flag on: guest is enabled with per-booking badges", async () => {
    serve({ booking_messaging: true }, { total: 1, bookings: [{ bookingId: "b1", unread: 1 }] });
    const { result } = await renderHook(() => useGuestMessaging(), { wrapper });
    await waitFor(() => expect(result.current.unread.get("b1")).toBe(1));
    expect(result.current.enabled).toBe(true);
  });
});

describe("entry points", () => {
  it("render nothing while messaging is disabled", async () => {
    mockGuest = { enabled: false, unread: new Map() };
    mockPartner = { enabled: false, unread: new Map(), total: 0 };
    await render(
      <>
        <BookingChatEntry bookingId="b1" mode="guest" />
        <BookingChatEntry bookingId="b1" mode="partner" />
        <PartnerUnreadMessages unread={mockPartner.unread} bookings={[]} />
      </>,
    );
    expect(screen.queryByText("Mesajlar")).toBeNull();
    expect(screen.queryByText("Okunmamış mesajlar")).toBeNull();
  });

  it("render the button with its unread badge when enabled", async () => {
    mockGuest = { enabled: true, unread: new Map([["b1", 2]]) };
    await render(<BookingChatEntry bookingId="b1" mode="guest" />);
    expect(screen.getByText("Mesajlar")).toBeTruthy();
    expect(screen.getByLabelText("Mesajlar, 2 okunmamış mesaj")).toBeTruthy();
  });
});
