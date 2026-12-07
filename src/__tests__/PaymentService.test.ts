/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PaymentService, toMinor, fromMinor } from "../services/PaymentService";
import { ManualPaymentProvider } from "@/lib/payments";

const { mockPrisma, mockRecord } = vi.hoisted(() => {
  const tx = {
    paymentLog: { update: vi.fn() },
    booking: { update: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    shop: { findUnique: vi.fn() },
    paymentSplit: { upsert: vi.fn(), update: vi.fn() },
    // Dukkan kapasite kilidi (`withShopCapacityLock`).
    $executeRaw: vi.fn().mockResolvedValue(1),
  };
  return {
    mockRecord: vi.fn().mockResolvedValue(undefined),
    mockPrisma: {
      paymentLog: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        /*
          `updateMany`: iade hakki artik SAGLAYICIYA GITMEDEN ONCE atomik
          olarak aliniyor (2026-09-02) ve bu, islemin DISINDA oluyor -- o
          yuzden sahte `tx`e degil ana istemciye ait.
        */
        updateMany: vi.fn(),
      },
      booking: { findUnique: vi.fn(), update: vi.fn() },
      paymentSplit: { findUnique: vi.fn(), update: vi.fn(), upsert: vi.fn() },
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<any>) => fn(tx)),
      __tx: tx,
    },
  };
});

vi.mock("@/lib/db", () => ({ default: mockPrisma }));
const mockAudit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/audit-log", () => ({ writeAuditLog: mockAudit }));
vi.mock("@/services/BookingEventService", () => ({
  bookingEventService: { record: mockRecord },
}));
// Komisyon orani artik merkezi kurallardan geliyor; testte sabitleniyor ki
// ayarin degismesi bu testleri kirmasin.
vi.mock("@/lib/platform-settings", () => ({
  getPricingRules: vi.fn().mockResolvedValue({ platformCommissionRate: 0.2 }),
}));

describe("PaymentService — para birimi dönüşümü", () => {
  it("TRY'yi kuruşa yuvarlayarak çevirir (float hatası yapmaz)", () => {
    expect(toMinor(120.5)).toBe(12050);
    expect(toMinor(0.1 + 0.2)).toBe(30);
    expect(toMinor(19.999)).toBe(2000);
    expect(fromMinor(12050)).toBe(120.5);
  });
});

