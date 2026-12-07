"use client";

import { useTranslations } from "next-intl";
import { MessageCircle } from "lucide-react";
import { Link } from "@/i18n/routing";
import { bookingShortCode } from "@/lib/booking-code";
import UnreadBadge from "@/components/booking-messages/UnreadBadge";

type Row = { id: string; guestName: string | null; guest: { name: string | null } | null };

/** Esnaf paneli: okunmamis mesaji olan rezervasyonlar, dogrudan sohbete. Yoksa cizilmez. */
export default function PartnerUnreadMessages({ bookings, counts }: { bookings: Row[]; counts: Record<string, number> }) {
  const t = useTranslations("BookingMessages");
  const ids = Object.keys(counts);
  if (ids.length === 0) return null;
  const byId = new Map(bookings.map((b) => [b.id, b]));
  return (
    <section aria-labelledby="partner-unread-heading" className="mx-4 my-4 rounded-2xl id-accent-soft p-4">
      <h2 id="partner-unread-heading" className="mb-2 flex items-center gap-2 text-sm id-display id-accent">
        <MessageCircle size={16} aria-hidden="true" />
        {t("title")}
      </h2>
      <ul className="space-y-2">
        {ids.map((id) => {
          const b = byId.get(id);
          const name = b?.guest?.name?.trim() || b?.guestName?.trim() || bookingShortCode(id);
          return (
            <li key={id}>
              <Link
                href={`/partner/bookings/${id}#messages`}
                className="flex min-h-[2.75rem] items-center justify-between rounded-2xl bg-white px-4 text-sm font-bold text-gray-900"
              >
                <span className="truncate">{name}</span>
                <UnreadBadge count={counts[id]} />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
