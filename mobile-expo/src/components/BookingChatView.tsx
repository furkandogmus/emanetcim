import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { EllipsisVertical, RefreshCw, SendHorizontal } from "lucide-react-native";
import { useTranslation } from "react-i18next";

import { Input } from "@/components/Field";
import { ReasonSheet } from "@/components/ReasonSheet";
import { Sheet } from "@/components/Sheet";
import { StackHeader } from "@/components/StackHeader";
import { AppText, Banner, Button, CenterMessage, IconButton, Loading } from "@/components/ui";
import {
  BOOKING_MESSAGE_REPORT_REASONS,
  DEFAULT_MESSAGE_MAX_LENGTH,
  hasSendableText,
  newIncomingCount,
  readOnlyNoticeKey,
  senderKind,
  type ThreadMeta,
} from "@/lib/booking-chat";
import { errorMessage } from "@/lib/errors";
import { formatDay, formatDayTime } from "@/lib/format";
import { flipInRtl } from "@/lib/rtl";
import {
  useBookingChat,
  useBookingMessageBlock,
  useModerateBookingMessage,
  useReportBookingMessage,
  type PendingMessage,
} from "@/lib/queries";
import type { BookingMessage, BookingMessageReportReason } from "@/lib/types";
import { colors, fonts, radius, space } from "@/theme/tokens";

export type ChatSide = "guest" | "partner" | "admin";
type Row = { kind: "message"; m: BookingMessage } | { kind: "pending"; p: PendingMessage };

const NS = "bookingMessages";
/** Sunucunun gizleme nedeni siniri (`reason.max(200)`); ReasonSheet notu 500'e izin verir. */
const HIDE_REASON_MAX = 200;

/**
 * Rezervasyon sohbeti: misafir, esnaf/personel ve yonetici ayni ekran. Kim oldugumuzu sunucu
 * soyler (`relation`); `side` yalniz metin seciminde (alt baslik, engel onayi) kullanilir.
 */
