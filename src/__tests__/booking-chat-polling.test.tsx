/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, fireEvent } from "@testing-library/react";

const m = vi.hoisted(() => ({ getThread: vi.fn(), send: vi.fn() }));
vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k, useLocale: () => "tr" }));
vi.mock("@/actions/booking-messages", () => ({
  getBookingThreadAction: m.getThread,
  sendBookingMessageAction: m.send,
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

describe("BookingChat tekrar-deneme anahtari", () => {
  beforeEach(() => {
    m.getThread.mockReset();
    m.send.mockReset();
  });

  it("zaman asiminda ayni metin ayni anahtarla tekrar gider; basaridan sonra yeni anahtar", async () => {
    m.getThread.mockResolvedValue(thread({}));
    const view = render(<BookingChat bookingId="b1" audience="guest" timeZone="Europe/Istanbul" />);
    await act(async () => {
      await Promise.resolve();
    });
    const input = view.getByLabelText("inputLabel");
    const submit = async () => {
      await act(async () => {
        fireEvent.submit(input.closest("form")!);
        await Promise.resolve();
      });
    };
    fireEvent.change(input, { target: { value: "selam" } });
    m.send.mockRejectedValueOnce(new Error("timeout"));
    await submit();
    m.send.mockResolvedValueOnce({ success: true, data: { id: "m1", senderRole: "GUEST", mine: true, text: "selam", original: null, translated: false, sourceLang: "tr", hidden: false, canReport: false, createdAt: "2026-12-07T10:00:00.000Z" } });
    await submit();
    expect(m.send).toHaveBeenCalledTimes(2);
    const k1 = m.send.mock.calls[0][3];
    expect(k1).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(m.send.mock.calls[1][3]).toBe(k1);
    fireEvent.change(input, { target: { value: "ikinci" } });
    m.send.mockResolvedValueOnce({ success: false, code: "rate_limited" });
    await submit();
    expect(m.send.mock.calls[2][3]).not.toBe(k1);
  });
});
