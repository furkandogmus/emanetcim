import { StyleSheet, View } from "react-native";
import { useTranslation } from "react-i18next";

import { AppText } from "@/components/ui";
import { colors, fonts, radius } from "@/theme/tokens";

/** Okunmamis mesaj sayaci; sifirsa cizilmez. Ekran okuyucu tam cumleyi duyar. */
export function UnreadBadge({ count }: { count: number }) {
  const { t } = useTranslation();
  if (count <= 0) return null;
  return (
    <View
      style={styles.badge}
      accessible
      accessibilityLabel={t("bookingMessages.unreadBadge", { count })}
    >
      <AppText style={styles.text}>{count > 99 ? "99+" : String(count)}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { color: colors.white, fontSize: 12, lineHeight: 16, fontFamily: fonts.bodySemibold, fontVariant: ["tabular-nums"] },
});