export function BookingChatView({ bookingId, side }: { bookingId: string; side: ChatSide }) {
  const { t } = useTranslation();
  const chat = useBookingChat(bookingId);
  const thread = chat.chat.thread;
  const messages = chat.chat.messages;
  const block = useBookingMessageBlock(bookingId);
  const report = useReportBookingMessage();
  const moderate = useModerateBookingMessage();

  const [text, setText] = useState("");
  const [showOriginal, setShowOriginal] = useState<ReadonlySet<string>>(new Set());
  const [menuFor, setMenuFor] = useState<BookingMessage | null>(null);
  const [threadMenu, setThreadMenu] = useState(false);
  const [reportFor, setReportFor] = useState<BookingMessage | null>(null);
  const [reportReason, setReportReason] = useState<BookingMessageReportReason | null>(null);
  const [reportNote, setReportNote] = useState("");
  const [reportError, setReportError] = useState<string | null>(null);
  const [hideFor, setHideFor] = useState<BookingMessage | null>(null);
  const [hideReason, setHideReason] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  // Karsidan yeni mesaj ekran okuyucuya duyurulur (ilk yukleme ve "daha eski" haric).
  const announced = useRef<BookingMessage[] | null>(null);
  useEffect(() => {
    if (chat.status !== "ready") return;
    const prev = announced.current;
    announced.current = messages;
    const n = prev ? newIncomingCount(prev, messages) : 0;
    if (n > 0) AccessibilityInfo.announceForAccessibility(t(`${NS}.newMessages`, { count: n }));
  }, [messages, chat.status, t]);

  const listRef = useRef<FlatList<Row>>(null);
  const atBottom = useRef(true);
  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
    atBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 80;
  }

  if (chat.status === "loading") {
    return (
      <Frame title={t(`${NS}.title`)}>
        <Loading />
      </Frame>
    );
  }
  if (chat.status === "disabled") {
    return (
      <Frame title={t(`${NS}.title`)}>
        <CenterMessage
          title={t(`${NS}.disabledTitle`)}
          body={t(`${NS}.disabledBody`)}
          action={<Button variant="secondary" title={t("common.back")} onPress={() => router.back()} />}
        />
      </Frame>
    );
  }
  if (chat.status === "error" || !thread) {
    return (
      <Frame title={t(`${NS}.title`)}>
        <CenterMessage
          title={errorMessage(chat.loadError, NS)}
          action={<Button variant="secondary" title={t("common.retry")} onPress={() => void chat.refresh()} />}
        />
      </Frame>
    );
  }

  const relation = thread.relation;
  const isAdmin = relation === "admin";
  const maxLength = thread.maxLength || DEFAULT_MESSAGE_MAX_LENGTH;
  const notice = readOnlyNoticeKey(thread);
  const rows: Row[] = [
    ...messages.map((m): Row => ({ kind: "message", m })),
    ...chat.pending.map((p): Row => ({ kind: "pending", p })),
  ];
  const canSubmit = thread.canSend && hasSendableText(text) && !chat.sending;

  function senderLabel(m: BookingMessage, meta: ThreadMeta) {
    switch (senderKind(m, meta.relation)) {
      case "you":
        return t(`${NS}.you`);
      case "admin":
        return t(`${NS}.senderAdmin`);
      case "shop":
        return meta.relation === "guest" ? meta.shopName : t(`${NS}.senderPartner`);
      default:
        return meta.relation === "operator" ? (meta.counterpartName ?? t(`${NS}.senderGuest`)) : t(`${NS}.senderGuest`);
    }
  }

  function submit() {
    if (!canSubmit) return;
    atBottom.current = true;
    chat.send(text);
    setText("");
  }

  function confirmBlock() {
    setThreadMenu(false);
    setMenuFor(null);
    const blocking = !thread!.blockedByMe;
    Alert.alert(
      blocking ? t(`${NS}.blockConfirmTitle`) : t(`${NS}.unblock`),
      blocking ? (relation === "guest" ? t(`${NS}.blockConfirmGuest`) : t(`${NS}.blockConfirmPartner`)) : t(`${NS}.unblockConfirmBody`),
      [
        { text: t(`${NS}.cancel`), style: "cancel" },
        {
          text: blocking ? t(`${NS}.block`) : t(`${NS}.unblock`),
          style: blocking ? "destructive" : "default",
          onPress: () =>
            block.mutate(blocking, {
              onSuccess: () => void chat.refresh(),
              onError: (e) => setActionError(errorMessage(e, NS)),
            }),
        },
      ],
    );
  }

  function openReport(m: BookingMessage) {
    setMenuFor(null);
    setReportReason(null);
    setReportNote("");
    setReportError(null);
    setReportFor(m);
  }

  function submitReport() {
    if (!reportFor || !reportReason) return;
    report.mutate(
      { messageId: reportFor.id, reason: reportReason, note: reportNote.trim() || null },
      {
        onSuccess: () => {
          setReportFor(null);
          Alert.alert(t(`${NS}.reportedTitle`), t(`${NS}.reportedBody`), [{ text: t("common.ok") }]);
        },
        onError: (e) => setReportError(errorMessage(e, NS)),
      },
    );
  }

  function runModeration(m: BookingMessage, action: "hide" | "unhide" | "dismiss", reason: string | null = null) {
    moderate.mutate(
      { messageId: m.id, action, reason },
      {
        onSuccess: () => {
          setHideFor(null);
          void chat.refresh();
        },
        onError: (e) => setActionError(errorMessage(e, NS)),
      },
    );
  }

  const messageActions = (m: BookingMessage) => {
    const out: { key: string; title: string; danger?: boolean; onPress: () => void }[] = [];
    if (isAdmin) {
      if (m.hidden) out.push({ key: "unhide", title: t(`${NS}.unhide`), onPress: () => { setMenuFor(null); runModeration(m, "unhide"); } });
      else out.push({ key: "hide", title: t(`${NS}.hide`), danger: true, onPress: () => { setMenuFor(null); setHideReason(""); setHideFor(m); } });
      if ((m.openReportCount ?? 0) > 0) {
        out.push({ key: "dismiss", title: t(`${NS}.dismiss`), onPress: () => { setMenuFor(null); runModeration(m, "dismiss"); } });
      }
      return out;
    }
    if (m.canReport) out.push({ key: "report", title: t(`${NS}.report`), danger: true, onPress: () => openReport(m) });
    if (!m.mine && thread.canBlock && thread.guestAccount) {
      out.push({ key: "block", title: thread.blockedByMe ? t(`${NS}.unblock`) : t(`${NS}.block`), danger: !thread.blockedByMe, onPress: confirmBlock });
    }
    return out;
  };

  const showThreadMenu = (thread.canBlock && thread.guestAccount) || !chat.pollable;

  return (
    <Frame
      title={thread.counterpartName ?? thread.shopName}
      subtitle={t(`${NS}.title`)}
      right={
        showThreadMenu ? (
          <IconButton label={t(`${NS}.threadActions`)} onPress={() => setThreadMenu(true)}>
            <EllipsisVertical size={20} color={colors.ink} />
          </IconButton>
        ) : undefined
      }
    >
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <FlatList
          ref={listRef}
          data={rows}
          keyExtractor={(r) => (r.kind === "message" ? r.m.id : r.p.localId)}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          onScroll={onScroll}
          scrollEventThrottle={100}
          onContentSizeChange={() => {
            if (atBottom.current) listRef.current?.scrollToEnd({ animated: false });
          }}
          ListHeaderComponent={
            <View style={{ gap: space.md }}>
              {notice ? (
                <Banner tone={thread.readOnlyReason === "blocked" ? "warning" : "brand"} body={t(`${NS}.${notice}`)} />
              ) : thread.closesAt ? (
                <AppText variant="caption">{t(`${NS}.windowClosesAt`, { date: formatDay(thread.closesAt) })}</AppText>
              ) : null}
              {thread.guestAccount && !isAdmin ? (
                <AppText variant="caption">{relation === "guest" ? t(`${NS}.subtitleGuest`) : t(`${NS}.subtitlePartner`)}</AppText>
              ) : null}
              {actionError ? <Banner tone="danger" body={actionError} /> : null}
              {chat.chat.hasOlder ? (
                <Button
                  variant="ghost"
                  title={t(`${NS}.loadOlder`)}
                  loading={chat.loadingOlder}
                  onPress={() => {
                    atBottom.current = false;
                    void chat.loadOlder();
                  }}
                />
              ) : null}
              {chat.olderError ? <Banner tone="danger" body={chat.olderError} /> : null}
              {rows.length === 0 && thread.guestAccount ? (
                <AppText variant="caption" style={{ textAlign: "center" }}>
                  {t(`${NS}.empty`)}
                </AppText>
              ) : null}
            </View>
          }
          renderItem={({ item }) =>
            item.kind === "message" ? (
              <MessageBubble
                m={item.m}
                sender={senderLabel(item.m, thread)}
                original={showOriginal.has(item.m.id)}
                onToggleOriginal={() =>
                  setShowOriginal((cur) => {
                    const next = new Set(cur);
                    if (next.has(item.m.id)) next.delete(item.m.id);
                    else next.add(item.m.id);
                    return next;
                  })
                }
                onActions={messageActions(item.m).length > 0 ? () => setMenuFor(item.m) : undefined}
              />
            ) : (
              <PendingBubble p={item.p} onRetry={() => chat.retry(item.p.localId)} onDiscard={() => chat.discard(item.p.localId)} />
            )
          }
        />

        {thread.canSend ? (
          <View style={styles.composer}>
            <View style={{ flex: 1, gap: 2 }}>
              <Input
                accessibilityLabel={t(`${NS}.inputLabel`)}
                placeholder={t(`${NS}.placeholder`)}
                value={text}
                onChangeText={setText}
                multiline
                maxLength={maxLength}
                style={styles.input}
              />
              {text.length > maxLength * 0.8 ? (
                <AppText variant="caption" style={styles.counter} accessibilityLiveRegion="polite">
                  {t(`${NS}.charCount`, { count: text.length, max: maxLength })}
                </AppText>
              ) : null}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(`${NS}.sendLabel`)}
              accessibilityState={{ disabled: !canSubmit, busy: chat.sending }}
              disabled={!canSubmit}
              onPress={submit}
              hitSlop={6}
              style={[styles.send, !canSubmit && { backgroundColor: colors.borderStrong }]}
            >
              <SendHorizontal size={20} color={colors.white} style={flipInRtl} />
            </Pressable>
          </View>
        ) : null}
      </KeyboardAvoidingView>

      <Sheet visible={menuFor !== null} onClose={() => setMenuFor(null)}>
        <AppText variant="heading" accessibilityRole="header">
          {t(`${NS}.messageActions`)}
        </AppText>
        {menuFor
          ? messageActions(menuFor).map((a) => (
              <Button key={a.key} variant={a.danger ? "danger" : "secondary"} title={a.title} onPress={a.onPress} />
            ))
          : null}
        <Button variant="ghost" title={t(`${NS}.cancel`)} onPress={() => setMenuFor(null)} />
      </Sheet>

      <Sheet visible={threadMenu} onClose={() => setThreadMenu(false)}>
        <AppText variant="heading" accessibilityRole="header">
          {t(`${NS}.threadActions`)}
        </AppText>
        {!chat.pollable ? (
          <Button
            variant="secondary"
            title={t(`${NS}.refresh`)}
            icon={<RefreshCw size={18} color={colors.ink} />}
            onPress={() => {
              setThreadMenu(false);
              void chat.refresh();
            }}
          />
        ) : null}
        {thread.canBlock && thread.guestAccount ? (
          <Button
            variant={thread.blockedByMe ? "secondary" : "danger"}
            title={thread.blockedByMe ? t(`${NS}.unblock`) : t(`${NS}.block`)}
            loading={block.isPending}
            onPress={confirmBlock}
          />
        ) : null}
        <Button variant="ghost" title={t(`${NS}.cancel`)} onPress={() => setThreadMenu(false)} />
      </Sheet>

      <ReasonSheet
        visible={reportFor !== null}
        onClose={() => setReportFor(null)}
        title={t(`${NS}.reportTitle`)}
        body={t(`${NS}.reportBody`)}
        choices={BOOKING_MESSAGE_REPORT_REASONS.map((r) => ({ value: r, label: t(`${NS}.reasons.${r}`) }))}
        selected={reportReason}
        onSelect={(v) => setReportReason(v as BookingMessageReportReason)}
        note={reportNote}
        onNoteChange={setReportNote}
        noteLabel={t(`${NS}.reportNoteLabel`)}
        notePlaceholder={t(`${NS}.reportNotePlaceholder`)}
        confirmLabel={t(`${NS}.reportSubmit`)}
        canSubmit={reportReason !== null}
        loading={report.isPending}
        error={reportError}
        onConfirm={submitReport}
      />

      <ReasonSheet
        visible={hideFor !== null}
        onClose={() => setHideFor(null)}
        title={t(`${NS}.hideTitle`)}
        body={t(`${NS}.hideBody`)}
        note={hideReason}
        onNoteChange={(v) => setHideReason(v.slice(0, HIDE_REASON_MAX))}
        noteLabel={t(`${NS}.hideReasonLabel`)}
        notePlaceholder={t(`${NS}.hideReasonPlaceholder`)}
        confirmLabel={t(`${NS}.hide`)}
        canSubmit
        loading={moderate.isPending}
        error={null}
        onConfirm={() => hideFor && runModeration(hideFor, "hide", hideReason.trim() || null)}
      />
    </Frame>
  );
}