describe("PaymentService — defter", () => {
  const service = new PaymentService(new ManualPaymentProvider());

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.paymentLog.findUnique.mockResolvedValue(null);
    mockPrisma.paymentLog.create.mockResolvedValue({ id: "p1" });
    mockPrisma.paymentLog.update.mockResolvedValue({ id: "p1" });
    mockPrisma.paymentLog.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.booking.findUnique.mockResolvedValue({ shopId: "s1" });
    mockPrisma.paymentSplit.findUnique.mockResolvedValue(null);
  });

  it("niyet PENDING olarak açılır — manuel sağlayıcı asla anında SUCCESS yazmaz", async () => {
    const res = await service.openIntent({ bookingId: "b1", amount: 250 });

    expect(res.ok).toBe(true);
    const data = mockPrisma.paymentLog.create.mock.calls[0][0].data;
    expect(data.status).toBe("PENDING");
    expect(data.provider).toBe("manual");
    expect(data.currency).toBe("TRY");
    expect(data.capturedAt).toBeNull();
  });

  it("aynı rezervasyon için ikinci niyet yeni satır yaratmaz (idempotent)", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1",
      status: "PENDING",
    });

    const res = await service.openIntent({ bookingId: "b1", amount: 250 });

    expect(res.ok).toBe(true);
    expect(mockPrisma.paymentLog.create).not.toHaveBeenCalled();
  });

  it("sıfır veya negatif tutarda niyet açılmaz", async () => {
    const res = await service.openIntent({ bookingId: "b1", amount: 0 });
    expect(res).toMatchObject({ ok: false, code: "INVALID_AMOUNT" });
  });

  it("defter satırı yokken tahsilat işaretlenemez — 'ödemesiz PAID' bu yüzden imkânsız", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue(null);

    const res = await service.markCaptured({ bookingId: "b1" });

    expect(res).toMatchObject({ ok: false, code: "NO_INTENT" });
    expect(mockPrisma.__tx.booking.update).not.toHaveBeenCalled();
  });

  it("tahsilat, defteri ve rezervasyonu TEK transaction'da günceller", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1",
      status: "PENDING",
      amount: 250,
      currency: "TRY",
      providerRef: "manual_b1",
      transactionId: null,
    });

    const res = await service.markCaptured({ bookingId: "b1" });

    expect(res.ok).toBe(true);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.__tx.paymentLog.update.mock.calls[0][0].data.status).toBe("SUCCESS");
    expect(mockPrisma.__tx.booking.update.mock.calls[0][0].data.status).toBe("PAID");
  });

  describe("bayat rezervasyon kapasiteye geri doner (2026-12-08)", () => {
    const LOG = { id: "p1", status: "PENDING", amount: 250, currency: "TRY", providerRef: "manual_b1", transactionId: null };
    const STALE = {
      id: "b1",
      shopId: "s1",
      status: "PENDING",
      checkInTime: new Date(Date.now() - 48 * 3600_000),
      checkOutTime: new Date(Date.now() + 24 * 3600_000),
      bagCountS: 0,
      bagCountM: 1,
      bagCountXl: 0,
    };
    beforeEach(() => {
      mockPrisma.paymentLog.findUnique.mockResolvedValue(LOG);
      mockPrisma.__tx.booking.findUnique.mockResolvedValue(STALE);
      mockPrisma.__tx.shop.findUnique.mockResolvedValue({ capacity: 1 });
    });

    it("dolu dukkanda odeme DUSMEZ: PAID yazilir, olay ve yonetici bayragi", async () => {
      mockPrisma.__tx.booking.findMany.mockResolvedValue([{ bagCountS: 0, bagCountM: 1, bagCountXl: 0 }]);
      const res = await service.markCaptured({ bookingId: "b1" });
      expect(res.ok).toBe(true);
      // Kilit transaction'in ilk ifadesi.
      expect(String(mockPrisma.__tx.$executeRaw.mock.calls[0][0])).toContain("FOR UPDATE");
      expect(mockPrisma.__tx.booking.update.mock.calls[0][0].data.status).toBe("PAID");
      expect(mockRecord).toHaveBeenCalledWith(
        expect.objectContaining({ event: "PAID", metadata: expect.objectContaining({ capacity_exceeded: true }) }),
      );
      expect(mockAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: "booking.capacity_exceeded_on_payment", entityId: "b1" }),
      );
    });

    it("check-in esnaf onayiyla geldiyse yonetici bayragi yazilmaz", async () => {
      mockPrisma.__tx.booking.findMany.mockResolvedValue([{ bagCountS: 0, bagCountM: 1, bagCountXl: 0 }]);
      await service.markCaptured({ bookingId: "b1", capacityOverride: true });
      expect(mockRecord).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: expect.objectContaining({ capacity_exceeded: true, over_capacity_confirmed: true }) }),
      );
      expect(mockAudit).not.toHaveBeenCalled();
    });

    it("yer varsa bayrak yok", async () => {
      mockPrisma.__tx.booking.findMany.mockResolvedValue([]);
      await service.markCaptured({ bookingId: "b1" });
      expect(mockRecord.mock.calls[0][0].metadata).not.toHaveProperty("capacity_exceeded");
      expect(mockAudit).not.toHaveBeenCalled();
    });
  });

  it("tahsilat hakkını sağlayıcıya gitmeden önce atomik olarak alır (çift tahsilat yarışı)", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1",
      status: "PENDING",
      amount: 250,
      currency: "TRY",
      providerRef: "manual_b1",
      transactionId: null,
    });

    await service.markCaptured({ bookingId: "b1" });

    const claimCall = mockPrisma.paymentLog.updateMany.mock.calls[0][0];
    expect(claimCall.where).toEqual({ id: "p1", status: "PENDING" });
    expect(claimCall.data).toEqual({ status: "CAPTURING" });
  });

  it("hak alınamazsa (yarışı kaybetti) sağlayıcıya hiç gitmeden CONCURRENT_MODIFICATION döner", async () => {
    mockPrisma.paymentLog.findUnique
      .mockResolvedValueOnce({
        id: "p1",
        status: "PENDING",
        amount: 250,
        currency: "TRY",
        providerRef: "manual_b1",
        transactionId: null,
      })
      .mockResolvedValueOnce({ id: "p1", status: "CAPTURING", transactionId: null });
    mockPrisma.paymentLog.updateMany.mockResolvedValue({ count: 0 });

    const res = await service.markCaptured({ bookingId: "b1" });

    expect(res).toMatchObject({ ok: false, code: "CONCURRENT_MODIFICATION" });
    expect(mockPrisma.__tx.booking.update).not.toHaveBeenCalled();
  });

  it("iade edilmiş bir ödeme tekrar tahsil edilmiş yapılamaz", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1",
      status: "REFUNDED",
      amount: 250,
      currency: "TRY",
      providerRef: null,
      transactionId: null,
    });

    const res = await service.markCaptured({ bookingId: "b1" });

    expect(res).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
  });

  it("kısmi iade PARTIALLY_REFUNDED üretir ve refundedAmount'u biriktirir", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1",
      status: "SUCCESS",
      amount: 250,
      refundedAmount: 50,
      currency: "TRY",
      providerRef: null,
    });

    const res = await service.refund({ bookingId: "b1", amount: 100, reason: "test" });

    expect(res).toMatchObject({ ok: true });
    // Iade artik tahsilat gibi TEK transaction icinde: paylasim satiri da ayni
    // anda duzeltiliyor, o yuzden assert tx mock'una bakiyor.
    const data = mockPrisma.__tx.paymentLog.update.mock.calls[0][0].data;
    expect(data.status).toBe("PARTIALLY_REFUNDED");
    expect(data.refundedAmount).toBe(150);
  });

  it("kalan bakiyenin tamamı iade edilince REFUNDED olur", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1",
      status: "PARTIALLY_REFUNDED",
      amount: 250,
      refundedAmount: 150,
      currency: "TRY",
      providerRef: null,
    });

    const res = await service.refund({ bookingId: "b1", reason: "test" });

    expect(res).toMatchObject({ ok: true });
    const data = mockPrisma.__tx.paymentLog.update.mock.calls[0][0].data;
    expect(data.status).toBe("REFUNDED");
    expect(data.refundedAmount).toBe(250);
  });

  it("bakiyeden fazla iade reddedilir", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1",
      status: "SUCCESS",
      amount: 250,
      refundedAmount: 200,
      currency: "TRY",
      providerRef: null,
    });

    const res = await service.refund({ bookingId: "b1", amount: 100, reason: "test" });

    expect(res).toMatchObject({ ok: false, code: "INVALID_AMOUNT" });
    expect(mockPrisma.paymentLog.update).not.toHaveBeenCalled();
  });

  it("iade denetim izine 'settled: false' yazar — manuel iade henüz misafire ulaşmadı", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1",
      status: "SUCCESS",
      amount: 250,
      refundedAmount: 0,
      currency: "TRY",
      providerRef: null,
    });

    await service.refund({ bookingId: "b1", reason: "booking_cancelled" });

    const audit = mockRecord.mock.calls.at(-1)?.[0];
    expect(audit.event).toBe("REFUNDED");
    expect(audit.metadata.settled).toBe(false);
  });

  it("PENDING niyet tahsilat olmadan iptal edilebilir", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({ id: "p1", status: "PENDING" });

    const res = await service.cancelIntent({ bookingId: "b1" });

    expect(res.ok).toBe(true);
    expect(mockPrisma.paymentLog.update.mock.calls[0][0].data.status).toBe("CANCELLED");
  });

  it("tahsil edilmiş bir ödeme 'iptal' ile silinemez — iade gerekir", async () => {
    mockPrisma.paymentLog.findUnique.mockResolvedValue({ id: "p1", status: "SUCCESS" });

    const res = await service.cancelIntent({ bookingId: "b1" });

    expect(res).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
  });
});

