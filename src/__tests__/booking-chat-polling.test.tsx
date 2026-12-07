/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act } from "@testing-library/react";

const m = vi.hoisted(() => ({ getThread: vi.fn() }));
vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k, useLocale: () => "tr" }));
vi.mock("@/actions/booking-messages", () => ({
  getBookingThreadAction: m.getThread,
  sendBookingMessageAction: vi.fn(),
  reportBookingMessageAction: vi.fn(),
  setBookingMessageBlockAction: vi.fn(),
  moderateBookingMessageAction: vi.fn(),
}));

import BookingChat from "@/components/booking-messages/BookingChat";

/**
 * Yoklama karari `audience` prop'undan degil sunucunun iliskisinden: misafir sayfasini
 * "olarak goruntule" ile acan yonetici de yoklamaz (her okuma bir denetim satiri).
 */
const thread = (over: Record<string, unknown>) => ({
  success: true,
  data: {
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
    messages: [],
    serverTime: "2026-12-07T10:00:00.000Z",
    nextAfter: "2026-12-07T09:59:30.000Z",
    hasMore: false,
    pollIntervalMs: 5000,
    maxLength: 2000,
    ...over,
  },
});

async function pollsAfter(over: Record<string, unknown>) {
  m.getThread.mockResolvedValue(thread(over));
  render(<BookingChat bookingId="b1" audience="guest" timeZone="Europe/Istanbul" />);
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    vi.advanceTimersByTime(16_000);
    await Promise.resolve();
  });
  return m.getThread.mock.calls.length;
}

describe("BookingChat yoklamasi", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    m.getThread.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("katilimci yoklar ve ortusen imleci (nextAfter) gonderir", async () => {
    expect(await pollsAfter({})).toBeGreaterThan(1);
    expect(m.getThread.mock.calls[1][2]).toBe("2026-12-07T09:59:30.000Z");
  });

  it("taklit oturumunda (misafir sayfasi) yoklamaz", async () => {
    expect(await pollsAfter({ canSend: false, readOnlyReason: "impersonation" })).toBe(1);
  });

  it("sunucu iliskiyi admin derse audience ne olursa olsun yoklamaz", async () => {
    expect(await pollsAfter({ relation: "admin", canSend: false, readOnlyReason: "admin" })).toBe(1);
  });
});
