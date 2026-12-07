import { ApiError } from "./api";
import type {
  BookingMessage,
  BookingMessageRelation,
  BookingMessageReportReason,
  BookingMessageUnread,
  BookingThread,
} from "./types";

/**
 * Rezervasyon sohbetinin saf kurallari (ekran ve kanca bunlari cagirir, testler bunlari olcer).
 * Sozlesme PR #259: websocket yok; acik ekranda `pollIntervalMs`de bir `?after=<nextAfter>`
 * ile yoklanir. `nextAfter = serverTime - 30 sn`: pencere bilerek ortusur, ayni mesaj iki kez
 * gelir; `id` ile tekillestirilir ve `(createdAt, id)` ile siralanir.
 */

/** Sunucudaki `MESSAGE_REPORT_REASONS` ile ayni sira (bildirim panelindeki liste). */
export const BOOKING_MESSAGE_REPORT_REASONS: readonly BookingMessageReportReason[] = [
  "SPAM",
  "OFFENSIVE",
  "HARASSMENT",
  "FALSE_INFO",
  "PERSONAL_INFO",
  "OTHER",
];

/** Sunucunun bildirdigi sinir gelmeden once (ilk yukleme) kullanilan ust sinir. */
export const DEFAULT_MESSAGE_MAX_LENGTH = 2000;

export type ThreadMeta = Omit<BookingThread, "messages">;

export type ChatState = {
  thread: ThreadMeta | null;
  /** `(createdAt, id)` sirali, `id` ile tekil. */
  messages: BookingMessage[];
  /** Sonraki yoklamanin `after`i; yalniz ilk yukleme ve yoklama yanitlari ilerletir. */
  cursor: string | null;
  /** "Daha eski" sayfasi var mi (`before` ile). */
  hasOlder: boolean;
};

export const EMPTY_CHAT: ChatState = { thread: null, messages: [], cursor: null, hasOlder: false };

