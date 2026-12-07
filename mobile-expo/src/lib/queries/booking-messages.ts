import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../api";
import { useAuth } from "../auth";
import {
  appendSent,
  applyThreadResponse,
  EMPTY_CHAT,
  isMessagingDisabled,
  isPollable,
  olderCursor,
  sendErrorIsFinal,
  sendErrorNeedsReload,
  unreadMap,
  type ChatState,
} from "../booking-chat";
import { errorMessage } from "../errors";
import { newIdempotencyKey } from "../idempotency";
import i18n from "../i18n";
import type {
  AdminBookingMessages,
  BookingMessage,
  BookingMessageReportReason,
  BookingMessageUnread,
  BookingThread,
} from "../types";
import { useFeatureFlag } from "./config";
import { keys } from "./keys";

export const BOOKING_MESSAGING_FLAG = "booking_messaging";
type Side = "guest" | "partner";

/** `bookings` / `partner` altinda: kokteki bildirim dinleyicisi bunlari zaten tazeler. */
export const messageUnreadKey = (side: Side) =>
  side === "guest" ? (["bookings", "messageUnread"] as const) : (["partner", "messageUnread"] as const);

const UNREAD_POLL_MS = 60_000;
/** Uc kapali dediyse (data === null) uzun sure yeniden sorulmaz; on plana donus da tetiklemez. */
const DISABLED_STALE_MS = 10 * 60_000;

/**
 * Rozet sayilari. Uc kapaliysa (404 `feature_disabled`) `null` ve aralik DURUR: bayrak kapaliyken
 * her esnaf cihazi dakikada bir istek atiyordu (QA, PR #260). `polling` cagiran ekranin odagi
 * (`usePartnerBookings(polling)` deseni): acik sohbetin altinda ya da baska sekmede yoklamaz.
 */
export function useMessageUnread(side: Side, enabled: boolean, polling: boolean) {
  return useQuery({
    queryKey: messageUnreadKey(side),
    queryFn: async () => {
      try {
        return await api<BookingMessageUnread>(`/messages/unread?side=${side}`);
      } catch (e) {
        if (isMessagingDisabled(e)) return null;
        throw e;
      }
    },
    enabled,
    staleTime: (q) => (q.state.data === null ? DISABLED_STALE_MS : 15_000),
    refetchInterval: (q) => (!polling || q.state.data === null ? false : UNREAD_POLL_MS),
  });
}

/** Misafir rozetleri: bayrak misafirin kimligiyle degerlendirilir; kapaliyken istek yok. */
export function useGuestMessaging(polling: boolean) {
  const enabled = useFeatureFlag(BOOKING_MESSAGING_FLAG);
  const data = useMessageUnread("guest", enabled, polling).data;
  const unread = useMemo(() => unreadMap(data), [data]);
  return { enabled, unread };
}

/**
 * Esnaf/personel rozetleri. Sunucu bayragi rezervasyon basina misafir uzerinden degerlendirir;
 * esnafin kendi bayragi yanlis cevap verebilir, o yuzden bayrak sorulmaz, uc kendisi soyler.
 * Giris noktasi rozetten degil rezervasyonun `messagingEnabled` alanindan.
 */
export function usePartnerMessaging(polling: boolean) {
  const { state } = useAuth();
  const data = useMessageUnread("partner", state.status === "signedIn", polling).data;
  const unread = useMemo(() => unreadMap(data), [data]);
  return { unread, total: data?.total ?? 0 };
}

export type PendingMessage = {
  localId: string;
  body: string;
  /** Bekleyen mesaj basina bir kez uretilir; tekrar denemede ayni gider, sunucu ikinci satir acmaz. */
  idempotencyKey: string;
  status: "sending" | "failed";
  error?: string;
  /** Tekrar denemek ise yaramaz (uzunluk, kapanmis konusma). */
  final?: boolean;
};

export type ChatStatus = "loading" | "ready" | "disabled" | "error";

let localSeq = 0;

/**
 * Sohbet ekraninin durumu. Yoklama yalniz ekran odaktayken VE uygulama on plandayken;
 * yonetici ve taklit okumasi hic yoklamaz (her okuma denetim kaydi).
 */
