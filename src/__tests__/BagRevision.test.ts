import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Valiz revizyonu — web'in iki adimli ve mobilin tek adimli akisinin ORTAK govdesi.
 *
 * NEDEN BU DOSYA VAR (2026-08-25): ayni islem iki yerde yaziliydi ve ikisi de
 * PARA alanlarina (`totalPrice`, `insuranceFee`) yaziyordu. Uc noktada ayrisimisti:
 * durum kosulu birbirinin TERSIYDI, mobil `pendingBagRevision`'i temizlemiyordu
 * (eski oneri sonradan bir kez daha uygulanabiliyordu) ve `unitPrice` farkli
 * yaziliyordu.
 */

const { mockPrisma, mockEvents, mockGetPricingRules, RULES, mockSendBagRevisionApprovalRequest } = vi.hoisted(() => {
  const RULES = {
    maxStayDays: 30,
    maxBagsPerSlot: 50,
    insuranceFeeTry: 10,
    earlyRefundRatio: 1,
    cancelFixedFeeTry: 0,
    latePickupFeeTry: 0,
    latePickupGraceMin: 15,
    defaultShopCapacity: 10,
    defaultPricePerDay: 50,
    bagMultipliers: { S: 0.8, M: 1.0, XL: 1.5 },
    platformHolidayDates: [],
    requireSealsOnCheckIn: false,
  };
  return {
    RULES,
    mockGetPricingRules: vi.fn().mockResolvedValue(RULES),
    /*
      `$transaction`: `applyBagRevision` kapasite kontrolunu ve yazimi tek
      islemde yapiyor (dukkan kilidi + `assertCapacityTx`). Sahte istemci, geri cagriya kendisini
      veriyor -- boylece `tx.booking.update` ayni casusa dusuyor ve testler
      guncellemeyi eskisi gibi okuyabiliyor.
    */
    mockPrisma: {
      booking: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
      $executeRaw: vi.fn(),
      bookingSeal: { count: vi.fn() },
      shopMember: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(),
    },
    mockEvents: { record: vi.fn().mockResolvedValue(undefined) },
    mockSendBagRevisionApprovalRequest: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("@/lib/db", () => ({ default: mockPrisma }));
vi.mock("@/services/BookingEventService", () => ({ bookingEventService: mockEvents }));
vi.mock("@/lib/platform-settings", () => ({ getPricingRules: mockGetPricingRules }));
vi.mock("@/services/NotificationService", () => ({
  notificationService: { sendBagRevisionApprovalRequest: mockSendBagRevisionApprovalRequest },
}));

import { applyBagRevision, proposeBagRevision, clearBagRevision } from "@/services/booking/bag-revision";

const PARTNER = { id: "owner-1", role: "PARTNER" as const };
const GUEST = { id: "guest-1", role: "GUEST" as const };

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: "b1",
    status: "PAID",
    bagCountS: 1,
    bagCountM: 1,
    bagCountXl: 0,
    totalPrice: 100,
    pricingSnapshot: null,
    pendingBagRevision: null,
    checkInTime: new Date("2026-09-01T09:00:00Z"),
    checkOutTime: new Date("2026-09-01T18:00:00Z"),
    shopId: "shop-1",
    shop: { ownerId: "owner-1", pricePerDay: 50, capacity: 50 },
    ...overrides,
  };
}

beforeEach(() => {
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn(mockPrisma),
    );
    // Dukkan bos: kapasite kontrolu gecer. Kapasite davranisi ayri testte.
    mockPrisma.booking.findMany.mockResolvedValue([]);
    mockPrisma.$executeRaw.mockResolvedValue(1);
    // Muhur sayimi: varsayilan olarak muhursuz (check-in oncesi rezervasyon).
    mockPrisma.bookingSeal.count.mockResolvedValue(0);
  vi.clearAllMocks();
  mockGetPricingRules.mockResolvedValue(RULES);
});

