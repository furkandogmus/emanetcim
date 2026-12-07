import { describe, it, expect } from "vitest";
import { reentryWindow } from "@/services/booking/capacity-reentry";
import { isOutsideCapacityCount } from "@/services/booking/create";

const NOW = new Date("2026-12-08T12:00:00Z");
const h = (n: number) => new Date(NOW.getTime() + n * 3600_000);

describe("isOutsideCapacityCount (assertCapacityTx ile ayni 24 saat kurali)", () => {
  it("bekleyen durum ve 24 saatten eski giris: sayim disi", () => {
    for (const status of ["APPROVED", "PENDING", "WAITING_APPROVAL"]) {
      expect(isOutsideCapacityCount({ status, checkInTime: h(-24) }, NOW)).toBe(true);
      expect(isOutsideCapacityCount({ status, checkInTime: h(-23) }, NOW)).toBe(false);
    }
  });

  it("PAID ve CHECKED_IN her zaman sayilir", () => {
    expect(isOutsideCapacityCount({ status: "PAID", checkInTime: h(-100) }, NOW)).toBe(false);
    expect(isOutsideCapacityCount({ status: "CHECKED_IN", checkInTime: h(-100) }, NOW)).toBe(false);
  });
});

describe("reentryWindow", () => {
  it("baslangic simdiye cekilir: gecmis kisim kimseyle yarismaz", () => {
    expect(reentryWindow({ checkInTime: h(-48), checkOutTime: h(5) }, "PAID", NOW)).toEqual({ checkIn: NOW, checkOut: h(5) });
  });

  it("cikisi gecmis PAID hicbir pencereyle ortusmez: kontrol yok", () => {
    expect(reentryWindow({ checkInTime: h(-48), checkOutTime: h(-1) }, "PAID", NOW)).toBeNull();
  });

  it("cikisi gecmis CHECKED_IN yine yer kaplar (rafta duran valiz)", () => {
    const w = reentryWindow({ checkInTime: h(-48), checkOutTime: h(-1) }, "CHECKED_IN", NOW);
    expect(w?.checkIn).toEqual(NOW);
    expect(w!.checkOut.getTime()).toBeGreaterThan(NOW.getTime());
  });
});
