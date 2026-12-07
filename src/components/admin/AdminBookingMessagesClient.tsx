"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Link } from "@/i18n/routing";
import { moderateBookingMessageAction } from "@/actions/booking-messages";
import { formatInstant } from "@/lib/format-datetime";
import type { AdminMessageRow } from "@/services/BookingMessageService";

type Usage = { thisMonth: number; lastMonth: number; monthStart: string; budget: number };

export default function AdminBookingMessagesClient({
  filter,
  rows,
  usage,
  flagOn,
}: {
  filter: "reported" | "hidden";
  rows: AdminMessageRow[];
  usage: Usage;
  flagOn: boolean;
}) {
  const t = useTranslations("BookingMessages");
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const num = new Intl.NumberFormat(locale);

  async function act(id: string, action: "hide" | "unhide" | "dismiss") {
    setBusy(id);
    setError(null);
    const r = await moderateBookingMessageAction(id, action, null).catch(() => null);
    setBusy(null);
    if (!r?.success) setError(t("errors.generic"));
    router.refresh();
  }

  const senderLabel = (role: string) =>
    role === "GUEST" ? t("senderGuest") : role === "PARTNER" ? t("senderPartner") : t("senderAdmin");

  return (
    <div className="min-h-screen bg-gray-50 p-6 md:p-10">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="text-3xl id-display text-gray-900">{t("adminTitle")}</h1>
          <p className="mt-2 text-sm text-gray-500">{t("adminDesc")}</p>
          {!flagOn && <p className="mt-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">{t("flagOff")}</p>}
        </div>

        <section aria-labelledby="usage-heading" className="id-surface p-6">
          <h2 id="usage-heading" className="text-lg id-display">
            {t("usageTitle")}
          </h2>
          <p className="mt-2 text-sm">{t("usageThisMonth", { chars: num.format(usage.thisMonth) })}</p>
          <p className="text-sm text-gray-500">{t("usageLastMonth", { chars: num.format(usage.lastMonth) })}</p>
          <p className={`text-sm ${usage.thisMonth >= usage.budget ? "font-bold text-red-700" : "text-gray-500"}`}>
            {t("usageBudget", { chars: num.format(usage.budget) })}
          </p>
        </section>

        <nav className="flex gap-2">
          {(["reported", "hidden"] as const).map((f) => (
            <Link
              key={f}
              href={`/admin/booking-messages?filter=${f}`}
              aria-current={filter === f ? "page" : undefined}
              className={`rounded-xl px-4 py-2 text-sm font-bold ${filter === f ? "bg-gray-900 text-white" : "bg-white text-gray-700"}`}
            >
              {f === "reported" ? t("filterReported") : t("filterHidden")}
            </Link>
          ))}
        </nav>

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}

        {rows.length === 0 ? (
          <p className="text-sm text-gray-500">{t("adminEmpty")}</p>
        ) : (
          <ul className="space-y-4">
            {rows.map((r) => (
              <li key={r.id} className="id-surface p-5">
                <p className="text-xs font-bold text-gray-500">
                  {senderLabel(r.senderRole)}
                  {r.senderName ? ` · ${r.senderName}` : ""} · {r.shopName} · {formatInstant(r.createdAt, locale)}
                </p>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm text-gray-900">{r.body}</p>
                {r.openReportCount > 0 && (
                  <ul className="mt-2 space-y-1 text-xs text-gray-600">
                    <li className="font-bold">{t("reportsCount", { count: r.openReportCount })}</li>
                    {r.reports.map((x, i) => (
                      <li key={i}>
                        {t(`reasons.${x.reason}`)}
                        {x.note ? `: ${x.note}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                {r.hidden && <p className="mt-2 text-xs text-gray-500">{t("hiddenMessage")}</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy === r.id}
                    onClick={() => void act(r.id, r.hidden ? "unhide" : "hide")}
                    className="min-h-[2.75rem] rounded-xl bg-gray-900 px-4 text-sm font-bold text-white disabled:opacity-50"
                  >
                    {r.hidden ? t("unhide") : t("hide")}
                  </button>
                  {r.openReportCount > 0 && !r.hidden && (
                    <button
                      type="button"
                      disabled={busy === r.id}
                      onClick={() => void act(r.id, "dismiss")}
                      className="min-h-[2.75rem] rounded-xl border border-gray-200 px-4 text-sm font-bold disabled:opacity-50"
                    >
                      {t("dismiss")}
                    </button>
                  )}
                  <Link
                    href={`/admin/bookings/${r.bookingId}`}
                    className="inline-flex min-h-[2.75rem] items-center rounded-xl border border-gray-200 px-4 text-sm font-bold"
                  >
                    {t("openBooking")}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
