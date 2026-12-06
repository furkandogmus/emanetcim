/**
 * Teslim alma (check-in) ve teslim etme (check-out) icin ORTAK aktor tipi ve
 * misafir bildirimi. Yetki `canOperateBookingAtShop` (`access.ts`).
 *
 * NEDEN SERVISTE (2026-12-06'da olculdu): ikisi de tasiyicidaydi ve ayrismisti.
 *
 *   - Alici: mobil `check-in`/`check-out` uclari rezervasyonu `guest` iliskisi
 *     OLMADAN seciyordu. `bookingNotificationEmail` dogru kuraldi ama eline
 *     `guest` gelmedigi icin hesapli misafirde `null` donuyordu; `guestEmail`
 *     yalnizca walk-in rezervasyonda dolu oldugundan esnaf mobilden teslim
 *     aldiginda/ettiginde HESAPLI misafir e-posta ALMIYORDU. Web yolu iliskiyi
 *     yukluyordu. Kural tek yerdeydi, girdisi degildi.
 *   - Yetki: onay/ret/valiz revizyonu dukkan erisimini servis icinde soruyordu;
 *     check-in/check-out cagirana guveniyordu.
 *
 * Artik servis rezervasyonu kendisi okur, yetkiyi kendisi sorar ve bildirimi
 * kendisi gonderir; tasiyici yalnizca kimligi ve sonucu esler.
 */
import type { Role } from '@prisma/client';
import logger from '@/lib/logger';
import { DEFAULT_NOTIFICATION_LOCALE } from '@/lib/request-locale';
import { notificationService } from '@/services/NotificationService';
import { bookingNotificationEmail, type BookingContactFields } from '@/services/booking/guest-contact';

/**
 * Teslim islemini yapan. ZORUNLU: denetim izindeki `actorId` bundan gelir ve
 * yetki bundan sorulur. Web check-out eskiden aktor gecmiyordu; `CHECKED_OUT`
 * olayi `actorId: null` ile yaziliyordu.
 */
export type HandoverActor = { id: string; role: Role; impersonatedBy?: string | null };

export type HandoverNotifyKind = 'checkIn' | 'checkOut';

/**
 * Misafire teslim bildirimi: e-posta varsa e-posta, yoksa yalnizca push.
 * Atesle-unut ve ASLA firlatmaz: teslim zaten yazildi; bildirim hatasi islemi
 * "basarisiz" gosterip esnafi yeniden denemeye itmemeli.
 */
export function notifyGuestOfHandover(
  kind: HandoverNotifyKind,
  booking: BookingContactFields & { id: string; locale: string | null },
): void {
  const event = kind === 'checkIn' ? 'notify_checkin_failed' : 'notify_checkout_failed';
  try {
    const locale = booking.locale ?? DEFAULT_NOTIFICATION_LOCALE;
    const email = bookingNotificationEmail(booking);
    if (!email) {
      notificationService.pushGuestOnly(booking.id, kind, locale);
      return;
    }
    const send =
      kind === 'checkIn'
        ? notificationService.notifyCheckIn(email, booking.id, locale)
        : notificationService.notifyCheckOut(email, booking.id, locale);
    void send.catch((err) => logger.error({ err, bookingId: booking.id }, event));
  } catch (err) {
    logger.error({ err, bookingId: booking.id }, event);
  }
}
