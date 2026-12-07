"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Ban, EyeOff, Flag, Languages, Loader2, MessageCircle, RefreshCw, Send } from "lucide-react";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import {
  getBookingThreadAction,
  moderateBookingMessageAction,
  reportBookingMessageAction,
  sendBookingMessageAction,
  setBookingMessageBlockAction,
} from "@/actions/booking-messages";
import { MESSAGE_REPORT_REASONS, type MessageReportReason } from "@/lib/booking-messaging";
import { formatDateTimeInZone } from "@/lib/format-datetime";
import type { MessageView, ThreadView } from "@/services/BookingMessageService";

type Audience = "guest" | "partner" | "admin";
type Meta = Omit<ThreadView, "messages">;

const KNOWN_ERRORS = new Set([
  "feature_disabled",
  "not_found",
  "forbidden",
  "no_thread",
  "read_only",
  "blocked",
  "rate_limited",
  "empty",
  "too_long",
  "invalid_reason",
  "auth",
]);

function mergeMessages(prev: MessageView[], next: MessageView[]): MessageView[] {
  const byId = new Map(prev.map((m) => [m.id, m]));
  for (const m of next) byId.set(m.id, m);
  // Sunucuyla ayni sira: (createdAt, id); ayni milisaniyedeki iki mesaj yer degistirmez.
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * Rezervasyon sohbeti (misafir, esnaf, yonetici). Websocket yok: acik ve gorunur sekmede
 * `pollIntervalMs`de bir yoklar, sekme gizlenince durur. Yonetici okumasi (dogrudan ya da
 * "olarak goruntule") YOKLAMAZ: her okuma denetim kaydi yazar. Karar `audience`tan degil
 * sunucunun bildirdigi iliskiden: misafir sayfasini goruntuleyen yonetici de yoklamaz.
 */
export default function BookingChat({
  bookingId,
  audience,
  timeZone,
}: {
  bookingId: string;
  audience: Audience;
  timeZone: string;
}) {
  const t = useTranslations("BookingMessages");
  const locale = useLocale();
  const inputId = useId();
  const counterId = useId();
  const reasonId = useId();
  const noteId = useId();
  const hideReasonId = useId();

  const [meta, setMeta] = useState<Meta | null>(null);
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [disabled, setDisabled] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showOriginal, setShowOriginal] = useState<Set<string>>(new Set());
  const [reportFor, setReportFor] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState<MessageReportReason | "">("");
  const [reportNote, setReportNote] = useState("");
  const [blockOpen, setBlockOpen] = useState(false);
  const [hideFor, setHideFor] = useState<string | null>(null);
  const [hideReason, setHideReason] = useState("");
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const cursor = useRef<string | null>(null);
  // Bekleyen mesajin tekrar-deneme anahtari: zaman asiminda ayni metin yeniden gonderilirse ayni
  // anahtar gider ve sunucu ikinci satir acmaz. Metin degisirse ya da gonderim basarirsa sifirlanir.
  const pendingKey = useRef<{ body: string; key: string } | null>(null);
  const inFlight = useRef(false);
  const listRef = useRef<HTMLOListElement>(null);

  const errorText = useCallback(
    (code: string) => (KNOWN_ERRORS.has(code) ? t(`errors.${code}`, { max: meta?.maxLength ?? 2000 }) : t("errors.generic")),
    [t, meta?.maxLength],
  );

  const load = useCallback(
    async (incremental: boolean) => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const r = await getBookingThreadAction(bookingId, locale, incremental ? cursor.current : null);
        if (!r.success) {
          if (r.code === "feature_disabled" || r.code === "not_found") setDisabled(true);
          return;
        }
        const { messages: incoming, ...rest } = r.data;
        // Ortusen imlec (sunucu `serverTime - 30 sn` verir); tekrar gelenler kimlikle birlesir.
        cursor.current = rest.nextAfter;
        setMeta(rest);
        if (!incremental) setHasOlder(rest.hasMore);
        setMessages((prev) => (incremental ? mergeMessages(prev, incoming) : incoming));
      } catch {
        // Gecici ag hatasi: bir sonraki yoklama yeniden dener.
      } finally {
        inFlight.current = false;
      }
    },
    [bookingId, locale],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const pollable = !!meta && !disabled && meta.relation !== "admin" && meta.readOnlyReason !== "impersonation";
  const pollMs = meta?.pollIntervalMs ?? 0;

  // Gorunur sekmede yoklama; gizliyken durur, geri gelince hemen bir kez okur.
  useEffect(() => {
    if (!pollable) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer || document.visibilityState !== "visible") return;
      timer = setInterval(() => void load(true), pollMs);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void load(true);
        start();
      } else stop();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pollable, pollMs, load]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  if (disabled || !meta) return null;

  async function loadOlder() {
    const oldest = messages[0]?.createdAt;
    if (!oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const r = await getBookingThreadAction(bookingId, locale, null, oldest);
      if (r.success) {
        setHasOlder(r.data.hasMore);
        setMessages((prev) => mergeMessages(prev, r.data.messages));
      }
    } catch {
      setError(t("errors.generic"));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      const key = pendingKey.current?.body === body ? pendingKey.current.key : crypto.randomUUID();
      pendingKey.current = { body, key };
      const r = await sendBookingMessageAction(bookingId, body, locale, key);
      if (!r.success) {
        setError(errorText(r.code));
        if (r.code === "read_only" || r.code === "blocked") void load(false);
        return;
      }
      pendingKey.current = null;
      setText("");
      setMessages((prev) => mergeMessages(prev, [r.data]));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setSending(false);
    }
  }

  async function submitReport() {
    if (!reportFor || !reportReason) return;
    const r = await reportBookingMessageAction(reportFor, reportReason, reportNote.trim() || null).catch(() => null);
    setReportFor(null);
    setReportReason("");
    setReportNote("");
    if (r?.success) setNotice(t("reported"));
    else setError(errorText(r && !r.success ? r.code : "generic"));
  }

  async function toggleBlock() {
    setBlockOpen(false);
    const r = await setBookingMessageBlockAction(bookingId, !meta!.blockedByMe).catch(() => null);
    if (!r?.success) setError(errorText(r && !r.success ? r.code : "generic"));
    void load(false);
  }

  async function moderate(messageId: string, action: "hide" | "unhide" | "dismiss", reason: string | null = null) {
    const r = await moderateBookingMessageAction(messageId, action, reason).catch(() => null);
    if (!r?.success) setError(errorText(r && !r.success ? r.code : "generic"));
    void load(false);
  }

  const senderLabel = (m: MessageView) => {
    if (m.mine && audience !== "admin") return t("you");
    if (m.senderRole === "ADMIN") return t("senderAdmin");
    if (m.senderRole === "PARTNER") return audience === "guest" ? meta.shopName : t("senderPartner");
    return audience === "partner" ? (meta.counterpartName ?? t("senderGuest")) : t("senderGuest");
  };

  const statusLine =
    meta.readOnlyReason === "no_guest_account"
      ? t("noGuestAccount")
      : meta.readOnlyReason === "window_closed"
        ? t("windowClosed")
        : meta.readOnlyReason === "blocked"
          ? meta.blockedByMe
            ? t("blockedByMe")
            : t("blockedByOther")
          : meta.readOnlyReason === "admin"
            ? t("adminReadNotice")
            : meta.closesAt
              ? t("windowClosesAt", { date: formatDateTimeInZone(meta.closesAt, { locale, timeZone, dateStyle: "medium" }) })
              : null;
  const headingId = `${inputId}-heading`;

  return (
    <section id="messages" aria-labelledby={headingId} className="id-surface p-6">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 id={headingId} className="flex items-center gap-2 text-lg id-display text-gray-900">
            <MessageCircle size={20} aria-hidden="true" />
            {t("title")}
          </h2>
          {meta.guestAccount && audience !== "admin" && (
            <p className="mt-1 text-sm text-gray-500">{audience === "guest" ? t("subtitleGuest") : t("subtitlePartner")}</p>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          {!pollable && (
            <button
              type="button"
              onClick={() => void load(false)}
              className="inline-flex min-h-[2.75rem] items-center gap-1 rounded-xl border border-gray-200 px-3 text-sm font-bold"
            >
              <RefreshCw size={16} aria-hidden="true" />
              {t("refresh")}
            </button>
          )}
          {meta.canBlock && meta.guestAccount && (
            <button
              type="button"
              onClick={() => setBlockOpen(true)}
              className="inline-flex min-h-[2.75rem] items-center gap-1 rounded-xl border border-gray-200 px-3 text-sm font-bold text-gray-700"
            >
              <Ban size={16} aria-hidden="true" />
              {meta.blockedByMe ? t("unblock") : t("block")}
            </button>
          )}
        </div>
      </div>

      {statusLine && <p className="mb-3 rounded-2xl bg-gray-50 p-3 text-sm text-gray-600">{statusLine}</p>}

      {meta.guestAccount && (
        <ol
          ref={listRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-labelledby={headingId}
          className="mb-4 max-h-[28rem] space-y-3 overflow-y-auto"
        >
          {hasOlder && (
            <li className="text-center">
              <button
                type="button"
                onClick={() => void loadOlder()}
                disabled={loadingOlder}
                className="min-h-[2.75rem] text-xs font-bold text-gray-500 underline disabled:opacity-50"
              >
                {t("loadOlder")}
              </button>
            </li>
          )}
          {messages.length === 0 && <li className="text-sm text-gray-400">{t("empty")}</li>}
          {messages.map((m) => {
            const original = showOriginal.has(m.id);
            return (
              <li key={m.id} className={`flex flex-col ${m.mine && audience !== "admin" ? "items-end" : "items-start"}`}>
                <span className="mb-1 text-xs font-bold text-gray-500">
                  {senderLabel(m)} · {formatDateTimeInZone(m.createdAt, { locale, timeZone, dateStyle: "short", timeStyle: "short" })}
                </span>
                <div
                  className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2 text-sm ${
                    m.mine && audience !== "admin" ? "id-accent-bg" : "bg-gray-100 text-gray-900"
                  } ${m.hidden ? "opacity-60" : ""}`}
                >
                  {m.text === null ? <em>{t("hiddenMessage")}</em> : original && m.original ? m.original : m.text}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-gray-500">
                  {m.translated && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 underline"
                      aria-pressed={original}
                      onClick={() =>
                        setShowOriginal((prev) => {
                          const next = new Set(prev);
                          if (next.has(m.id)) next.delete(m.id);
                          else next.add(m.id);
                          return next;
                        })
                      }
                    >
                      <Languages size={14} aria-hidden="true" />
                      {t("translated")} · {original ? t("showTranslation") : t("showOriginal")}
                    </button>
                  )}
                  {m.canReport && (
                    <button type="button" className="inline-flex items-center gap-1 underline" onClick={() => setReportFor(m.id)}>
                      <Flag size={14} aria-hidden="true" />
                      {t("report")}
                    </button>
                  )}
                  {meta.relation === "admin" && (
                    <>
                      {m.hidden && <span>{t("hiddenMessage")}</span>}
                      {(m.openReportCount ?? 0) > 0 && <span>{t("reportsCount", { count: m.openReportCount ?? 0 })}</span>}
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 underline"
                        onClick={() => (m.hidden ? void moderate(m.id, "unhide") : setHideFor(m.id))}
                      >
                        <EyeOff size={14} aria-hidden="true" />
                        {m.hidden ? t("unhide") : t("hide")}
                      </button>
                      {(m.openReportCount ?? 0) > 0 && !m.hidden && (
                        <button type="button" className="underline" onClick={() => void moderate(m.id, "dismiss")}>
                          {t("dismiss")}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <p role="status" className="sr-only">
        {notice ?? ""}
      </p>
      {notice && <p className="mb-2 text-sm text-green-700">{notice}</p>}
      {error && (
        <p role="alert" className="mb-2 text-sm text-red-600">
          {error}
        </p>
      )}

      {meta.canSend && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="flex flex-col gap-2"
        >
          <label htmlFor={inputId} className="sr-only">
            {t("inputLabel")}
          </label>
          <textarea
            id={inputId}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            maxLength={meta.maxLength}
            rows={2}
            aria-describedby={counterId}
            aria-label={t("inputLabel")}
            placeholder={t("placeholder")}
            className="w-full resize-none rounded-2xl border border-gray-200 p-3 text-sm"
          />
          <div className="flex items-center justify-between">
            <span id={counterId} className="text-xs text-gray-400">
              {t("charCount", { count: text.length, max: meta.maxLength })}
            </span>
            <button
              type="submit"
              disabled={sending || !text.trim()}
              className="btn-ui btn-ui-md btn-ui-primary disabled:opacity-50"
            >
              {sending ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
              {sending ? t("sending") : t("send")}
            </button>
          </div>
        </form>
      )}

      <ConfirmDialog
        open={reportFor !== null}
        title={t("reportTitle")}
        message=""
        confirmLabel={t("reportSubmit")}
        cancelLabel={t("cancel")}
        confirmDisabled={!reportReason}
        onConfirm={() => void submitReport()}
        onCancel={() => setReportFor(null)}
      >
        <div className="flex flex-col gap-2 text-left">
          <label htmlFor={reasonId} className="text-sm font-bold">
            {t("reportReasonLabel")}
          </label>
          <select
            id={reasonId}
            value={reportReason}
            onChange={(e) => setReportReason(e.target.value as MessageReportReason)}
            className="rounded-xl border border-gray-200 p-2"
          >
            <option value="" disabled>
              {t("reportReasonLabel")}
            </option>
            {MESSAGE_REPORT_REASONS.map((r) => (
              <option key={r} value={r}>
                {t(`reasons.${r}`)}
              </option>
            ))}
          </select>
          <label htmlFor={noteId} className="text-sm font-bold">
            {t("reportNoteLabel")}
          </label>
          <textarea
            id={noteId}
            value={reportNote}
            onChange={(e) => setReportNote(e.target.value)}
            maxLength={500}
            rows={3}
            className="rounded-xl border border-gray-200 p-2"
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={blockOpen}
        title={meta.blockedByMe ? t("unblock") : t("blockConfirmTitle")}
        message={meta.blockedByMe ? "" : audience === "guest" ? t("blockConfirmGuest") : t("blockConfirmPartner")}
        confirmLabel={meta.blockedByMe ? t("unblock") : t("block")}
        cancelLabel={t("cancel")}
        onConfirm={() => void toggleBlock()}
        onCancel={() => setBlockOpen(false)}
      />

      <ConfirmDialog
        open={hideFor !== null}
        title={t("hide")}
        message=""
        confirmLabel={t("hide")}
        cancelLabel={t("cancel")}
        onConfirm={() => {
          const id = hideFor;
          setHideFor(null);
          if (id) void moderate(id, "hide", hideReason.trim() || null);
          setHideReason("");
        }}
        onCancel={() => setHideFor(null)}
      >
        <div className="flex flex-col gap-2 text-left">
          <label htmlFor={hideReasonId} className="text-sm font-bold">
            {t("hideReasonLabel")}
          </label>
          <textarea
            id={hideReasonId}
            value={hideReason}
            onChange={(e) => setHideReason(e.target.value)}
            maxLength={200}
            rows={2}
            className="rounded-xl border border-gray-200 p-2"
          />
        </div>
      </ConfirmDialog>
    </section>
  );
}
