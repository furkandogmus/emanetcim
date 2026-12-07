/**
 * Sohbet yoklamasinin saf kurallari (PR #259 sozlesmesi): ortusen imlec, kimlikle tekillestirme,
 * (createdAt, id) sirasi ve "daha eski" sayfasinin imleci ilerletmemesi.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { ApiError } from "@/lib/api";
import {
  appendSent,
  applyThreadResponse,
  EMPTY_CHAT,
  hasSendableText,
  isMessagingDisabled,
  isPollable,
  mergeMessages,
  newIncomingCount,
  olderCursor,
  readOnlyNoticeKey,
  senderKind,
  unreadMap,
  type ChatState,
} from "@/lib/booking-chat";
import type { BookingMessage, BookingThread } from "@/lib/types";

jest.mock("expo-secure-store", () => ({}));

function msg(id: string, createdAt: string, over: Partial<BookingMessage> = {}): BookingMessage {
  return {
    id,
    senderRole: "PARTNER",
    mine: false,
    text: `t-${id}`,
    original: null,
    translated: false,
    sourceLang: "tr",
    hidden: false,
    canReport: true,
    createdAt,
    ...over,
  };
}

function thread(messages: BookingMessage[], over: Partial<BookingThread> = {}): BookingThread {
  return {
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
    messages,
    serverTime: "2026-12-08T10:00:30.000Z",
    nextAfter: "2026-12-08T10:00:00.000Z",
    hasMore: false,
    pollIntervalMs: 5000,
    maxLength: 2000,
    ...over,
  };
}

const ids = (s: ChatState) => s.messages.map((m) => m.id);

describe("mergeMessages", () => {
  it("dedupes by id and keeps the newer version (late translation / hide)", () => {
    const a = msg("a", "2026-12-08T10:00:00.000Z");
    const merged = mergeMessages([a], [{ ...a, hidden: true, text: null }]);
    expect(merged).toHaveLength(1);
    expect(merged[0].hidden).toBe(true);
  });

  it("sorts by createdAt, then id for the same millisecond", () => {
    const merged = mergeMessages(
      [msg("b", "2026-12-08T10:00:00.000Z"), msg("c", "2026-12-08T10:00:01.000Z")],
      [msg("a", "2026-12-08T10:00:00.000Z"), msg("z", "2026-12-08T09:59:59.000Z")],
    );
    expect(merged.map((m) => m.id)).toEqual(["z", "a", "b", "c"]);
  });
});

describe("applyThreadResponse", () => {
  const first = applyThreadResponse(
    EMPTY_CHAT,
    thread([msg("1", "2026-12-08T09:59:50.000Z"), msg("2", "2026-12-08T09:59:55.000Z")], { hasMore: true }),
    "initial",
  );

  it("initial load sets cursor to nextAfter and hasOlder from hasMore", () => {
    expect(ids(first)).toEqual(["1", "2"]);
    expect(first.cursor).toBe("2026-12-08T10:00:00.000Z");
    expect(first.hasOlder).toBe(true);
  });

  it("an overlapping poll returns already-seen messages; they are not duplicated", () => {
    const polled = applyThreadResponse(
      first,
      thread([msg("2", "2026-12-08T09:59:55.000Z"), msg("3", "2026-12-08T10:00:20.000Z")], {
        nextAfter: "2026-12-08T10:00:05.000Z",
        hasMore: false,
      }),
      "poll",
    );
    expect(ids(polled)).toEqual(["1", "2", "3"]);
    expect(polled.cursor).toBe("2026-12-08T10:00:05.000Z");
    // Yoklamanin hasMore'u "daha eski" sayfasini anlatmaz.
    expect(polled.hasOlder).toBe(true);
  });

  it("a late commit inside the 30 s overlap is still picked up", () => {
    // Mesaj 10:00:01'de olustu ama ilk yoklamadan sonra commit edildi; imlec 10:00:00.
    const late = applyThreadResponse(first, thread([msg("late", "2026-12-08T10:00:01.000Z")]), "poll");
    expect(ids(late)).toContain("late");
  });

  it("overflow reload (reset) drops the gapped set, keeps hasOlder open so paging back fills the gap", () => {
    // Tum gecmis yuklu (hasOlder false), sonra bir yoklama tasti: en yeni sayfa 2 ile 50 arasini atliyor.
    const allLoaded = { ...first, hasOlder: false };
    const reset = applyThreadResponse(
      allLoaded,
      thread([msg("50", "2026-12-08T10:05:00.000Z"), msg("51", "2026-12-08T10:05:01.000Z")], {
        nextAfter: "2026-12-08T10:05:30.000Z",
        hasMore: false,
      }),
      "reset",
    );
    expect(ids(reset)).toEqual(["50", "51"]);
    expect(reset.hasOlder).toBe(true);
    expect(reset.cursor).toBe("2026-12-08T10:05:30.000Z");
    expect(olderCursor(reset)).toBe("2026-12-08T10:05:00.000Z");
  });

  it("the cursor never moves backwards", () => {
    const s = applyThreadResponse(first, thread([], { nextAfter: "2026-12-08T09:00:00.000Z" }), "poll");
    expect(s.cursor).toBe("2026-12-08T10:00:00.000Z");
  });

  it("an older (before) page prepends, updates hasOlder and does NOT advance the cursor", () => {
    expect(olderCursor(first)).toBe("2026-12-08T09:59:50.000Z");
    const older = applyThreadResponse(
      first,
      thread([msg("0", "2026-12-08T09:00:00.000Z")], { nextAfter: "2026-12-08T11:00:00.000Z", hasMore: false }),
      "older",
    );
    expect(ids(older)).toEqual(["0", "1", "2"]);
    expect(older.hasOlder).toBe(false);
    expect(older.cursor).toBe(first.cursor);
  });

  it("a reload after loading older pages keeps them and their hasOlder", () => {
    const older = applyThreadResponse(first, thread([msg("0", "2026-12-08T09:00:00.000Z")], { hasMore: false }), "older");
    const reloaded = applyThreadResponse(
      older,
      thread([msg("1", "2026-12-08T09:59:50.000Z"), msg("2", "2026-12-08T09:59:55.000Z")], { hasMore: true }),
      "initial",
    );
    expect(ids(reloaded)).toEqual(["0", "1", "2"]);
    expect(reloaded.hasOlder).toBe(false);
  });

  it("a sent message is merged without touching the cursor", () => {
    const s = appendSent(first, msg("mine", "2026-12-08T10:00:10.000Z", { mine: true }));
    expect(ids(s)).toEqual(["1", "2", "mine"]);
    expect(s.cursor).toBe(first.cursor);
    // Yoklama ayni mesaji tekrar getirince cift olmaz.
    const polled = applyThreadResponse(s, thread([msg("mine", "2026-12-08T10:00:10.000Z", { mine: true })]), "poll");
    expect(ids(polled)).toEqual(["1", "2", "mine"]);
  });
});

describe("newIncomingCount", () => {
  const a = msg("a", "2026-12-08T10:00:00.000Z");
  it("counts only appended messages from the other side", () => {
    const next = [a, msg("b", "2026-12-08T10:00:01.000Z", { mine: true }), msg("c", "2026-12-08T10:00:02.000Z")];
    expect(newIncomingCount([a], next)).toBe(1);
  });
  it("ignores a prepended older page", () => {
    expect(newIncomingCount([a], [msg("old", "2026-12-08T09:00:00.000Z"), a])).toBe(0);
  });
});

describe("thread rules", () => {
  const meta = (over: Partial<BookingThread>) => {
    const { messages: _m, ...rest } = thread([], over);
    return rest;
  };

  it("never polls admin or impersonation reads (each read is audited)", () => {
    expect(isPollable(meta({}))).toBe(true);
    expect(isPollable(meta({ relation: "admin", readOnlyReason: "admin" }))).toBe(false);
    expect(isPollable(meta({ readOnlyReason: "impersonation" }))).toBe(false);
    expect(isPollable(meta({ guestAccount: false, readOnlyReason: "no_guest_account" }))).toBe(false);
    expect(isPollable(meta({ readOnlyReason: "blocked" }))).toBe(true);
    expect(isPollable(null)).toBe(false);
  });

  it("maps the read-only reason to its banner", () => {
    expect(readOnlyNoticeKey(meta({}))).toBeNull();
    expect(readOnlyNoticeKey(meta({ readOnlyReason: "window_closed" }))).toBe("windowClosed");
    expect(readOnlyNoticeKey(meta({ readOnlyReason: "blocked", blockedByMe: true }))).toBe("blockedByMe");
    expect(readOnlyNoticeKey(meta({ readOnlyReason: "blocked", blockedByOther: true }))).toBe("blockedByOther");
    expect(readOnlyNoticeKey(meta({ readOnlyReason: "no_guest_account" }))).toBe("noGuestAccount");
  });

  it("labels senders by side", () => {
    expect(senderKind({ mine: true, senderRole: "GUEST" }, "guest")).toBe("you");
    expect(senderKind({ mine: false, senderRole: "ADMIN" }, "guest")).toBe("admin");
    expect(senderKind({ mine: false, senderRole: "PARTNER" }, "guest")).toBe("shop");
    expect(senderKind({ mine: false, senderRole: "GUEST" }, "operator")).toBe("guest");
    // Yonetici gorunumunde "Siz" yok.
    expect(senderKind({ mine: true, senderRole: "PARTNER" }, "admin")).toBe("shop");
  });

  it("treats whitespace and invisible characters as empty, like the server", () => {
    expect(hasSendableText("  \n ")).toBe(false);
    expect(hasSendableText("​﻿")).toBe(false);
    expect(hasSendableText(" merhaba ")).toBe(true);
  });

  it("recognises feature_disabled only as 404", () => {
    expect(isMessagingDisabled(new ApiError(404, "feature_disabled"))).toBe(true);
    expect(isMessagingDisabled(new ApiError(404, "not_found"))).toBe(false);
    expect(isMessagingDisabled(new Error("x"))).toBe(false);
  });

  it("unreadMap drops zero counts and survives a disabled endpoint", () => {
    expect(unreadMap(null).size).toBe(0);
    const m = unreadMap({ total: 2, bookings: [{ bookingId: "b1", unread: 2 }, { bookingId: "b2", unread: 0 }] });
    expect([...m]).toEqual([["b1", 2]]);
  });
});
