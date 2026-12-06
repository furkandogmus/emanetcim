import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./helpers/strip-comments";

/**
 * VALIZ DUZELTMESI KAPASITEYI KORUYOR.
 *
 * Kontrol 2026-09-02'de `updateReservedBags`e (slot defteri) yazilmisti, ama
 * prod'da `ReservationSlot` bostu: hicbir revizyon kapasiteye bakilmiyordu.
 * 2026-12-06'dan beri olusturma/degistirme ile ayni kapi (`assertCapacityTx`).
 * Davranis testi `BagRevision.test.ts` > "valiz artisi dukkan kapasitesine bakar".
 */

const oku = (rel: string) => stripComments(readFileSync(join(process.cwd(), rel), "utf-8"));

describe("valiz duzeltmesi kapasiteyi koruyor", () => {
  const revizyon = oku("src/services/booking/bag-revision.ts");

  it("olusturma ile AYNI kapasite kapisini kullaniyor, dukkan satiri kilitli", () => {
    expect(revizyon).toContain("assertCapacityTx(");
    // Kilit + READ COMMITTED tek yerde (capacity-lock.ts); Serializable'da kilit kapasiteyi korumaz.
    expect(revizyon).toContain("withShopCapacityLock(booking.shopId,");
    expect(revizyon).not.toContain("updateReservedBags");
  });

  it("kapasite kontrolu ve yazim AYNI islemde", () => {
    const govde = revizyon.slice(
      revizyon.indexOf("export async function applyBagRevision"),
    );
    const applyGovde = govde.slice(0, govde.indexOf("\nexport "));
    expect(applyGovde).toMatch(/withShopCapacityLock\(booking\.shopId, async \(tx\) => \{/);
    expect(applyGovde).toMatch(/tx\.booking\.update/);
    expect(applyGovde).not.toMatch(/await prisma\.booking\.update\(/);
  });

  it("kapasite asimi ayri bir kod donduruyor", () => {
    expect(revizyon).toContain("CAPACITY_EXCEEDED");
  });
});

describe("her iki tasiyici da yeni kodu isliyor", () => {
  it("mobil uc HTTP karsiligini tanimliyor", () => {
    const mobil = oku("src/app/api/mobile/partner/bookings/[id]/bag-revision/route.ts");
    expect(mobil).toContain("CAPACITY_EXCEEDED");
    // 409: istek gecerli, kaynagin su anki durumu kabul etmiyor.
    expect(mobil).toMatch(/CAPACITY_EXCEEDED:\s*\{\s*status:\s*409/);
  });

  it("web haritasi SIKI tiplenmis -- yeni kod sessizce dusemez", () => {
    /*
      Harita `Record<string, string>` idi ve servise yeni bir kod eklendiginde
      web sessizce genel hataya duserdi. Mobil karsiligi zaten sikiydi; ayni
      kural iki tasiyicida farkli sikilikta tutuluyordu.
    */
    const web = oku("src/actions/partner.ts");
    expect(web).toMatch(
      /BAG_REVISION_CODE_TO_KEY:\s*Record<BagRevisionErrorCode, string>/,
    );
    expect(web).toContain("Errors.insufficientCapacity");
  });
});
