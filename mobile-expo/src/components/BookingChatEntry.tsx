import { router, useIsFocused } from "expo-router";
import { MessageCircle } from "lucide-react-native";
import { useTranslation } from "react-i18next";

import { UnreadBadge } from "@/components/UnreadBadge";
import { Button } from "@/components/ui";
import { useGuestMessaging, usePartnerMessaging } from "@/lib/queries";
import { colors } from "@/theme/tokens";

/**
 * Rezervasyon detayindan sohbete giris. Gorunurluk sunucunun rezervasyon basina karari
 * (`messagingEnabled`): kademeli acilista esnaf yalniz acik rezervasyonlarda dugme gorur.
 */
export function BookingChatEntry({
  bookingId,
  mode,
  enabled,
}: {
  bookingId: string;
  mode: "guest" | "partner";
  enabled: boolean;
}) {
  if (!enabled) return null;
  return mode === "guest" ? <GuestEntry bookingId={bookingId} /> : <PartnerEntry bookingId={bookingId} />;
}

function GuestEntry({ bookingId }: { bookingId: string }) {
  const { unread } = useGuestMessaging(useIsFocused());
  return <Entry count={unread.get(bookingId) ?? 0} onPress={() => router.push({ pathname: "/bookings/chat", params: { id: bookingId } })} />;
}

function PartnerEntry({ bookingId }: { bookingId: string }) {
  const { unread } = usePartnerMessaging(useIsFocused());
  return <Entry count={unread.get(bookingId) ?? 0} onPress={() => router.push({ pathname: "/partner/chat", params: { id: bookingId } })} />;
}

function Entry({ count, onPress }: { count: number; onPress: () => void }) {
  const { t } = useTranslation();
  const title = t("bookingMessages.title");
  return (
    <Button
      variant="secondary"
      title={title}
      accessibilityLabel={count > 0 ? `${title}, ${t("bookingMessages.unreadBadge", { count })}` : title}
      icon={
        <>
          <MessageCircle size={18} color={colors.ink} />
          <UnreadBadge count={count} />
        </>
      }
      onPress={onPress}
    />
  );
}
