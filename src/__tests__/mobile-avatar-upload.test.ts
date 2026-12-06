import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Mobil avatar yuklemesi (`PUT /auth/me`, multipart). Eskiden uc istemcinin
 * `Content-Type`ina guveniyor, baytlara bakmiyor ve EXIF/GPS'i oldugu gibi
 * `User.image`a yaziyordu. Govde artik `setOwnAvatar`da.
 */
const m = vi.hoisted(() => ({
  update: vi.fn(),
  requireMobileUser: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ default: { user: { update: m.update } } }));
vi.mock("@/lib/mobile-auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/mobile-auth")>()),
  requireMobileUser: m.requireMobileUser,
}));

import { PUT } from "@/app/api/mobile/auth/me/route";
import { setOwnAvatar, MAX_AVATAR_BYTES } from "@/services/auth/own-profile";

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];

/** Minimal JPEG: SOI, APP0, APP1(EXIF+GPS), SOF0 (w x h), DQT, SOS, veri, EOI. */
function jpeg(w = 320, h = 320): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    ...seg(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xe1, [...ascii("Exif"), 0, 0, ...ascii("GPS41.0N29.0E")]),
    ...seg(0xc0, [8, h >> 8, h & 0xff, w >> 8, w & 0xff, 1, 1, 0x11, 0]),
    ...seg(0xdb, [0, ...new Array(64).fill(1)]),
    0xff, 0xda, 0, 2, 0x11, 0x22, 0x33,
    0xff, 0xd9,
  ]);
}

function upload(bytes: Uint8Array, type: string) {
  const form = new FormData();
  form.append("avatar", new File([bytes as BlobPart], "avatar.jpg", { type }));
  return new NextRequest("https://bagajpark.com/api/mobile/auth/me", { method: "PUT", body: form });
}

const decodeStored = (image: string) => Buffer.from(image.split(",")[1], "base64").toString("latin1");

beforeEach(() => {
  vi.clearAllMocks();
  m.update.mockResolvedValue({});
  m.requireMobileUser.mockResolvedValue({ user: { id: "u1", role: "GUEST" } });
});

describe("mobil avatar yukleme", () => {
  it("gecerli JPEG: EXIF/GPS silinmis olarak image/jpeg data URL yazilir", async () => {
    const res = (await PUT(upload(jpeg(), "image/jpeg")))!;
    expect(res.status).toBe(200);
    const { image } = m.update.mock.calls[0][0].data;
    expect(image.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(decodeStored(image)).not.toContain("GPS");
    expect(decodeStored(image)).toContain("JFIF");
    expect((await res.json()).avatarUrl).toBe(image);
  });

  it("istemcinin beyani turu belirlemez: image/png diye gelen JPEG yine image/jpeg yazilir", async () => {
    await PUT(upload(jpeg(), "image/png"));
    expect(m.update.mock.calls[0][0].data.image.startsWith("data:image/jpeg;base64,")).toBe(true);
  });

  it("image/jpeg diye gelen HTML reddedilir, hicbir sey yazilmaz", async () => {
    const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    const res = (await PUT(upload(html, "image/jpeg")))!;
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_type" });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("2 MB ustu file_too_large", async () => {
    const big = new Uint8Array(MAX_AVATAR_BYTES + 1);
    big.set(jpeg());
    const res = (await PUT(upload(big, "image/jpeg")))!;
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "file_too_large" });
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe("setOwnAvatar", () => {
  it("PNG/WebP kabul edilmez (EXIF'leri temizlenmiyor; istemci her zaman JPEG gonderir)", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii("IHDR"), 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(await setOwnAvatar("u1", png)).toEqual({ ok: false, reason: "unsupported_type" });
  });

  it("piksel ust siniri asilirsa dimensions_too_large", async () => {
    expect(await setOwnAvatar("u1", jpeg(4000, 4000))).toEqual({ ok: false, reason: "dimensions_too_large" });
    expect(m.update).not.toHaveBeenCalled();
  });
});