/**
 * SINIR ASILDIGINDA KIRPMA DEGIL RET.
 *
 * Gercek veritabaninda olculdu (2026-09-02): `recompute` icindeki
 * `clampBagCount(n, rules.maxBagsPerSlot)` istenen sayiyi sessizce kirpiyor ve
 * sonuc yine `ok: true` donuyordu:
 *
 *     istenen=100 -> sonuc ok, kayitli bagCountS: 50
 *     istenen=999 -> sonuc ok, kayitli bagCountS: 50, delta: 0
 *
 * Esnaf "100 valiz aldim" der, sistem 50 kaydeder ve BASARILI der. Rafta 100
 * valiz, defterde 50 -- kapasite tasmasi, ustelik hicbir uyari birakmadan.
 * `delta: 0` donen ucuncu satir daha da yaniltici: esnaf hicbir sey
 * degismedigini sanir.
 *
 * Ayrica kapasite kontrolunu ETKISIZ birakiyordu: kirpma ondan once oldugu
 * icin `updateReservedBags`a her zaman sigan bir sayi gidiyordu.
 *
 * Mobil uc zaten reddediyor (`z.number().max(20)`); servis kirpiyordu -- ayni
 * girdi iki tasiyicida iki farkli sonuc veriyordu.
 */
/**
 * TESLIM ALINMIS VALIZ MUHURLUDUR -- SAYISI ARTIRILAMAZ.
 *
 * Gercek veritabaninda olculdu (2026-09-02): `REVISABLE_STATUSES`
 * `CHECKED_IN`i iceriyor, yani valizler teslim alinip MUHURLENDIKTEN sonra da
 * sayi degistirilebiliyordu.
 *
 *     check-in sonrasi : 2 valiz, 2 muhur
 *     valiz 2 -> 5     : ok: true, tutar 320 TL
 *     sonuc            : 5 valiz kayitli, 2 muhur bagli -> 3 valiz MUHURSUZ
 *
 * Muhur bu urunun temel guven mekanizmasi: teslimde esnaf muhru kontrol
 * ediyor. Muhursuz kaydedilen valiz o kontrolden gecemez, ustelik misafir
 * besinin parasini odemis olur. Muhur atama akisi YALNIZCA check-in'de var.
 */
describe("check-in sonrasi valiz artisi", () => {
  it("muhur sayisini asan istek REDDEDILIYOR", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking({ status: "CHECKED_IN" }));
    mockPrisma.bookingSeal.count.mockResolvedValue(2);

    const res = await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: 5, bagCountM: 0, bagCountXl: 0 },
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("SEAL_COUNT_MISMATCH");
    expect(mockPrisma.booking.update).not.toHaveBeenCalled();
  });

  it("AZALTMA serbest -- fazladan muhur kimseyi muhursuz birakmaz", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking({ status: "CHECKED_IN" }));
    mockPrisma.bookingSeal.count.mockResolvedValue(5);

    const res = await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: 2, bagCountM: 0, bagCountXl: 0 },
    });

    expect(res.ok, "valizin bir kismi erken alinmis olabilir").toBe(true);
  });

  it("check-in ONCESI rezervasyonda muhur kapisi calismiyor", async () => {
    // Muhur henuz yok; sinir yalnizca kapasite ve platform sinirlari.
    mockPrisma.booking.findUnique.mockResolvedValue(booking({ status: "PAID" }));
    mockPrisma.bookingSeal.count.mockResolvedValue(0);

    const res = await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: 5, bagCountM: 0, bagCountXl: 0 },
    });

    expect(res.ok).toBe(true);
  });
});

describe("valiz sayisi sinirini asan istek", () => {
  it("REDDEDILIYOR -- sessizce kirpilmiyor", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());
    const res = await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: RULES.maxBagsPerSlot + 50, bagCountM: 0, bagCountXl: 0 },
    });
    expect(res.ok, "sinir asan istek kabul edilmemeli").toBe(false);
    if (!res.ok) expect(res.code).toBe("INVALID_COUNTS");
    expect(
      mockPrisma.booking.update,
      "reddedilen istek kayda yazilmamali",
    ).not.toHaveBeenCalled();
  });

  it("sinira TAM esit istek kabul ediliyor", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());
    const res = await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: RULES.maxBagsPerSlot, bagCountM: 0, bagCountXl: 0 },
    });
    expect(res.ok, "sinirin kendisi gecerli bir deger").toBe(true);
  });
});

