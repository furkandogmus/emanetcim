import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { retryOnWriteConflict } from '@/lib/tx-retry';

/**
 * Dukkan kapasitesine yer ekleyen HER yazimin tek kapisi (olusturma, degistirme,
 * valiz duzeltmesi).
 *
 * DEGISMEZ: islem READ COMMITTED ve dukkan satirinin `FOR UPDATE` kilidi ILK
 * ifade. READ COMMITTED her ifadede yeni anlik goruntu alir, yani kilitten sonra
 * yapilan sayim kilidi birakan islemin kaydini gorur. `Serializable` ile ayni
 * kilit YETMEZ: anlik goruntu kilit beklenirken alinmis olur, bekleme sirasinda
 * commit eden READ COMMITTED olusturma sayimda gorunmez ve dukkan satiri
 * guncellenmedigi icin 40001 de gelmez (2026-12-06, Postgres 16'da kapasite 5'e
 * 6 valiz yazildi). Kilitlenme (40P01) yeniden denenir.
 */
export function withShopCapacityLock<T>(
  shopId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  label: string,
): Promise<T> {
  return retryOnWriteConflict(
    () =>
      prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM "Shop" WHERE id = ${shopId} FOR UPDATE`;
          return fn(tx);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      ),
    { label },
  );
}
