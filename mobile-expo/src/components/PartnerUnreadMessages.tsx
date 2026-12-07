import { Pressable, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { MessageCircle } from "lucide-react-native";
import { useTranslation } from "react-i18next";

import { UnreadBadge } from "@/components/UnreadBadge";
import { AppText } from "@/components/ui";
import { bookingCode } from "@/lib/booking-search";
import type { PartnerBooking } from "@/lib/types";
import { colors, radius, space } from "@/theme/tokens";

/**
 * Esnaf panosu: okunmamis mesaji olan rezervasyonlar, dogrudan sohbete (web `PartnerUnreadMessages`).
 * Rezervasyon yuklu listede yoksa (eski kayit) kisa kodla yazilir.
 */
export function PartnerUnreadMessages({
  unread,
  bookings,
}: {
  unread: ReadonlyMap<string, number>;
  bookings: readonly PartnerBooking[];
}) {
  const { t } = useTranslation();
  if (unread.size === 0) return null;
  const byId = new Map(bookings.map((b) => [b.id, b]));
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <MessageCircle size={18} color={colors.accent} />
        <AppText variant="heading" accessibilityRole="header">
          {t("bookingMessages.unreadTitle")}
        </AppText>
      </View>
      {[...unread].map(([id, count]) => {
        const name = byId.get(id)?.guestName?.trim() || `#${bookingCode(id)}`;
        return (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={`${name}, ${t("bookingMessages.unreadBadge", { count })}`}
            onPress={() => router.push({ pathname: "/partner/chat", params: { id } })}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
          >
            <AppText variant="bodyMedium" numberOfLines={1} style={{ flex: 1 }}>
              {name}
            </AppText>
            <UnreadBadge count={count} />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: space.sm,
    padding: space.lg,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.brandSoftBorder,
    backgroundColor: colors.brandSoft,
  },
  head: { flexDirection: "row", alignItems: "center", gap: space.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 48,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    backgroundColor: colors.surface,
  },
});