describe("ManualPaymentProvider — yetenekler", () => {
  it("online tahsilat ve karta iade yapamadığını bildirir", () => {
    const caps = new ManualPaymentProvider().capabilities;
    expect(caps.id).toBe("manual");
    expect(caps.capturesOnline).toBe(false);
    expect(caps.supportsCardRefund).toBe(false);
  });
});

/**
 * Tahsilatı KENDİ yapan bir sağlayıcı taklidi.
 *
 * Komisyon kuralı (`effectiveCommissionRate`) sağlayıcının `capturesOnline`
 * yeteneğine bağlı: yalnızca manuel sağlayıcıyla sınamak, kuralın "her zaman 0
 * döndürüyor" hâlini de geçirirdi.
 */
function onlineProvider() {
  const manual = new ManualPaymentProvider();
  return Object.assign(Object.create(Object.getPrototypeOf(manual)), manual, {
    capabilities: { ...manual.capabilities, id: "test_online", capturesOnline: true },
  });
}

describe("PaymentService — paylaşım (split)", () => {
  const service = new PaymentService(new ManualPaymentProvider());

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.booking.findUnique.mockResolvedValue({ shopId: "s1" });
    mockPrisma.paymentSplit.findUnique.mockResolvedValue(null);
    // markCaptured artik saglayiciya gitmeden once bu updateMany ile hakki
    // atomik aliyor (bkz. PaymentService.markCaptured) — refund()teki pre-var
    // olan desenin ayni testte tekrari.
    mockPrisma.paymentLog.updateMany.mockResolvedValue({ count: 1 });
  });

  it("tahsilatla AYNI transaction'da paylaşımı yazar", async () => {
    // Ayri yazilsaydi araya giren bir hata "tahsil edilmis ama paylasimi
    // olmayan" bir odeme birakirdi -- bu servisin var olma sebebi olan
    // hatanin aynisi, bir katman asagida.
    //
    // ORAN 0: saglayici `manual`, yani para dukkanda esnafin kasasina giriyor.
    // Platformun gormedigi bir paradan komisyon dondurmak, tahsil edilmeyecek
    // bir alacagi deftere yazmak olurdu. Bkz. `effectiveCommissionRate`.
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1", bookingId: "b1", status: "PENDING", amount: 100,
      refundedAmount: 0, currency: "TRY", providerRef: null, transactionId: null,
    });

    const res = await service.markCaptured({ bookingId: "b1" });
    expect(res.ok).toBe(true);

    expect(mockPrisma.__tx.paymentSplit.upsert).toHaveBeenCalledTimes(1);
    const arg = mockPrisma.__tx.paymentSplit.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ paymentLogId: "p1" });
    expect(arg.create).toMatchObject({
      shopId: "s1",
      grossAmount: 100,
      commissionRate: 0,
      platformCommission: 0,
      merchantAmount: 100,
      status: "PENDING",
    });
  });

  it("kullanılan oranı KAYDA yazar — sonradan ayar değişse de geçmiş sabit kalır", async () => {
    // Tahsilati platform yaptiginda ayardaki oran YURURLUKTEDIR ve kayda gecer.
    const online = new PaymentService(onlineProvider());
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1", bookingId: "b1", status: "PENDING", amount: 250,
      refundedAmount: 0, currency: "TRY", providerRef: null, transactionId: null,
    });
    await online.markCaptured({ bookingId: "b1" });
    const create = mockPrisma.__tx.paymentSplit.upsert.mock.calls[0][0].create;
    expect(create.commissionRate).toBe(0.2);
    expect(create.platformCommission).toBe(50);
    expect(create.merchantAmount).toBe(200);
    expect(create.platformCommission + create.merchantAmount).toBe(create.grossAmount);
  });

  it("dükkanda tahsilatta HİÇ komisyon dondurulmaz — tahsil edilmeyecek alacak doğmaz", async () => {
    /*
      Uretimde olculdu (2026-08-31): `platformCommissionRate` 0.5000 ve aktif
      saglayici `manual`. Yani her tahsilat `PaymentSplit`e %50'lik, karsiliginda
      hicbir para hareketi olmayacak bir alacak yaziyordu -- `PaymentLog`daki
      "karsiligi olmayan 3.480 TRY" sorusturmasinin ayni sinifi.
    */
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1", bookingId: "b1", status: "PENDING", amount: 250,
      refundedAmount: 0, currency: "TRY", providerRef: null, transactionId: null,
    });
    await service.markCaptured({ bookingId: "b1" });
    const create = mockPrisma.__tx.paymentSplit.upsert.mock.calls[0][0].create;
    expect(create.commissionRate).toBe(0);
    expect(create.platformCommission).toBe(0);
    expect(create.merchantAmount).toBe(250);
  });

  it("aynı tahsilat iki kez bildirilirse ikinci paylaşım satırı üretmez", async () => {
    // upsert + paymentLogId @unique: yaris da burada kirilir.
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1", bookingId: "b1", status: "PENDING", amount: 100,
      refundedAmount: 0, currency: "TRY", providerRef: null, transactionId: null,
    });
    await service.markCaptured({ bookingId: "b1" });
    const arg = mockPrisma.__tx.paymentSplit.upsert.mock.calls[0][0];
    expect(arg.update).toEqual({});
  });

  it("tamamı iade edilince paylaşımı REVERSED yapar", async () => {
    // Aksi halde geri verilmis para, esnafin hakedisinde PENDING olarak durur.
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1", bookingId: "b1", status: "SUCCESS", amount: 100,
      refundedAmount: 0, currency: "TRY", providerRef: "r1", transactionId: "t1",
    });
    mockPrisma.paymentSplit.findUnique.mockResolvedValue({
      id: "sp1", commissionRate: 0.2, grossAmount: 100,
    });

    await service.refund({ bookingId: "b1", amount: 100, reason: "iptal" });

    expect(mockPrisma.__tx.paymentSplit.update).toHaveBeenCalledTimes(1);
    expect(mockPrisma.__tx.paymentSplit.update.mock.calls[0][0].data).toEqual({
      status: "REVERSED",
    });
  });

  it("kısmi iadede kalanı KAYDIN KENDİ oranıyla yeniden böler", async () => {
    // Guncel ayari kullanmak, aradan gecen surede oran degistiyse gecmis bir
    // odemeyi bugunku komisyonla yeniden hesaplamak olurdu. Kayitta 0.4 var,
    // guncel ayar 0.2 -- sonuc 0.4'e gore cikmali.
    mockPrisma.paymentLog.findUnique.mockResolvedValue({
      id: "p1", bookingId: "b1", status: "SUCCESS", amount: 100,
      refundedAmount: 0, currency: "TRY", providerRef: "r1", transactionId: "t1",
    });
    mockPrisma.paymentSplit.findUnique.mockResolvedValue({
      id: "sp1", commissionRate: 0.4, grossAmount: 100,
    });

    await service.refund({ bookingId: "b1", amount: 40, reason: "kismi" });

    const data = mockPrisma.__tx.paymentSplit.update.mock.calls[0][0].data;
    expect(data.grossAmount).toBe(60);
    expect(data.merchantAmount).toBe(36);
    expect(data.platformCommission).toBe(24);
    expect(data.merchantAmount + data.platformCommission).toBe(data.grossAmount);
  });
});