describe("valiz artisi dukkan kapasitesine bakar", () => {
  /*
    2026-12-06'ya kadar kontrol yalnizca slot defteri olan rezervasyonlarda
    calisiyordu; prod'da defter bos oldugu icin hicbir revizyon kapasiteye
    bakilmadan uygulaniyordu.
  */
  it("diger rezervasyonlarla kapasiteyi asan artis CAPACITY_EXCEEDED, kayda yazilmaz", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking({ shop: { ownerId: "owner-1", pricePerDay: 50, capacity: 5 } }));
    mockPrisma.booking.findMany.mockResolvedValue([{ bagCountS: 3, bagCountM: 0, bagCountXl: 0 }]);
    const res = await applyBagRevision("b1", PARTNER, { counts: { bagCountS: 3, bagCountM: 0, bagCountXl: 0 } });
    expect(res).toEqual({ ok: false, code: "CAPACITY_EXCEEDED" });
    expect(mockPrisma.booking.update).not.toHaveBeenCalled();
    // Kendi payi sayimdan dusulur ve dukkan satiri kilitlenir.
    expect(mockPrisma.booking.findMany.mock.calls[0][0].where.id).toEqual({ not: "b1" });
    expect(mockPrisma.$executeRaw).toHaveBeenCalled();
  });

  it("sigan artis uygulanir", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking({ shop: { ownerId: "owner-1", pricePerDay: 50, capacity: 5 } }));
    mockPrisma.booking.findMany.mockResolvedValue([{ bagCountS: 2, bagCountM: 0, bagCountXl: 0 }]);
    const res = await applyBagRevision("b1", PARTNER, { counts: { bagCountS: 3, bagCountM: 0, bagCountXl: 0 } });
    expect(res.ok).toBe(true);
  });
});

describe("applyBagRevision", () => {
  it("bekleyen öneriyi HER DURUMDA temizler — mobil uç temizlemiyordu", async () => {
    // Temizlenmezse: web'den onerilmis eski bir revizyon mobil duzeltmeden sonra
    // kayitta kalir ve guncellenmis sayilarin uzerine BIR KEZ DAHA uygulanabilir.
    mockPrisma.booking.findUnique.mockResolvedValue(
      booking({ pendingBagRevision: { bagCountS: 9, bagCountM: 9, bagCountXl: 9 } }),
    );

    const result = await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: 2, bagCountM: 0, bagCountXl: 1 },
      source: "mobile",
    });

    expect(result.ok).toBe(true);
    expect(mockPrisma.booking.update.mock.calls[0][0].data.pendingBagRevision).toBeDefined();
    // `Prisma.JsonNull` sentinel'i — degeri degil, VARLIGI onemli.
    expect(mockPrisma.booking.update.mock.calls[0][0].data.pendingBagRevision).not.toBeNull();
  });

  it("sayıları ve tutarı TEK update ile birlikte yazar", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());

    await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: 2, bagCountM: 1, bagCountXl: 0 },
    });

    expect(mockPrisma.booking.update).toHaveBeenCalledTimes(1);
    const data = mockPrisma.booking.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ bagCountS: 2, bagCountM: 1, bagCountXl: 0 });
    expect(typeof data.totalPrice).toBe("number");
    expect(typeof data.insuranceFee).toBe("number");
  });

  it("bekleyen öneri yoksa ve sayı verilmediyse reddeder", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());
    expect(await applyBagRevision("b1", PARTNER)).toEqual({
      ok: false,
      code: "NO_PENDING_REVISION",
    });
    expect(mockPrisma.booking.update).not.toHaveBeenCalled();
  });

  it("bekleyen öneri varsa onu kullanır (web'in iki adımlı akışı)", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(
      booking({ pendingBagRevision: { bagCountS: 3, bagCountM: 2, bagCountXl: 1 } }),
    );

    await applyBagRevision("b1", PARTNER, { source: "web" });

    expect(mockPrisma.booking.update.mock.calls[0][0].data).toMatchObject({
      bagCountS: 3,
      bagCountM: 2,
      bagCountXl: 1,
    });
  });

  it("durum koşulu web ve mobilin BİRLEŞİMİ", async () => {
    for (const status of ["APPROVED", "PAID", "CHECKED_IN"]) {
      vi.clearAllMocks();
      mockGetPricingRules.mockResolvedValue(RULES);
      mockPrisma.booking.findUnique.mockResolvedValue(booking({ status }));
      const r = await applyBagRevision("b1", PARTNER, {
        counts: { bagCountS: 1, bagCountM: 1, bagCountXl: 0 },
      });
      expect(r.ok, status).toBe(true);
    }
    for (const status of ["PENDING", "WAITING_APPROVAL", "CANCELLED", "CHECKED_OUT"]) {
      vi.clearAllMocks();
      mockGetPricingRules.mockResolvedValue(RULES);
      mockPrisma.booking.findUnique.mockResolvedValue(booking({ status }));
      const r = await applyBagRevision("b1", PARTNER, {
        counts: { bagCountS: 1, bagCountM: 1, bagCountXl: 0 },
      });
      expect(r, status).toEqual({ ok: false, code: "INVALID_STATUS" });
    }
  });

  it("sıfır valize indirmeyi reddeder", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());
    expect(
      await applyBagRevision("b1", PARTNER, {
        counts: { bagCountS: 0, bagCountM: 0, bagCountXl: 0 },
      }),
    ).toEqual({ ok: false, code: "INVALID_COUNTS" });
  });

  it("rezervasyonun KENDİ kural kopyası varsa bugünküleri kullanmaz", async () => {
    // P0-4 ile ayni sinif: admin bir carpani degistirdikten sonra yapilan bir
    // revizyon, rezervasyonun TAMAMINI bugunku fiyata cevirmemeli.
    mockPrisma.booking.findUnique.mockResolvedValue(
      // Gecerli bir anlik kopya `v` ve `at` tasir — `readPricingSnapshot` bunlari arar.
      booking({ pricingSnapshot: { ...RULES, insuranceFeeTry: 999, v: 1, at: "2026-08-01T00:00:00.000Z" } }),
    );

    await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: 1, bagCountM: 1, bagCountXl: 0 },
    });

    expect(mockGetPricingRules).not.toHaveBeenCalled();
    expect(mockEvents.record.mock.calls[0][0].metadata.rulesSource).toBe("booking_snapshot");
  });

  it("denetim izine kim, ne kadar ve tahsil edilip edilmediği yazılır", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());

    await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: 2, bagCountM: 1, bagCountXl: 0 },
      source: "mobile",
    });

    const meta = mockEvents.record.mock.calls[0][0];
    expect(meta.event).toBe("BAGS_MODIFIED");
    expect(meta.actorId).toBe("owner-1");
    expect(meta.metadata.source).toBe("mobile");
    // Fark HENUZ tahsil edilmedi (P1-21); operasyon bunu takip eder.
    expect(meta.metadata.settled).toBe(false);
    expect(typeof meta.metadata.delta).toBe("number");
  });

  it("başka bir esnafın rezervasyonuna dokunamaz", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(
      booking({ shop: { ownerId: "baska", pricePerDay: 50 } }),
    );
    expect(
      await applyBagRevision("b1", PARTNER, {
        counts: { bagCountS: 1, bagCountM: 1, bagCountXl: 0 },
      }),
    ).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(mockPrisma.booking.update).not.toHaveBeenCalled();
  });
});

