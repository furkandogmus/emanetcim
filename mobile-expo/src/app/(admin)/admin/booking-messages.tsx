import { useState } from "react";
import { FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";

import { ReasonSheet } from "@/components/ReasonSheet";
import { Segmented } from "@/components/Segmented";
import { StackHeader } from "@/components/StackHeader";
import { AppText, Banner, Button, Card, CenterMessage, Loading } from "@/components/ui";
import { errorMessage } from "@/lib/errors";
import { formatCount, formatDayTime } from "@/lib/format";
import { useAdminBookingMessages, useModerateBookingMessage } from "@/lib/queries";
import type { AdminBookingMessageRow, BookingMessageSenderRole } from "@/lib/types";
import { colors, space } from "@/theme/tokens";

const NS = "bookingMessages";
const HIDE_REASON_MAX = 200;
type Filter = "reported" | "hidden";

const SENDER_KEY: Record<BookingMessageSenderRole, string> = {
  GUEST: `${NS}.senderGuest`,
  PARTNER: `${NS}.senderPartner`,
  ADMIN: `${NS}.senderAdmin`,
};

/**
 * Rezervasyon mesaji moderasyonu (web `/admin/booking-messages`): bildirilen ve gizlenen
 * mesajlar, aylik ceviri karakteri. Her okuma denetim kaydi yazar; otomatik yenilenmez.
 */
export default function AdminBookingMessagesScreen() {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>("reported");
  const query = useAdminBookingMessages(filter);
  const moderate = useModerateBookingMessage();
  const [hideFor, setHideFor] = useState<AdminBookingMessageRow | null>(null);
  const [hideReason, setHideReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  function act(m: AdminBookingMessageRow, action: "hide" | "unhide" | "dismiss", reason: string | null = null) {
    setError(null);
    moderate.mutate(
      { messageId: m.id, action, reason },
      {
        onSuccess: () => setHideFor(null),
        onError: (e) => setError(errorMessage(e, NS)),
      },
    );
  }

  const usage = query.data?.translationChars;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <StackHeader title={t(`${NS}.adminTitle`)} />
      <FlatList
        data={query.data?.messages ?? []}
        keyExtractor={(m) => m.id}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.accent} />
        }
        ListHeaderComponent={
          <View style={{ gap: space.md }}>
            <AppText variant="caption">{t(`${NS}.adminDesc`)}</AppText>
            {usage ? (
              <Card style={{ gap: space.xs }}>
                <AppText variant="heading">{t(`${NS}.usageTitle`)}</AppText>
                <AppText variant="body">{t(`${NS}.usageThisMonth`, { chars: formatCount(usage.thisMonth) })}</AppText>
                <AppText variant="caption">{t(`${NS}.usageLastMonth`, { chars: formatCount(usage.lastMonth) })}</AppText>
                {usage.budget ? (
                  <AppText variant="caption">{t(`${NS}.usageBudget`, { chars: formatCount(usage.budget) })}</AppText>
                ) : null}
              </Card>
            ) : null}
            <Segmented
              value={filter}
              onChange={setFilter}
              options={[
                {
                  value: "reported",
                  label: query.data
                    ? `${t(`${NS}.filterReported`)} (${query.data.openReports})`
                    : t(`${NS}.filterReported`),
                },
                { value: "hidden", label: t(`${NS}.filterHidden`) },
              ]}
            />
            {error ? <Banner tone="danger" body={error} /> : null}
          </View>
        }
        ListEmptyComponent={
          query.isLoading ? (
            <Loading />
          ) : query.isError ? (
            <CenterMessage
              title={errorMessage(query.error, NS)}
              action={<Button variant="secondary" title={t("common.retry")} onPress={() => query.refetch()} />}
            />
          ) : (
            <CenterMessage title={t(`${NS}.adminEmpty`)} />
          )
        }
        renderItem={({ item: m }) => (
          <Card style={{ gap: space.sm }}>
            <AppText variant="label">
              {`${m.shopName} · ${m.senderName || t(SENDER_KEY[m.senderRole])} · ${formatDayTime(m.createdAt)}`}
            </AppText>
            <AppText variant="body" selectable>
              {m.body}
            </AppText>
            {m.hidden ? (
              <AppText variant="caption" style={{ color: colors.warning }}>
                {m.hiddenReason ? t(`${NS}.hiddenReason`, { reason: m.hiddenReason }) : t(`${NS}.hiddenMessage`)}
              </AppText>
            ) : null}
            {m.openReportCount > 0 ? (
              <View style={{ gap: 2 }}>
                <AppText variant="label" style={{ color: colors.danger }}>
                  {t(`${NS}.reportsCount`, { count: m.openReportCount })}
                </AppText>
                {m.reports.map((r, i) => (
                  <AppText key={i} variant="caption">
                    {`${t(`${NS}.reasons.${r.reason}`, { defaultValue: r.reason })}${r.note ? `: ${r.note}` : ""}`}
                  </AppText>
                ))}
              </View>
            ) : null}
            <View style={styles.actions}>
              {m.hidden ? (
                <Button variant="secondary" style={styles.action} title={t(`${NS}.unhide`)} disabled={moderate.isPending} onPress={() => act(m, "unhide")} />
              ) : (
                <Button
                  variant="danger"
                  style={styles.action}
                  title={t(`${NS}.hide`)}
                  disabled={moderate.isPending}
                  onPress={() => {
                    setHideReason("");
                    setHideFor(m);
                  }}
                />
              )}
              {m.openReportCount > 0 ? (
                <Button variant="secondary" style={styles.action} title={t(`${NS}.dismiss`)} disabled={moderate.isPending} onPress={() => act(m, "dismiss")} />
              ) : null}
            </View>
            <Button
              variant="ghost"
              title={t(`${NS}.adminShow`)}
              onPress={() => router.push({ pathname: "/admin/booking-chat", params: { id: m.bookingId } })}
            />
          </Card>
        )}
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
        error={error}
        onConfirm={() => hideFor && act(hideFor, "hide", hideReason.trim() || null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  list: { padding: space.xl, paddingTop: space.sm, gap: space.md, flexGrow: 1 },
  actions: { flexDirection: "row", gap: space.sm },
  action: { flex: 1 },
});
