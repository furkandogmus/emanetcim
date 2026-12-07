/**
 * `useBookingChat` kancasinin kendisi: yoklama yalniz odak + on planda, yonetici ve taklit
 * okumasi hic yoklamaz, tekrar deneme ayni `Idempotency-Key` ile gider.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ReactNode } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { ApiError } from "@/lib/api";
import { useBookingChat } from "@/lib/queries/booking-messages";
import type { BookingThread } from "@/lib/types";

jest.mock("expo-secure-store", () => ({}));
jest.mock("@/lib/auth", () => ({ useAuth: () => ({ state: { status: "signedIn" }, impersonating: null }) }));
jest.mock("@/lib/api", () => ({
  ...jest.requireActual<object>("@/lib/api"),
  api: jest.fn(),
}));
// Odak testten surulur: `focused` degisip yeniden cizilince efekt temizlenir (blur) ya da kosar.
const mockFocus = { focused: true };
jest.mock("expo-router", () => ({
  useFocusEffect: (cb: () => void | (() => void)) => {
    const { useEffect } = jest.requireActual<typeof import("react")>("react");
    const focused = mockFocus.focused;
    useEffect(() => (focused ? cb() : undefined), [cb, focused]);
  },
}));

type Req = { method?: string; headers?: Record<string, string> };
const { api } = jest.requireMock<{ api: jest.Mock<(path: string, opts?: Req) => Promise<unknown>> }>("@/lib/api");

const THREAD: BookingThread = {
  bookingId: "b1",
  relation: "guest",
  guestAccount: true,
  canSend: true,
  readOnlyReason: null,
  closesAt: null,
  blockedByMe: false,
  blockedByOther: false,
  canBlock: true,
  counterpartName: "Dukkan",
  shopName: "Dukkan",
  serverTime: "2026-12-08T10:00:00.000Z",
  nextAfter: "2026-12-08T09:59:30.000Z",
  hasMore: false,
  pollIntervalMs: 5000,
  maxLength: 2000,
  messages: [],
};

let appStateListener: ((s: AppStateStatus) => void) | null = null;
const clients: QueryClient[] = [];
function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const gets = () => api.mock.calls.filter(([, o]) => !o?.method).length;
const posts = () => api.mock.calls.filter(([, o]) => o?.method === "POST");
// Saniye saniye: her turun istegi bir sonraki tik'ten once biter (ucustaki istek tik'i yutmasin).
const advance = async (ms: number) => {
  for (let t = 0; t < ms; t += 1000) {
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
  }
};

async function mount(thread: Partial<BookingThread> = {}) {
  api.mockImplementation(async (_path, opts) => {
    if (opts?.method === "POST") throw new ApiError(503, "unavailable");
    return { ...THREAD, ...thread };
  });
  const hook = await renderHook(() => useBookingChat("b1"), { wrapper });
  await act(async () => appStateListener?.("active"));
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  return hook;
}

beforeEach(() => {
  jest.useFakeTimers();
  api.mockReset();
  mockFocus.focused = true;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, fn) => {
    appStateListener = fn as (s: AppStateStatus) => void;
    return { remove: () => (appStateListener = null) } as never;
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  for (const c of clients.splice(0)) c.clear();
});

describe("useBookingChat polling", () => {
  it("polls while focused and in the foreground", async () => {
    await mount();
    const before = gets();
    await advance(16_000);
    expect(gets()).toBeGreaterThanOrEqual(before + 3);
  });

  it("stops polling on blur and resumes on focus", async () => {
    const hook = await mount();
    mockFocus.focused = false;
    await hook.rerender({});
    const atBlur = gets();
    await advance(30_000);
    expect(gets()).toBe(atBlur);
    mockFocus.focused = true;
    await hook.rerender({});
    await advance(6_000);
    expect(gets()).toBeGreaterThan(atBlur);
  });

  it("stops polling in the background", async () => {
    await mount();
    await act(async () => appStateListener?.("background"));
    const atBackground = gets();
    await advance(30_000);
    expect(gets()).toBe(atBackground);
  });

  it.each([
    ["admin", { relation: "admin" as const, canSend: false, readOnlyReason: "admin" as const }],
    ["impersonation", { canSend: false, readOnlyReason: "impersonation" as const }],
  ])("never polls for %s (every read is an audit row)", async (_name, over) => {
    await mount(over);
    await advance(30_000);
    expect(gets()).toBe(1);
  });
});

describe("useBookingChat send", () => {
  it("a retry reuses the pending message's Idempotency-Key; a new message gets a new one", async () => {
    const hook = await mount({ pollIntervalMs: 0 });
    await act(async () => hook.result.current.send("selam"));
    await waitFor(() => expect(hook.result.current.pending[0]?.status).toBe("failed"));
    const localId = hook.result.current.pending[0].localId;
    await act(async () => hook.result.current.retry(localId));
    await waitFor(() => expect(posts()).toHaveLength(2));
    const [k1, k2] = posts().map(([, o]) => o?.headers?.["Idempotency-Key"]);
    expect(k1).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(k2).toBe(k1);
    await act(async () => hook.result.current.send("ikinci"));
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2][1]?.headers?.["Idempotency-Key"]).not.toBe(k1);
  });
});
