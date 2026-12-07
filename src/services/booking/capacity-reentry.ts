/**
 * Bayat rezervasyonun kapasite sayimina GERI DONUSU (2026-12-08).
 *
 * `assertCapacityTx` bekleyen durumlari (`APPROVED`, `PENDING`,
 * `WAITING_APPROVAL`) yalnizca giris saati son 24 saat icindeyse sayar. Bayat bir
 * rezervasyon `CHECKED_IN`e (esnaf check-in'i) ya da `PAID`e (PSP geri cagrisi,
 * `PaymentService.markCaptured`) gecince sayima geri giriyordu ama kimse
 * kapasiteye bakmiyordu: kapasite 5 olan dukkana, bayat bir rezervasyonun 3
 * valizi dolu rafin ustune sessizce yaziliyordu.
 *
 * Kural: bu gecisler `withShopCapacityLock` altinda yapilir (READ COMMITTED,
 * once dukkan satiri `FOR UPDATE`) ve rezervasyon sayimin DISINDAYSA
 * `assertCapacityTx` sorulur. Asimda ne olacagina CAGIRAN karar verir:
 * check-in esnafin acik onayini ister, odeme asla dusurulmez (yonetici bayragi).
 */
import type { TxClient } from '@/services/BookingService';
import { totalBagCount } from '@/lib/bag-pricing';
import { BookingCapacityExceededError } from '@/services/booking/errors';
import { assertCapacityTx, isOutsideCapacityCount } from '@/services/booking/create';

export type CapacityReentryTarget = 'PAID' | 'CHECKED_IN';

type ReentryBooking = {
  id: string;
  shopId: string;
  status: string;
  checkInTime: Date;
  checkOutTime: Date;
  bagCountS: number;
  bagCountM: number;
  bagCountXl: number;
};

/** En kisa pencere: cikis saati gecmis bir valiz teslim alinsa da "simdi" yer kaplar. */
const MIN_WINDOW_MS = 60_000;

/**
 * Sayima donen rezervasyonun yer kapladigi pencere; yer kaplamiyorsa `null`.
 *
 * Baslangic `max(giris, simdi)`: gecmiste kalan kisim baska rezervasyonu
 * etkilemez. `CHECKED_IN` cikis saati gecmis olsa da valiz teslim edilene kadar
 * sayilir (rafta duran valiz kurali), o yuzden en az simdi + 1 dk. `PAID`
 * cikis saati gecmisse hicbir pencereyle ortusmez: kontrol gereksiz.
 */
export function reentryWindow(
  b: Pick<ReentryBooking, 'checkInTime' | 'checkOutTime'>,
  target: CapacityReentryTarget,
  now: Date,
): { checkIn: Date; checkOut: Date } | null {
  const start = new Date(Math.max(b.checkInTime.getTime(), now.getTime()));
  if (target === 'CHECKED_IN') {
    return { checkIn: start, checkOut: new Date(Math.max(b.checkOutTime.getTime(), start.getTime() + MIN_WINDOW_MS)) };
  }
  if (b.checkOutTime.getTime() <= start.getTime()) return null;
  return { checkIn: start, checkOut: b.checkOutTime };
}

export type CapacityReentryResult =
  /** `checked`: rezervasyon sayim disindaydi ve kapasite soruldu. */
  | { ok: true; checked: boolean }
  | { ok: false; message: string };

/**
 * Gecisten ONCE, ayni transaction'da ve dukkan kilidi alinmisken cagrilir.
 * `status` gecisten onceki durumdur (cagiran rezervasyonu kilitten sonra okur).
 * Rezervasyon zaten sayiliyorsa hicbir sey sorulmaz: kendi payi coktan ici.
 */
export async function checkCapacityReentryTx(
  tx: TxClient,
  booking: ReentryBooking,
  target: CapacityReentryTarget,
  now: Date = new Date(),
): Promise<CapacityReentryResult> {
  if (!isOutsideCapacityCount(booking, now)) return { ok: true, checked: false };
  const window = reentryWindow(booking, target, now);
  if (!window) return { ok: true, checked: true };
  const shop = await tx.shop.findUnique({ where: { id: booking.shopId }, select: { capacity: true } });
  if (!shop) return { ok: true, checked: false };
  try {
    await assertCapacityTx(
      tx,
      shop,
      booking.shopId,
      window.checkIn,
      window.checkOut,
      totalBagCount(booking.bagCountS, booking.bagCountM, booking.bagCountXl),
      booking.id,
    );
    return { ok: true, checked: true };
  } catch (e) {
    if (e instanceof BookingCapacityExceededError) return { ok: false, message: e.message };
    throw e;
  }
}
