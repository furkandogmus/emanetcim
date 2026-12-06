/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { NextRequest } from "next/server";

/**
 * KIMLIK UCLARININ HIZ SINIRI -- DAVRANIS.
 *
 * `auth-endpoint-guards.test.ts` bunu `rateLimit(` metnini arayarak olcuyordu:
 * cagri yanlis anahtarla, yanlis sirada ya da hic ulasilmayan bir dalda dursa da
 * test geciyordu. Burada uc GERCEK sinirlayiciyla (Redis yok, bellek kovasi)
 * cagrilir: sinir kadar istek gecer, bir sonraki 429 alir, asil is (token
 * tuketme, sifre yazma) 429'da calismaz ve baska bir IP etkilenmez -- yani
 * anahtar sabit degil, IP basina (gerekce `auth-endpoint-guards.test.ts` basi).
 */

const m = vi.hoisted(() => ({
  consumePasswordResetToken: vi.fn(async () => ({ ok: true as const })),
  verifyEmailToken: vi.fn(async () => ({ ok: true as const })),
}));

vi.mock("@/services/auth/password-reset", () => ({ consumePasswordResetToken: m.consumePasswordResetToken }));
vi.mock("@/services/auth/verify-email", () => ({
  verifyEmailToken: m.verifyEmailToken,
  markEmailVerifiedByLogin: vi.fn(),
}));
// Apple/Google JWKS ag cagrisi yapmasin: dogrulama her zaman reddedilir.
vi.mock("jose", async (orig) => ({
  ...(await orig<typeof import("jose")>()),
  createRemoteJWKSet: vi.fn(() => vi.fn()),
  jwtVerify: vi.fn(async () => {
    throw new Error("invalid_signature");
  }),
}));

type Handler = (req: NextRequest) => Promise<Response>;
type Case = {
  name: string;
  load: () => Promise<Handler>;
  limit: number;
  method?: "GET" | "POST";
  body?: unknown;
  /** 429'da calismamasi gereken asil is. */
  work?: ReturnType<typeof vi.fn>;
};

const CASES: Case[] = [
  {
    name: "mobile/auth/session (sifre ve OTP dogrular)",
    load: async () => (await import("@/app/api/mobile/auth/session/route")).POST,
    limit: 30,
    body: {},
  },
  {
    name: "mobile/auth/refresh (token uretir)",
    load: async () => (await import("@/app/api/mobile/auth/refresh/route")).POST,
    limit: 60,
    body: {},
  },
  {
    name: "mobile/auth/verify-email (token tuketir)",
    load: async () => (await import("@/app/api/mobile/auth/verify-email/route")).POST,
    limit: 20,
    body: { token: "t" },
    work: m.verifyEmailToken,
  },
  {
    name: "mobile/auth/password-reset/confirm (sifre yazar)",
    load: async () => (await import("@/app/api/mobile/auth/password-reset/confirm/route")).POST,
    limit: 10,
    body: { token: "t", password: "p" },
    work: m.consumePasswordResetToken,
  },
  {
    name: "mobile/auth/google (kimlik dogrular)",
    load: async () => (await import("@/app/api/mobile/auth/google/route")).POST,
    limit: 10,
    body: { idToken: "x" },
  },
  {
    name: "mobile/auth/apple (kimlik dogrular)",
    load: async () => (await import("@/app/api/mobile/auth/apple/route")).POST,
    limit: 10,
    body: { identityToken: "x" },
  },
  {
    name: "bookings/lookup (iptale yeten token uretir)",
    load: async () => (await import("@/app/api/bookings/lookup/route")).POST,
    limit: 20,
    body: {},
  },
  {
    name: "bookings/lookup/me (QR token'ini dondurur)",
    load: async () => (await import("@/app/api/bookings/lookup/me/route")).GET,
    limit: 60,
    method: "GET",
  },
  {
    name: "bookings/guest-cancel (rezervasyon iptal eder)",
    load: async () => (await import("@/app/api/bookings/guest-cancel/route")).POST,
    limit: 20,
    body: {},
  },
];

function request(c: Case, ip: string): NextRequest {
  const method = c.method ?? "POST";
  return new NextRequest("http://localhost/api/test", {
    method,
    headers: { "content-type": "application/json", "x-real-ip": ip },
    ...(method === "POST" ? { body: JSON.stringify(c.body ?? {}) } : {}),
  });
}

beforeAll(() => {
  // Bellek kovasi: Redis'siz ve production disinda `rateLimit` buna duser.
  delete process.env.REDIS_URL;
  delete process.env.E2E_DISABLE_RATE_LIMIT;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_IOS_CLIENT_ID;
  delete process.env.GOOGLE_ANDROID_CLIENT_ID;
  process.env.APPLE_BUNDLE_ID ??= "com.example.test";
});

describe("kimlik uclarinin hiz siniri (gercek sinirlayici)", () => {
  it.each(CASES.map((c, i) => [c.name, c, i] as const))("%s", async (_name, c, i) => {
    const handler = await c.load();
    // RFC 5737 belge araligi; her uc kendi IP'siyle, kovalar karismasin.
    const ip = `203.0.113.${i + 1}`;

    for (let n = 0; n < c.limit; n++) {
      const res = await handler(request(c, ip));
      expect(res.status, `istek ${n + 1}/${c.limit} sinirin icinde`).not.toBe(429);
    }
    c.work?.mockClear();

    const over = await handler(request(c, ip));
    expect(over.status, "sinirdan sonraki istek").toBe(429);
    if (c.work) expect(c.work, "429'da asil is calismamali").not.toHaveBeenCalled();

    // Kova IP basina: baska bir istemci etkilenmez (sabit anahtar herkesi kilitlerdi).
    const other = await handler(request(c, `198.51.100.${i + 1}`));
    expect(other.status, "baska IP").not.toBe(429);
  });
});