/**
 * DEFECT_BACKLOG D5 (2026-09-12): check-in TAMAMLANDIKTAN SONRA fiyat ARTIRAN
 * bir düzeltmeyi esnaf TEK BAŞINA uygulayamaz — misafirin onayı gerekir.
 * Check-in ANINDA (APPROVED/PAID) bu kapı çalışmaz, bkz. yukarıdaki "durum
 * koşulu web ve mobilin BİRLEŞİMİ" testi (aynı sayıyla delta=0, gate zaten
 * tetiklenmiyor).
 */
describe("check-in sonrasi fiyat artisi misafirin onayini bekler (D5)", () => {
  it("PARTNER artisi TEK BASINA uygulayamaz -- oneri kaydedilir, misafire haber gider", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(
      booking({ status: "CHECKED_IN", guestEmail: "misafir@ornek.com" }),
    );
    mockPrisma.bookingSeal.count.mockResolvedValue(0);

    const res = await applyBagRevision("b1", PARTNER, {
      counts: { bagCountS: 3, bagCountM: 1, bagCountXl: 0 },
    });

    expect(res).toEqual({ ok: false, code: "GUEST_APPROVAL_REQUIRED" });
    const data = mockPrisma.booking.update.mock.calls[0][0].data;
    expect(data.pendingBagRevision).toMatchObject({
      bagCountS: 3, bagCountM: 1, bagCountXl: 0,
    });
    expect(data.pendingBagRevision.extraAmount).toBeGreaterThan(0);
    expect(mockSendBagRevisionApprovalRequest).toHaveBeenCalledTimes(1);
    expect(mockSendBagRevisionApprovalRequest.mock.calls[0][0]).toBe("misafir@ornek.com");
  });

  it("ayni kapida ADMIN engellenmez", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking({ status: "CHECKED_IN" }));
    mockPrisma.bookingSeal.count.mockResolvedValue(0);

    const res = await applyBagRevision("b1", { id: "admin-1", role: "ADMIN" }, {
      counts: { bagCountS: 3, bagCountM: 1, bagCountXl: 0 },
    });

    expect(res.ok).toBe(true);
  });

  it("MISAFIRIN KENDISI onaylayinca uygulanir -- bekleyen oneriyi kullanarak", async () => {
    // Gercek akis: `approveBagRevisionAction`/`guest-bag-revision` ucu counts
    // GECMEZ, PARTNER'in oneri asamasinda yazdigi `pendingBagRevision`i kullanir.
    mockPrisma.booking.findUnique.mockResolvedValue(
      booking({
        status: "CHECKED_IN",
        guestId: "guest-1",
        pendingBagRevision: { bagCountS: 3, bagCountM: 1, bagCountXl: 0 },
      }),
    );
    mockPrisma.bookingSeal.count.mockResolvedValue(0);

    const res = await applyBagRevision("b1", GUEST);

    expect(res.ok).toBe(true);
  });

  it("BASKA misafirin rezervasyonunu onaylayamaz", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(
      booking({ status: "CHECKED_IN", guestId: "baska-misafir" }),
    );

    const res = await applyBagRevision("b1", GUEST, {
      counts: { bagCountS: 3, bagCountM: 1, bagCountXl: 0 },
    });

    expect(res).toEqual({ ok: false, code: "FORBIDDEN" });
  });

  it("misafir REDDEDERSE oneri silinir, rezervasyona dokunulmaz", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(
      booking({
        status: "CHECKED_IN",
        guestId: "guest-1",
        pendingBagRevision: { bagCountS: 3, bagCountM: 1, bagCountXl: 0, extraAmount: 80 },
      }),
    );

    expect(await clearBagRevision("b1", GUEST)).toEqual({ ok: true });
    expect(Object.keys(mockPrisma.booking.update.mock.calls[0][0].data)).toEqual([
      "pendingBagRevision",
    ]);
  });
});

