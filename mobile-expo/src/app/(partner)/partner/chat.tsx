import { useLocalSearchParams } from "expo-router";

import { BookingChatView } from "@/components/BookingChatView";

export default function PartnerBookingChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <BookingChatView bookingId={id} side="partner" />;
}
