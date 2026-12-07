import { useLocalSearchParams } from "expo-router";

import { BookingChatView } from "@/components/BookingChatView";

/** Yonetici okumasi: yalniz dugmeyle acilir, yoklamaz (her okuma denetim kaydi). */
export default function AdminBookingChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <BookingChatView bookingId={id} side="admin" />;
}
