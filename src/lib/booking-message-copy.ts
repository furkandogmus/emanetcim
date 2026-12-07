import type { AppLocale } from "@/i18n/locales";

/**
 * Yeni mesaj push'u (mobil ve web ayni metin). `Record<AppLocale>`: yeni dil eklenince derlenmez.
 * Govde mesajin kendisi (alicinin dilinde onizleme), baslik kimden geldigi.
 */
export type BookingMessagePushVars = { shop: string; guest: string | null };

export const BOOKING_MESSAGE_PUSH_TITLE: Record<AppLocale, { guest: (v: BookingMessagePushVars) => string; partner: (v: BookingMessagePushVars) => string }> = {
  tr: { guest: (v) => `${v.shop} mesaj gönderdi`, partner: (v) => (v.guest ? `${v.guest} mesaj gönderdi` : "Misafirden yeni mesaj") },
  en: { guest: (v) => `New message from ${v.shop}`, partner: (v) => (v.guest ? `New message from ${v.guest}` : "New message from a guest") },
  de: { guest: (v) => `Neue Nachricht von ${v.shop}`, partner: (v) => (v.guest ? `Neue Nachricht von ${v.guest}` : "Neue Nachricht von einem Gast") },
  fr: { guest: (v) => `Nouveau message de ${v.shop}`, partner: (v) => (v.guest ? `Nouveau message de ${v.guest}` : "Nouveau message d'un client") },
  ja: { guest: (v) => `${v.shop} からの新しいメッセージ`, partner: (v) => (v.guest ? `${v.guest} からの新しいメッセージ` : "ゲストからの新しいメッセージ") },
  fa: { guest: (v) => `پیام جدید از ${v.shop}`, partner: (v) => (v.guest ? `پیام جدید از ${v.guest}` : "پیام جدید از مهمان") },
  ru: { guest: (v) => `Новое сообщение от ${v.shop}`, partner: (v) => (v.guest ? `Новое сообщение от ${v.guest}` : "Новое сообщение от гостя") },
  ar: { guest: (v) => `رسالة جديدة من ${v.shop}`, partner: (v) => (v.guest ? `رسالة جديدة من ${v.guest}` : "رسالة جديدة من الضيف") },
};

/** Push'a dokununca acilan web sayfasi (dil oneksiz; `src/proxy.ts` dile yonlendirir). */
export function bookingMessageWebPath(audience: "guest" | "partner", bookingId: string): string {
  return audience === "guest" ? `/bookings/${bookingId}#messages` : `/partner/bookings/${bookingId}#messages`;
}
