/**
 * Giris noktasi rezervasyonun `messagingEnabled` alanindan; rozet ucu (`/messages/unread`)
 * yalniz rozet. Uc `feature_disabled` derse aralik durur ve odak disinda yoklanmaz.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react-native";

import { BookingChatEntry } from "@/components/BookingChatEntry";
import { PartnerUnreadMessages } from "@/components/PartnerUnreadMessages";
import { ApiError } from "@/lib/api";
import i18n from "@/lib/i18n";
import { useGuestMessaging, usePartnerMessaging } from "@/lib/queries/booking-messages";

jest.setTimeout(20_000);

jest.mock("expo-secure-store", () => ({}));
jest.mock("expo-haptics", () => ({ selectionAsync: () => Promise.resolve() }));
jest.mock("expo-router", () => ({ router: { push: jest.fn() }, useFocusEffect: jest.fn(), useIsFocused: () => true }));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/lib/auth", () => ({
  useAuth: () => ({ state: { status: "signedIn", user: { id: "u1", role: "GUEST" } }, impersonating: null }),
}));
jest.mock("@/lib/api", () => ({
  ...jest.requireActual<object>("@/lib/api"),
  api: jest.fn(),
}));

// Bilesen testleri icin: kancalarin sonucu dogrudan verilir.
let mockGuest = { enabled: true, unread: new Map<string, number>() };
let mockPartner = { unread: new Map<string, number>(), total: 0 };
jest.mock("@/lib/queries", () => ({
  useGuestMessaging: () => mockGuest,
  usePartnerMessaging: () => mockPartner,
}));

const { api } = jest.requireMock<{ api: jest.Mock<(path: string) => Promise<unknown>> }>("@/lib/api");

// gcTime sonsuz: test bitince bekleyen cop toplama zamanlayicisi isciyi acik tutmasin.
const clients: QueryClient[] = [];
function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
afterEach(() => {
  for (const c of clients.splice(0)) c.clear();
});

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
const unreadCalls = () => api.mock.calls.filter(([p]) => p.startsWith("/messages/unread")).length;

beforeAll(async () => {
  await i18n.changeLanguage("tr");
});

describe("messaging hooks", () => {
  beforeEach(() => {
    api.mockReset();
  });

  it("flag off: guest is disabled and the unread endpoint is never called", async () => {
    serve({ booking_messaging: false }, "disabled");
    const { result } = await renderHook(() => useGuestMessaging(true), { wrapper });
    await waitFor(() => expect(api).toHaveBeenCalledWith("/feature-flags"));
    expect(result.current.enabled).toBe(false);
    expect(unreadCalls()).toBe(0);
  });

  it("partner: feature_disabled gives no badges", async () => {
    serve({}, "disabled");
    const { result } = await renderHook(() => usePartnerMessaging(true), { wrapper });
    await waitFor(() => expect(unreadCalls()).toBe(1));
    expect(result.current.unread.size).toBe(0);
    expect(result.current.total).toBe(0);
  });

  it("partner: badges come from the endpoint even if the partner's own flag is off", async () => {
    serve({ booking_messaging: false }, { total: 3, bookings: [{ bookingId: "b1", unread: 3 }] });
    const { result } = await renderHook(() => usePartnerMessaging(true), { wrapper });
    await waitFor(() => expect(result.current.unread.get("b1")).toBe(3));
  });

  it("flag on: guest is enabled with per-booking badges", async () => {
    serve({ booking_messaging: true }, { total: 1, bookings: [{ bookingId: "b1", unread: 1 }] });
    const { result } = await renderHook(() => useGuestMessaging(true), { wrapper });
    await waitFor(() => expect(result.current.unread.get("b1")).toBe(1));
    expect(result.current.enabled).toBe(true);
  });
});

describe("unread polling", () => {
  beforeEach(() => {
    api.mockReset();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  const advance = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  };

  it("feature_disabled stops the interval: no second unread call", async () => {
    serve({}, "disabled");
    await renderHook(() => usePartnerMessaging(true), { wrapper });
    await waitFor(() => expect(unreadCalls()).toBe(1));
    await advance(5 * 60_000);
    expect(unreadCalls()).toBe(1);
  });

  it("polls every 60 s while the screen is focused", async () => {
    serve({}, { total: 0, bookings: [] });
    await renderHook(() => usePartnerMessaging(true), { wrapper });
    await waitFor(() => expect(unreadCalls()).toBe(1));
    await advance(61_000);
    await waitFor(() => expect(unreadCalls()).toBe(2));
  });

  it("does not poll while the screen is not focused", async () => {
    serve({}, { total: 0, bookings: [] });
    await renderHook(() => usePartnerMessaging(false), { wrapper });
    await waitFor(() => expect(unreadCalls()).toBe(1));
    await advance(3 * 60_000);
    expect(unreadCalls()).toBe(1);
  });
});

describe("entry points", () => {
  it("render nothing when the booking says messaging is off", async () => {
    mockGuest = { enabled: true, unread: new Map([["b1", 2]]) };
    mockPartner = { unread: new Map(), total: 0 };
    await render(
      <>
        <BookingChatEntry bookingId="b1" mode="guest" enabled={false} />
        <BookingChatEntry bookingId="b1" mode="partner" enabled={false} />
        <PartnerUnreadMessages unread={mockPartner.unread} bookings={[]} />
      </>,
    );
    expect(screen.queryByText("Mesajlar")).toBeNull();
    expect(screen.queryByText("Okunmamış mesajlar")).toBeNull();
  });

  it("render the button with its unread badge when the booking allows it", async () => {
    mockGuest = { enabled: true, unread: new Map([["b1", 2]]) };
    await render(<BookingChatEntry bookingId="b1" mode="guest" enabled />);
    expect(screen.getByText("Mesajlar")).toBeTruthy();
    expect(screen.getByLabelText("Mesajlar, 2 okunmamış mesaj")).toBeTruthy();
  });
});
