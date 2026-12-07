/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NotificationService } from "../services/NotificationService";

const { mockPrisma, mockSendEachForMulticast } = vi.hoisted(() => {
  return {
    mockPrisma: {
      notificationLog: {
        create: vi.fn(),
      },
      pushSubscription: {
        findMany: vi.fn(),
        deleteMany: vi.fn(),
      },
      mobilePushToken: {
        findMany: vi.fn(),
        deleteMany: vi.fn(),
      },
      bookingSeal: {
        findMany: vi.fn(),
      },
      booking: {
        findUnique: vi.fn(),
      },
    },
    mockSendEachForMulticast: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({
  default: mockPrisma,
}));

// DEFECT_BACKLOG D6: firebase-admin dinamik import ile yükleniyor (bkz.
// `sendMobilePush`), gerçek SDK'nın ağa çıkmasını burada engelliyoruz.
vi.mock("firebase-admin/app", () => ({
  initializeApp: vi.fn(),
  getApps: vi.fn().mockReturnValue([]),
  cert: vi.fn((v) => v),
}));
vi.mock("firebase-admin/messaging", () => ({
  getMessaging: vi.fn(() => ({ sendEachForMulticast: mockSendEachForMulticast })),
}));

vi.mock("@/lib/netgsm", () => ({
  isNetgsmConfigured: vi.fn().mockReturnValue(true),
  normalizeTrGsm10: vi.fn((n) => (n?.length === 10 ? n : null)),
  parseAdminGsmNumbers: vi.fn().mockReturnValue(["5555555555"]),
  sendNetgsmRestSms: vi.fn().mockResolvedValue({ ok: true, jobId: "123" }),
}));

// Mock global fetch
global.fetch = vi.fn();

describe("NotificationService", () => {
  const service = new NotificationService();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESEND_API_KEY = "test_key";
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  });

  describe("sendEmail", () => {
    it("should call resend API and log the notification", async () => {
      /*
        `json()` mock'a 2026-08-31'de eklendi: gonderim yaniti artik okunuyor
        (Resend'in `id`si `NotificationLog.providerMessageId`e yaziliyor, teslim
        webhook'u DOGRU satiri onunla buluyor). Mock govdesizken bu cagri
        SENKRON firliyordu ve basarili bir gonderim FAILED raporlaniyordu --
        bu test tam olarak onu yakaladi.
      */
      (global.fetch as any).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ id: "resend-msg-1" }),
      });

      const result = await service.sendEmail("test@example.com", "Subject", "Body");

      expect(result).toBe(true);
      expect(global.fetch).toHaveBeenCalledWith(
        "https://api.resend.com/emails",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining("test@example.com"),
        })
      );
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: "EMAIL",
            status: "SENT",
          }),
        })
      );
    });

    it("should return false and log FAILED if fetch fails", async () => {
      (global.fetch as any).mockResolvedValue({
        ok: false,
        status: 500,
        text: () => Promise.resolve("Error message"),
      });

      const result = await service.sendEmail("test@example.com", "Subject", "Body");

      expect(result).toBe(false);
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "FAILED",
          }),
        })
      );
    });

    /**
     * NEDEN (2026-08-25): `sendEmail` partner check-in/check-out akışlarında
     * DOĞRUDAN `await`leniyor. Resend hiç yanıt vermezse (asılı kalırsa) zaman
     * aşımı olmadan istek süresiz askıda kalırdı.
     */
    it("her istek bir iptal sinyaliyle çıkar — asılı kalan istek soket sızdırmaz", async () => {
      let seenSignal: unknown;
      (global.fetch as any).mockImplementation(
        async (_url: string, init: RequestInit) => {
          seenSignal = init.signal;
          return { ok: true, text: async () => "" };
        },
      );

      await service.sendEmail("test@example.com", "Subject", "Body");

      expect(seenSignal).toBeInstanceOf(AbortSignal);
    });

    it("Resend hiç yanıt vermezse (zaman aşımı) gönderim FAILED olarak kaydedilir", async () => {
      /*
        Süre dolduğunda ÇALIŞMA ZAMANININ ürettiği hata bu: `fetchWithTimeout`
        isteği `AbortSignal.timeout` ile sonlandırıp etiketli hataya normalize
        eder. Sahte zamanlayıcıyla sürülemez — `AbortSignal.timeout` Node'un iç
        zamanlayıcısını kullanır ve `vi.advanceTimersByTime` onu tetiklemez
        (ölçüldü). Zaman aşımının KENDİSİ `src/lib/async-timeout.test.ts`'te;
        burada ölçülen şey, o hata geldiğinde çağıranın çökmeyip `false`
        döndürmesi ve girişimin deftere yazılması.
      */
      (global.fetch as any).mockRejectedValue(
        new Error("notification_email_send_timeout_after_8000ms"),
      );

      await expect(
        service.sendEmail("test@example.com", "Subject", "Body"),
      ).resolves.toBe(false);

      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ type: "EMAIL", status: "FAILED" }),
        }),
      );
    });
  });

  describe("sendSms", () => {
    it("should call sendNetgsmRestSms and log it", async () => {
      const result = await service.sendSms("5555555555", "Test Message");

      expect(result).toBe(true);
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: "SMS",
            status: "SENT",
          }),
        })
      );
    });

    it("should fail if number is invalid", async () => {
      const result = await service.sendSms("invalid", "Test Message");

      expect(result).toBe(false);
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "FAILED",
            error: "invalid_gsm",
          }),
        })
      );
    });
  });

  describe("notifyCheckIn", () => {
    it("should include seal numbers in the email if they exist", async () => {
      (global.fetch as any).mockResolvedValue({ ok: true });
      mockPrisma.bookingSeal.findMany.mockResolvedValue([
        { sealNumber: 1234, bagIndex: 1, bagSize: "M" },
      ]);

      await service.notifyCheckIn("test@example.com", "booking-1", "tr");

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: expect.stringContaining("mühür #1234"),
        })
      );
    });

    /**
     * NEDEN (2026-08-25'te ölçüldü): `de`/`fr`/`ja`/`fa` misafiri, üstteki
     * cümle çevrilse bile mühür listesi hep İngilizce ("seal #1234") kalsaydı,
     * yarı Fransızca yarı İngilizce bir e-posta alırdı.
     */
    it("should translate the seal list too, not just the greeting (fr)", async () => {
      (global.fetch as any).mockResolvedValue({ ok: true });
      mockPrisma.bookingSeal.findMany.mockResolvedValue([
        { sealNumber: 1234, bagIndex: 1, bagSize: "M" },
      ]);

      await service.notifyCheckIn("test@example.com", "booking-1", "fr");

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: expect.stringContaining("scellé #1234"),
        })
      );
      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: expect.not.stringContaining("seal #1234"),
        })
      );
    });
  });

  describe("notifyCheckOut — 6 dil", () => {
    it.each([
      ["de", "Gute Reise"],
      ["fr", "Bon voyage"],
      ["ja", "良い旅を"],
      ["fa", "سفر خوبی"],
      ["ar", "رحلة سعيدة"],
    ])("should not fall back to Turkish for %s", async (locale, expectedPhrase) => {
      (global.fetch as any).mockResolvedValue({ ok: true });

      await service.notifyCheckOut("test@example.com", "booking-1", locale);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ body: expect.stringContaining(expectedPhrase) }),
      );
    });
  });

  describe("notifyBookingSuccess — 6 dil", () => {
    /**
     * NEDEN (2026-08-25'te ölçüldü): içerik nesnesi yalnızca `tr`/`en` içeriyordu;
     * diğer 4 dil `?? fallback`'e düşüp HTML'siz, tek satırlık bir Türkçe e-posta
     * alıyordu — uygulamanın geri kalanı tam çevrilmişken rezervasyon onay
     * e-postası (misafirin sakladığı belge) 4 dilde bozuk geliyordu.
     */
    it.each([
      ["de", "Reservierung wurde erstellt"],
      ["fr", "Réservation confirmée"],
      ["ja", "ご予約が完了しました"],
      ["fa", "رزرو شما ثبت شد"],
      ["ar", "تم تأكيد الحجز"],
    ])("should not fall back to Turkish for %s", async (locale, expectedPhrase) => {
      (global.fetch as any).mockResolvedValue({ ok: true });

      await service.notifyBookingSuccess("test@example.com", "booking-1", 1520, locale);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ body: expect.stringContaining(expectedPhrase) }),
      );
    });
  });

  describe("notifyBookingApproved — 6 dil", () => {
    it.each([
      ["de", "wurde angenommen"],
      ["fr", "a été acceptée"],
      ["ja", "承認されました"],
      ["fa", "تأیید شد"],
      ["ar", "تمت الموافقة"],
    ])("should not fall back to Turkish for %s", async (locale, expectedPhrase) => {
      (global.fetch as any).mockResolvedValue({ ok: true });

      await service.notifyBookingApproved("test@example.com", "booking-1", "Test Shop", locale);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ body: expect.stringContaining(expectedPhrase) }),
      );
    });
  });

  describe("notifyBookingCancelled — 6 dil", () => {
    it.each([
      ["de", "abgelehnt"],
      ["fr", "refusée"],
      ["ja", "却下されました"],
      ["fa", "رد شد"],
      ["ar", "تم رفض"],
    ])("should not fall back to Turkish for %s", async (locale, expectedPhrase) => {
      (global.fetch as any).mockResolvedValue({ ok: true });

      await service.notifyBookingCancelled("test@example.com", "booking-1", "Test Shop", locale);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ body: expect.stringContaining(expectedPhrase) }),
      );
    });
  });

  describe("notifyPartnerAndAdminsForNewPaidBooking", () => {
    it("should send email to partner and admins", async () => {
      (global.fetch as any).mockResolvedValue({ ok: true });
      mockPrisma.booking.findUnique.mockResolvedValue({
        status: "WAITING_APPROVAL",
        shop: {
          owner: {
            email: "partner@example.com",
          },
        },
      });
      process.env.ADMIN_EMAILS = "admin1@example.com,admin2@example.com";

      await service.notifyPartnerAndAdminsForNewPaidBooking({
        bookingId: "booking-1",
        shopName: "Test Shop",
        partnerPhone: "5555555555",
        totalPrice: 100,
      });

      // Should call fetch for partner email and both admin emails
      expect(global.fetch).toHaveBeenCalledTimes(3);
    });
  });

  /**
   * DEFECT_BACKLOG D6 (2026-09-12): token toplanıyordu, gönderim kodu hiç
   * yoktu. `sendPush` (VAPID) ile BİREBİR aynı yapılandırma-yoksa-SKIPPED
   * deseni.
   */
  describe("sendMobilePush", () => {
    it("FIREBASE_SERVICE_ACCOUNT_JSON yoksa SKIPPED loglar, gönderim yapmaz", async () => {
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([{ token: "t1" }]);

      const result = await service.sendMobilePush("user-1", "Başlık", "Mesaj");

      expect(result).toBe(false);
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: "MOBILE_PUSH",
            status: "SKIPPED",
            error: "fcm_not_configured",
          }),
        }),
      );
    });

    it("iOS Expo token'i FCM yapilandirmasi olmadan da Expo servisine gider; olu token silinir", async () => {
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([
        { token: "ExponentPushToken[aaa]" },
        { token: "ExponentPushToken[bbb]" },
      ]);
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({ data: [{ status: "ok" }, { status: "error", details: { error: "DeviceNotRegistered" } }] }),
          { status: 200 },
        ),
      );

      const result = await service.sendMobilePush("user-1", "Başlık", "Mesaj", "b1");

      expect(result).toBe(true);
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      const [url, init] = fetchSpy.mock.calls[0];
      expect(String(url)).toBe("https://exp.host/--/api/v2/push/send");
      expect(JSON.parse(String((init as RequestInit).body))).toEqual([
        expect.objectContaining({ to: "ExponentPushToken[aaa]", title: "Başlık", body: "Mesaj", data: { bookingId: "b1" } }),
        expect.objectContaining({ to: "ExponentPushToken[bbb]" }),
      ]);
      expect(mockPrisma.mobilePushToken.deleteMany).toHaveBeenCalledWith({
        where: { token: { in: ["ExponentPushToken[bbb]"] } },
      });
      fetchSpy.mockRestore();
    });

    it("token yoksa SKIPPED loglar", async () => {
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({ project_id: "p" });
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([]);

      const result = await service.sendMobilePush("user-1", "Başlık", "Mesaj");

      expect(result).toBe(false);
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "SKIPPED", error: "no_tokens" }),
        }),
      );
    });

    it("yapılandırılmışsa gönderir ve SENT loglar", async () => {
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({ project_id: "p" });
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([{ token: "t1" }, { token: "t2" }]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        responses: [{ success: true }, { success: false, error: { code: "messaging/registration-token-not-registered" } }],
      });

      const result = await service.sendMobilePush("user-1", "Başlık", "Mesaj", "b1");

      expect(result).toBe(true);
      expect(mockSendEachForMulticast).toHaveBeenCalledWith(
        expect.objectContaining({
          tokens: ["t1", "t2"],
          // Uygulamanin YUKSEK onemli kanali: yoksa Android "Miscellaneous"a dusurur, baslik bandi cikmaz.
          android: { priority: "high", notification: { channelId: "default" } },
        }),
      );
      // Gecersiz token SILINIR -- aksi halde her gonderimde ayni olu token'a bosuna istek atilir.
      expect(mockPrisma.mobilePushToken.deleteMany).toHaveBeenCalledWith({
        where: { token: { in: ["t2"] } },
      });
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ type: "MOBILE_PUSH", status: "SENT", bookingId: "b1" }),
        }),
      );
    });

    it("hepsi basarisizsa FAILED loglar", async () => {
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({ project_id: "p" });
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([{ token: "t1" }]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 0,
        responses: [{ success: false, error: { code: "messaging/internal-error" } }],
      });

      const result = await service.sendMobilePush("user-1", "Başlık", "Mesaj");

      expect(result).toBe(false);
      // Gecici bir hata -- token SILINMEZ.
      expect(mockPrisma.mobilePushToken.deleteMany).not.toHaveBeenCalled();
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "FAILED", error: "all_tokens_failed" }),
        }),
      );
    });
  });

  describe("notifyAdminsForDispute", () => {
    it("should send email to admins", async () => {
      (global.fetch as any).mockResolvedValue({ ok: true });
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([]);
      process.env.ADMIN_EMAILS = "admin1@example.com,admin2@example.com";

      await service.notifyAdminsForDispute({
        bookingId: "booking-1",
        reason: "Baggage lost",
      });

      // Should call fetch for both admin emails
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });
  });

  describe("pushAdminsNow", () => {
    it("yalnizca yasakli olmayan, anonimlestirilmemis ADMIN cihazlarini secer", async () => {
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([]);

      const sent = await service.pushAdminsNow("partnerLead", { name: "Kahveci" }, { adminScreen: "partnerLeads" });

      expect(sent).toBe(0);
      expect(mockPrisma.mobilePushToken.findMany).toHaveBeenCalledWith({
        where: {
          user: {
            role: "ADMIN",
            isBanned: false,
            OR: [{ email: null }, { NOT: { email: { endsWith: "@invalid.local" } } }],
          },
        },
        select: { token: true, locale: true },
      });
    });

    it("cihaz diline gore TR/EN metin ve yonetici ekrani verisi gonderir", async () => {
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({ project_id: "p" });
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([
        { token: "t-tr", locale: "tr-TR" },
        { token: "t-en", locale: "de-DE" },
      ]);
      mockSendEachForMulticast.mockResolvedValue({ successCount: 1, responses: [{ success: true }] });

      const sent = await service.pushAdminsNow(
        "dispute",
        { code: "AB12", reason: "DAMAGE" },
        { adminScreen: "dispute", disputeId: "d1" },
      );

      expect(sent).toBe(2);
      expect(mockSendEachForMulticast).toHaveBeenCalledWith(
        expect.objectContaining({
          tokens: ["t-tr"],
          notification: { title: "Yeni şikayet", body: "Rezervasyon AB12 · Hasar" },
          data: { adminScreen: "dispute", disputeId: "d1" },
        }),
      );
      expect(mockSendEachForMulticast).toHaveBeenCalledWith(
        expect.objectContaining({ tokens: ["t-en"], notification: expect.objectContaining({ title: "New dispute" }) }),
      );
    });

    it("esnaf basvurusu push'u e-posta/telefon tasimaz; ad yoksa genel metin", async () => {
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({ project_id: "p" });
      process.env.ADMIN_EMAILS = "";
      mockPrisma.mobilePushToken.findMany.mockResolvedValue([{ token: "t-tr", locale: "tr" }]);
      mockSendEachForMulticast.mockResolvedValue({ successCount: 1, responses: [{ success: true }] });

      await service.notifyAdminsForNewUser({
        name: null,
        email: "esnaf@example.com",
        phone: "5551112233",
        role: "PARTNER",
        source: "web",
      });

      await vi.waitFor(() => expect(mockSendEachForMulticast).toHaveBeenCalled());
      const sent = JSON.stringify(mockSendEachForMulticast.mock.calls);
      expect(sent).not.toContain("esnaf@example.com");
      expect(sent).not.toContain("5551112233");
      expect(mockSendEachForMulticast).toHaveBeenCalledWith(
        expect.objectContaining({
          notification: { title: "Yeni esnaf başvurusu", body: "Yeni bir esnaf başvurusu onay bekliyor." },
          data: { adminScreen: "applications" },
        }),
      );
    });

    it("push hatasi e-posta akisini dusurmez", async () => {
      (global.fetch as any).mockResolvedValue({ ok: true });
      process.env.ADMIN_EMAILS = "admin1@example.com";
      mockPrisma.mobilePushToken.findMany.mockRejectedValue(new Error("db down"));

      await expect(
        service.notifyAdminsForAffiliateApplication({
          displayName: "Rehber",
          type: "GUIDE",
          contactEmail: null,
          contactPhone: null,
          applicationNote: null,
        }),
      ).resolves.toBeUndefined();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      mockPrisma.mobilePushToken.findMany.mockReset();
    });
  });
});
