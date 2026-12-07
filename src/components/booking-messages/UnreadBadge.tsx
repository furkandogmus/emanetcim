"use client";

import { useTranslations } from "next-intl";
import { MessageCircle } from "lucide-react";

/** Okunmamis mesaj rozeti; sifirsa hicbir sey cizmez. Sayi gorunur, tam metin ekran okuyucuya. */
export default function UnreadBadge({ count }: { count: number | undefined }) {
  const t = useTranslations("BookingMessages");
  if (!count) return null;
  const label = t("unreadBadge", { count });
  return (
    <span
      title={label}
      className="inline-flex items-center gap-1 id-pill id-accent-bg px-2 py-0.5 text-[11px] font-bold"
    >
      <MessageCircle size={12} aria-hidden="true" />
      <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