function Frame({ title, subtitle, right, children }: { title: string; subtitle?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <StackHeader title={title} subtitle={subtitle} right={right} />
      {children}
    </SafeAreaView>
  );
}

function MessageBubble({
  m,
  sender,
  original,
  onToggleOriginal,
  onActions,
}: {
  m: BookingMessage;
  sender: string;
  original: boolean;
  onToggleOriginal: () => void;
  onActions?: () => void;
}) {
  const { t } = useTranslation();
  const time = formatDayTime(m.createdAt);
  const concealed = m.text === null;
  const body = concealed ? t(`${NS}.hiddenMessage`) : original && m.original ? m.original : m.text!;
  return (
    <View style={[styles.bubbleRow, m.mine ? styles.rowMine : styles.rowOther]}>
      <Pressable
        accessible
        accessibilityLabel={t(`${NS}.messageA11y`, { sender, time, text: body })}
        accessibilityActions={onActions ? [{ name: "activate", label: t(`${NS}.messageActions`) }] : undefined}
        onAccessibilityAction={onActions}
        onLongPress={onActions}
        delayLongPress={350}
        style={[styles.bubble, m.mine ? styles.bubbleMine : styles.bubbleOther, m.hidden && styles.bubbleHidden]}
      >
        <AppText variant="label" style={m.mine ? styles.senderMine : undefined} numberOfLines={1}>
          {sender}
        </AppText>
        <AppText
          variant="body"
          selectable={!concealed}
          style={[m.mine && { color: colors.white }, concealed && styles.hiddenText]}
        >
          {body}
        </AppText>
        {/* Gizli mesaj yonetici gorunumunde metniyle gelir; isaret yine dursun. */}
        {m.hidden && !concealed ? <AppText variant="caption">{t(`${NS}.hiddenMessage`)}</AppText> : null}
        <View style={styles.metaRow}>
          <AppText variant="caption" style={[styles.time, m.mine && styles.metaMine]}>
            {time}
          </AppText>
          {m.translated && m.original ? (
            <AppText
              variant="caption"
              accessibilityRole="button"
              onPress={onToggleOriginal}
              style={[styles.toggle, m.mine && styles.metaMine]}
              suppressHighlighting
            >
              {`${t(`${NS}.translated`)} · ${original ? t(`${NS}.showTranslation`) : t(`${NS}.showOriginal`)}`}
            </AppText>
          ) : null}
          {(m.openReportCount ?? 0) > 0 ? (
            <AppText variant="caption" style={{ color: colors.danger }}>
              {t(`${NS}.reportsCount`, { count: m.openReportCount })}
            </AppText>
          ) : null}
        </View>
      </Pressable>
      {onActions ? (
        <IconButton label={t(`${NS}.messageActions`)} onPress={onActions} style={styles.more}>
          <EllipsisVertical size={16} color={colors.inkSecondary} />
        </IconButton>
      ) : null}
    </View>
  );
}

