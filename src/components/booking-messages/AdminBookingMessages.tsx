"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { MessageCircle } from "lucide-react";
import BookingChat from "@/components/booking-messages/BookingChat";
import { PLATFORM_TIMEZONE } from "@/lib/datetime-local";

/**
 * Yonetici rezervasyon sayfasindaki konusma. Kendiliginden ACILMAZ: her okuma denetim
 * kaydidir ve rezervasyona bakmak konusmayi okumak demek olmamali.
 */
export default function AdminBookingMessages({ bookingId }: { bookingId: string }) {
  const t = useTranslations("BookingMessages");
  const [open, setOpen] = useState(false);
  if (open) return <BookingChat bookingId={bookingId} audience="admin" timeZone={PLATFORM_TIMEZONE} />;
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="inline-flex min-h-[2.75rem] items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 text-sm font-bold"
    >
      <MessageCircle size={16} aria-hidden="true" />
      {t("adminShow")}
    </button>
  );
}