describe("proposeBagRevision", () => {
  it("rezervasyona DOKUNMAZ, yalnızca öneri kaydı yazar", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());

    const result = await proposeBagRevision(
      "b1",
      { bagCountS: 3, bagCountM: 0, bagCountXl: 0 },
      PARTNER,
    );

    expect(result.ok).toBe(true);
    const data = mockPrisma.booking.update.mock.calls[0][0].data;
    expect(Object.keys(data)).toEqual(["pendingBagRevision"]);
    expect(data.pendingBagRevision).toMatchObject({ bagCountS: 3 });
  });

  it("ek tutarı SUNUCUDA hesaplar — istemciden alınmaz (P1-8)", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());

    const result = await proposeBagRevision(
      "b1",
      { bagCountS: 5, bagCountM: 5, bagCountXl: 5 },
      PARTNER,
    );

    expect(result.ok && typeof result.extraAmount === "number").toBe(true);
    const written = mockPrisma.booking.update.mock.calls[0][0].data.pendingBagRevision;
    expect(written.extraAmount).toBeGreaterThan(0);
    expect(written.previousTotal).toBeLessThan(written.newTotal);
  });
});

describe("clearBagRevision", () => {
  it("yalnızca öneriyi siler", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());
    expect(await clearBagRevision("b1", PARTNER)).toEqual({ ok: true });
    expect(Object.keys(mockPrisma.booking.update.mock.calls[0][0].data)).toEqual([
      "pendingBagRevision",
    ]);
  });
});

describe("dükkan personeli (side: shop)", () => {
  const STAFF = { id: "staff-1", role: "GUEST" as const, side: "shop" as const };

  it("üye olmayan personel FORBIDDEN; misafir yolu da açılmaz", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());
    mockPrisma.shopMember.findUnique.mockResolvedValue(null);
    expect(
      await applyBagRevision("b1", STAFF, { counts: { bagCountS: 1, bagCountM: 1, bagCountXl: 0 } }),
    ).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(mockPrisma.booking.update).not.toHaveBeenCalled();
  });

  it("üye personel öneri açabilir (yetki üyelikten)", async () => {
    mockPrisma.booking.findUnique.mockResolvedValue(booking());
    mockPrisma.shopMember.findUnique.mockResolvedValue({ id: "m1" });
    const res = await proposeBagRevision("b1", { bagCountS: 2, bagCountM: 1, bagCountXl: 0 }, STAFF);
    expect(res.ok).toBe(true);
  });
});

