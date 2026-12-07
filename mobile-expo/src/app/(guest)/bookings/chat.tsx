import { useLocalSearchParams } from "expo-router";

import { BookingChatView } from "@/components/BookingChatView";

export default function GuestBookingChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <BookingChatView bookingId={id} side="guest" />;
}