function PendingBubble({ p, onRetry, onDiscard }: { p: PendingMessage; onRetry: () => void; onDiscard: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={[styles.bubbleRow, styles.rowMine]}>
      <View style={[styles.bubble, styles.bubbleMine, { opacity: p.status === "sending" ? 0.6 : 1 }]}>
        <AppText variant="body" style={{ color: colors.white }}>
          {p.body}
        </AppText>
        {p.status === "sending" ? (
          <AppText variant="caption" style={styles.metaMine}>
            {t(`${NS}.sending`)}
          </AppText>
        ) : (
          <View style={{ gap: space.xs }} accessibilityLiveRegion="polite">
            <AppText variant="caption" style={styles.metaMine}>
              {`${t(`${NS}.sendFailed`)}${p.error ? ` · ${p.error}` : ""}`}
            </AppText>
            <View style={styles.pendingActions}>
              {!p.final ? (
                <AppText variant="label" accessibilityRole="button" onPress={onRetry} style={styles.pendingAction}>
                  {t(`${NS}.retry`)}
                </AppText>
              ) : null}
              <AppText variant="label" accessibilityRole="button" onPress={onDiscard} style={styles.pendingAction}>
                {t(`${NS}.discard`)}
              </AppText>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  list: { paddingHorizontal: space.xl, paddingBottom: space.lg, gap: space.md },
  bubbleRow: { flexDirection: "row", alignItems: "center", gap: space.xs, maxWidth: "88%" },
  rowMine: { alignSelf: "flex-end" },
  rowOther: { alignSelf: "flex-start" },
  bubble: { flexShrink: 1, gap: 2, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.card },
  bubbleMine: { backgroundColor: colors.accent },
  bubbleOther: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  bubbleHidden: { borderStyle: "dashed", borderWidth: 1, borderColor: colors.borderStrong },
  hiddenText: { fontStyle: "italic", color: colors.inkMuted },
  senderMine: { color: colors.white },
  metaRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm },
  time: { fontSize: 12 },
  metaMine: { color: colors.white },
  toggle: { fontSize: 12, fontFamily: fonts.bodyMedium, textDecorationLine: "underline", paddingVertical: 4 },
  more: { width: 32, height: 32, borderWidth: 0, backgroundColor: "transparent" },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: space.sm,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.bg,
  },
  input: { minHeight: 48, maxHeight: 140, paddingTop: space.md },
  counter: { fontSize: 12, textAlign: "right" },
  send: {
    width: 48,
    height: 48,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  pendingActions: { flexDirection: "row", gap: space.lg },
  pendingAction: { color: colors.white, textDecorationLine: "underline", paddingVertical: 6 },
});
