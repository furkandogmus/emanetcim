import { setRequestLocale } from "next-intl/server";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import AdminBookingMessagesClient from "@/components/admin/AdminBookingMessagesClient";
import { bookingMessageService } from "@/services/BookingMessageService";
import { bookingMessageTranslationService } from "@/services/BookingMessageTranslationService";

/** Rezervasyon mesaji moderasyonu (App Review 1.2) + aylik ceviri karakteri. Mobil `/admin/booking-messages` ile ayni sorgu. */
export default async function AdminBookingMessagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ filter?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await auth();
  if (session?.user?.role !== "ADMIN") redirect(`/${locale}/login`);

  const filter = (await searchParams).filter === "hidden" ? "hidden" : "reported";
  const [rows, usage, flagOn] = await Promise.all([
    bookingMessageService.listForAdmin({ id: session.user.id }, filter),
    bookingMessageTranslationService.monthlyUsage(),
    bookingMessageService.isEnabledAnywhere().catch(() => false),
  ]);
  return <AdminBookingMessagesClient filter={filter} rows={rows} usage={usage} flagOn={flagOn} />;
}