/** Sunucuyla ayni sira: once zaman, esitse kimlik; ayni milisaniyedeki iki mesaj yer degistirmez. */
export function compareMessages(a: Pick<BookingMessage, "createdAt" | "id">, b: Pick<BookingMessage, "createdAt" | "id">) {
  const ta = Date.parse(a.createdAt);
  const tb = Date.parse(b.createdAt);
  if (ta !== tb) return ta < tb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Iki listeyi `id` ile birlestirir; yeni gelen surum eskisinin yerine gecer (yonetici sonradan
 * gizlediyse ya da ceviri sonradan geldiyse guncel hali kalir).
 */
export function mergeMessages(prev: readonly BookingMessage[], incoming: readonly BookingMessage[]): BookingMessage[] {
  if (incoming.length === 0) return prev as BookingMessage[];
  const byId = new Map(prev.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort(compareMessages);
}

/** Imlec geri gitmez: gec donen bir yanit daha yeni imleci ezmesin. */
function laterCursor(a: string | null, b: string): string {
  if (!a) return b;
  return Date.parse(b) >= Date.parse(a) ? b : a;
}

/**
 * Bir okuma yanitini duruma uygular.
 * - `initial`: ilk acilis ya da yeniden yukleme (engel degisti, gonderim reddedildi).
 * - `poll`: `?after=` yanitinin `hasMore`u "daha eski" sayfasini anlatmaz; dokunulmaz.
 * - `older`: `?before=` yaniti imleci ILERLETMEZ. Onun `nextAfter`i "simdi - 30 sn"dir;
 *   son yoklamadan bu yana gelen ama bu sayfada olmayan mesajlar atlanirdi.
 */
/**
 * `reset`: yoklama tasti (`hasMore`) ve en yeni sayfa yeniden okundu. Eldeki mesajlarla yeni
 * sayfa arasinda bosluk olabilir; ikisini birlestirmek boslugu gizler. Yeni sayfa tek basina
 * kalir, "daha eski" acik kalir ve geri sayfalama boslugu doldurur.
 */
export function applyThreadResponse(
  state: ChatState,
  res: BookingThread,
  kind: "initial" | "poll" | "older" | "reset",
): ChatState {
  const { messages: incoming, ...meta } = res;
  if (kind === "reset") {
    return {
      thread: meta,
      messages: mergeMessages([], incoming),
      cursor: laterCursor(state.cursor, res.nextAfter),
      hasOlder: true,
    };
  }
  const messages = mergeMessages(state.messages, incoming);
  if (kind === "older") {
    return { ...state, thread: meta, messages, hasOlder: res.hasMore };
  }
  if (kind === "poll") {
    return { ...state, thread: meta, messages, cursor: laterCursor(state.cursor, res.nextAfter) };
  }
  // Yeniden yuklemede elde daha eski sayfalar varsa "daha eski" durumu onlardan gelir.
  const keptOlder =
    state.messages.length > 0 &&
    incoming.length > 0 &&
    compareMessages(state.messages[0], incoming[0]) < 0;
  return {
    thread: meta,
    messages,
    cursor: laterCursor(state.cursor, res.nextAfter),
    hasOlder: keptOlder ? state.hasOlder : res.hasMore,
  };
}

/** Gonderim yaniti: yalniz mesaj eklenir; imlec ve meta yoklamaya kalir. */
export function appendSent(state: ChatState, message: BookingMessage): ChatState {
  return { ...state, messages: mergeMessages(state.messages, [message]) };
}

/** "Daha eski" istegi icin `before`: eldeki en eski mesajin ani. */
export function olderCursor(state: ChatState): string | null {
  return state.messages[0]?.createdAt ?? null;
}

/**
 * Sona eklenen, karsi taraftan gelen mesaj sayisi (ekran okuyucuya duyurulur). Basa eklenen
 * "daha eski" sayfasi sayilmaz.
 */
export function newIncomingCount(prev: readonly BookingMessage[], next: readonly BookingMessage[]): number {
  if (prev.length === 0) return 0;
  const last = prev[prev.length - 1].id;
  const idx = next.findIndex((m) => m.id === last);
  return next.slice(idx + 1).filter((m) => !m.mine).length;
}

/**
 * Yoklama karari sunucunun bildirdigi iliskiden: yonetici okumasi (dogrudan ya da "olarak
 * goruntule") her seferinde denetim kaydi yazar, yoklanmaz. Hesapsiz rezervasyonda konusma
 * yok; kapanmis pencerede kimse yazamaz.
 */
export function isPollable(thread: ThreadMeta | null): boolean {
  if (!thread || !thread.guestAccount) return false;
  if (thread.relation === "admin") return false;
  return thread.readOnlyReason !== "impersonation" && thread.readOnlyReason !== "admin" && thread.readOnlyReason !== "window_closed";
}

/** Salt okunur bandin metin anahtari (`bookingMessages.<key>`); yazilabiliyorsa null. */
export function readOnlyNoticeKey(thread: ThreadMeta): string | null {
  switch (thread.readOnlyReason) {
    case "no_guest_account":
      return "noGuestAccount";
    case "window_closed":
      return "windowClosed";
    case "blocked":
      return thread.blockedByMe ? "blockedByMe" : "blockedByOther";
    case "admin":
      return "adminReadNotice";
    case "impersonation":
      return "impersonationNotice";
    default:
      return null;
  }
}

export type SenderKind = "you" | "admin" | "shop" | "guest";

/** Etiket: kendi tarafim "Siz", yonetici "BagajPark Destek", digerleri karsi tarafin adi. */
export function senderKind(m: Pick<BookingMessage, "mine" | "senderRole">, relation: BookingMessageRelation): SenderKind {
  if (m.mine && relation !== "admin") return "you";
  if (m.senderRole === "ADMIN") return "admin";
  return m.senderRole === "PARTNER" ? "shop" : "guest";
}

/** Sunucunun `normalizeMessageBody`si: yalniz bosluk / gorunmez karakter bos sayilir. */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u2028-\u202F\u205F-\u206F\u3000\uFEFF]/g;
export function hasSendableText(raw: string): boolean {
  return raw.trim().replace(INVISIBLE, "").trim().length > 0;
}

/** Mesajlasma bu rezervasyon (ya da hic kimse) icin kapali: arayuz sessizce gizlenir. */
export function isMessagingDisabled(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && err.code === "feature_disabled";
}

/** Gonderim hatasindan sonra konusmanin durumu yeniden okunmali mi (pencere kapandi, engel). */
export function sendErrorNeedsReload(err: unknown): boolean {
  return err instanceof ApiError && ["read_only", "blocked", "no_thread", "forbidden"].includes(err.code);
}

/** Tekrar denemek ise yaramaz: ayni govde ayni sebeple reddedilir. */
export function sendErrorIsFinal(err: unknown): boolean {
  return err instanceof ApiError && ["too_long", "empty", "read_only", "blocked", "no_thread", "forbidden"].includes(err.code);
}

/** Rozet haritasi: rezervasyon -> okunmamis. Uc kapaliysa (null) bos. */
export function unreadMap(data: BookingMessageUnread | null | undefined): ReadonlyMap<string, number> {
  return new Map((data?.bookings ?? []).filter((b) => b.unread > 0).map((b) => [b.bookingId, b.unread]));
}