export function useBookingChat(bookingId: string) {
  const queryClient = useQueryClient();
  const [chat, setChat] = useState<ChatState>(EMPTY_CHAT);
  const [status, setStatus] = useState<ChatStatus>("loading");
  const [loadError, setLoadError] = useState<unknown>(null);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const inFlight = useRef(false);
  const lastFetchAt = useRef(0);

  const fetchThread = useCallback(
    (params: Record<string, string>) => {
      const qs = new URLSearchParams({ lang: i18n.language, ...params }).toString();
      return api<BookingThread>(`/bookings/${bookingId}/messages?${qs}`);
    },
    [bookingId],
  );

  const load = useCallback(
    async (kind: "initial" | "poll", overflow = false) => {
      if (inFlight.current) return;
      const cursor = chatRef.current.cursor;
      if (kind === "poll" && !cursor) return;
      inFlight.current = true;
      let reload = false;
      try {
        const res = await fetchThread(kind === "poll" && cursor ? { after: cursor } : {});
        lastFetchAt.current = Date.now();
        setChat((prev) => applyThreadResponse(prev, res, kind === "initial" && overflow ? "reset" : kind));
        setStatus("ready");
        setLoadError(null);
        // Ortusen pencerede 100'den fazla mesaj: arada bosluk kalmasin, bastan oku.
        reload = kind === "poll" && res.hasMore;
      } catch (e) {
        if (isMessagingDisabled(e)) setStatus("disabled");
        // Yoklama hatasi sessiz: bir sonraki tur yeniden dener.
        else if (kind === "initial") {
          setLoadError(e);
          setStatus((s) => (s === "ready" ? s : "error"));
        }
      } finally {
        inFlight.current = false;
      }
      if (reload) await load("initial", true);
    },
    [fetchThread],
  );

  useEffect(() => {
    setChat(EMPTY_CHAT);
    setStatus("loading");
    void load("initial");
  }, [load]);

  const loadOlder = useCallback(async () => {
    const before = olderCursor(chatRef.current);
    if (!before || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const res = await fetchThread({ before });
      setChat((prev) => applyThreadResponse(prev, res, "older"));
    } catch (e) {
      if (isMessagingDisabled(e)) setStatus("disabled");
      else setOlderError(errorMessage(e, "bookingMessages"));
    } finally {
      setLoadingOlder(false);
    }
  }, [fetchThread, loadingOlder]);

  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => {
        setFocused(false);
        // Okuma okundu isaretledi: listedeki rozetler tazelensin.
        void queryClient.invalidateQueries({ queryKey: messageUnreadKey("guest") });
        void queryClient.invalidateQueries({ queryKey: messageUnreadKey("partner") });
      };
    }, [queryClient]),
  );
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setForeground(s === "active"));
    return () => sub.remove();
  }, []);

  const pollable = status === "ready" && isPollable(chat.thread);
  const pollMs = chat.thread?.pollIntervalMs ?? 0;
  useEffect(() => {
    if (!pollable || !focused || !foreground || pollMs <= 0) return;
    // On plana / odaga donuste hemen bir tur; az once okunduysa bekle.
    if (Date.now() - lastFetchAt.current >= pollMs) void load("poll");
    const timer = setInterval(() => void load("poll"), pollMs);
    return () => clearInterval(timer);
  }, [pollable, focused, foreground, pollMs, load]);

  const deliver = useCallback(
    async (localId: string, body: string, idempotencyKey: string) => {
      setPending((p) => p.map((m) => (m.localId === localId ? { ...m, status: "sending", error: undefined } : m)));
      try {
        const res = await api<{ message: BookingMessage }>(`/bookings/${bookingId}/messages`, {
          method: "POST",
          body: { body, lang: i18n.language },
          headers: { "Idempotency-Key": idempotencyKey },
        });
        setPending((p) => p.filter((m) => m.localId !== localId));
        setChat((prev) => appendSent(prev, res.message));
      } catch (e) {
        if (isMessagingDisabled(e)) setStatus("disabled");
        setPending((p) =>
          p.map((m) =>
            m.localId === localId
              ? { ...m, status: "failed", error: errorMessage(e, "bookingMessages"), final: sendErrorIsFinal(e) }
              : m,
          ),
        );
        if (sendErrorNeedsReload(e)) void load("initial");
      }
    },
    [bookingId, load],
  );

  const send = useCallback(
    (raw: string) => {
      const body = raw.trim();
      if (!body) return;
      const localId = `local-${++localSeq}`;
      const idempotencyKey = newIdempotencyKey();
      setPending((p) => [...p, { localId, body, idempotencyKey, status: "sending" }]);
      void deliver(localId, body, idempotencyKey);
    },
    [deliver],
  );

  const retry = useCallback(
    (localId: string) => {
      const m = pending.find((x) => x.localId === localId);
      if (m && m.status === "failed") void deliver(localId, m.body, m.idempotencyKey);
    },
    [pending, deliver],
  );

  const discard = useCallback((localId: string) => setPending((p) => p.filter((m) => m.localId !== localId)), []);

  return {
    chat,
    status,
    loadError,
    pending,
    sending: pending.some((m) => m.status === "sending"),
    pollable,
    loadingOlder,
    olderError,
    refresh: () => load("initial"),
    loadOlder,
    send,
    retry,
    discard,
  };
}

export function useBookingMessageBlock(bookingId: string) {
  return useMutation({
    mutationFn: (blocked: boolean) =>
      api<{ ok: true; blockedByMe: boolean }>(`/bookings/${bookingId}/messages/block`, {
        method: "PUT",
        body: { blocked },
      }),
  });
}

export function useReportBookingMessage() {
  return useMutation({
    mutationFn: (input: { messageId: string; reason: BookingMessageReportReason; note: string | null }) =>
      api<{ ok: true }>(`/messages/${input.messageId}/report`, {
        method: "POST",
        body: { reason: input.reason, note: input.note },
      }),
  });
}

export const adminBookingMessagesKey = (filter: "reported" | "hidden") =>
  [...keys.admin, "booking-messages", filter] as const;

/**
 * Moderasyon kuyrugu. Her okuma denetim kaydi yazar: otomatik yenileme yok, yalniz ekran
 * acilisi ve asagi cekme.
 */
export function useAdminBookingMessages(filter: "reported" | "hidden") {
  return useQuery({
    queryKey: adminBookingMessagesKey(filter),
    queryFn: () => api<AdminBookingMessages>(`/admin/booking-messages?filter=${filter}`),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useModerateBookingMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { messageId: string; action: "hide" | "unhide" | "dismiss"; reason?: string | null }) =>
      api<{ ok: true }>(`/admin/booking-messages/${input.messageId}`, {
        method: "PATCH",
        body: { action: input.action, reason: input.reason ?? null },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [...keys.admin, "booking-messages"] }),
  });
}
