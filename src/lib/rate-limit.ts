import Redis from "ioredis";

const buckets = new Map<string, number[]>();

const MAX_RETENTION_MS = 5 * 60 * 1000;
let lastSweep = 0;
const SWEEP_INTERVAL_MS = 60_000;

function sweepStaleKeys(now: number) {
  if (now - lastSweep < SWEEP_INTERVAL_MS || buckets.size === 0) return;
  lastSweep = now;
  for (const [key, times] of buckets.entries()) {
    const fresh = times.filter((t) => now - t < MAX_RETENTION_MS);
    if (fresh.length === 0) buckets.delete(key);
    else buckets.set(key, fresh);
  }
}

/**
 * Tek süreç / geliştirme ortamı için in-memory sliding window.
 * Çoklu instance veya serverless replika için `redisRateLimit` kullanın.
 */
export function rateLimitLocalMemory(
  key: string,
  max: number,
  windowMs: number
): boolean {
  const now = Date.now();
  sweepStaleKeys(now);

  const prev = buckets.get(key) ?? [];
  const fresh = prev.filter((t) => now - t < windowMs);
  if (fresh.length >= max) {
    buckets.set(key, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(key, fresh);
  return true;
}

/**
 * Dagitik hiz siniri ZORUNLU mu? — tek yer.
 *
 * NEDEN VAR (2026-08-31'de olculdu): ayni kural UC yerde, IKI FARKLI ANLAMLA
 * yaziliydi:
 *
 *   `src/lib/env.ts`            `!== "false"`  -> acikca kapatilmadikca ZORUNLU
 *   `src/lib/rate-limit.ts`     `=== "false"`  -> ayni anlam, ters ifade
 *   `src/app/api/health/route.ts` `=== "true"` -> OPT-IN, FARKLI anlam
 *
 * Sonucu bir izleme yalani: degisken tanimsizken sistem "zorunlu" sayiyor ve
 * Redis yoksa acilista HATA VERIYOR, ama `/api/health` "distributedRateLimit
 * Required: false" yaziyordu. Uretimde olculdu -- uc `false` diyordu, gercek
 * `true`ydu.
 *
 * Saglik ucu, gercekten uygulanan kurali soylemek zorunda; yoksa okuyan kisi
 * yanlis bir sistem modeliyle karar verir.
 */
export function isDistributedRateLimitRequired(): boolean {
  return process.env.REQUIRE_DISTRIBUTED_RATE_LIMIT?.trim() !== "false";
}

let redisClient: Redis | null | undefined;

/**
 * `REDIS_URL` tanımlıysa doğrudan Redis bağlantısı (ioredis).
 *
 * NEDEN DEĞİŞTİ (2026-08-22): Redis'in tek kullanımı bu dosyadaki
 * `INCR` + `PEXPIRE`. Buna rağmen istemci `@upstash/redis` idi ve kendi
 * sunucumuzdaki Redis'e `serverless-redis-http` (srh) adlı bir HTTP vekili
 * üzerinden bağlanıyordu — fazladan bir konteyner, fazladan bir ağ atlaması ve
 * canlıda OOM-kill (137) yaşamış bir süreç, iki Redis komutu için.
 * Upstash'e taşınma planı yok; olursa ioredis `rediss://` URL'siyle de çalışır.
 */
export function getRedis(): Redis | null {
  if (redisClient !== undefined) return redisClient;
  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    redisClient = null;
    return null;
  }
  /**
   * `lazyConnect` + `enableOfflineQueue: false` BİRLİKTE kullanılmaz: ilk komut
   * bağlantı kurulmadan gelir ve anında reddedilir — canlıda `/api/health`
   * `redis: error` dedi, giriş rate limit'i de aynı yoldan patlardı
   * (2026-08-22 AWS provası). Bağlantı hemen açılır; kopukken komutlar kısa
   * kuyrukta bekler, `maxRetriesPerRequest: 1` ile hızlı hata verir.
   */
  redisClient = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3_000,
  });
  redisClient.on("error", () => {
    /* bağlantı hataları çağıranın try/catch'inde ele alınır; süreç düşmesin */
  });
  return redisClient;
}

/**
 * Dağıtık rate limit: `REDIS_URL` tanımlıysa Redis kullanılır.
 * Aksi halde in-memory `rateLimitLocalMemory` ile düşer.
 */
async function redisRateLimit(
  key: string,
  max: number,
  windowMs: number
): Promise<boolean> {
  const redis = getRedis();
  if (!redis) {
    const canFallbackToMemory =
      process.env.NODE_ENV !== "production" || !isDistributedRateLimitRequired();
    if (!canFallbackToMemory) {
      throw new Error(
        "Distributed rate limit is required in production. Set REDIS_URL or set REQUIRE_DISTRIBUTED_RATE_LIMIT=false explicitly.",
      );
    }
    return rateLimitLocalMemory(key, max, windowMs);
  }
  const now = Date.now();
  const windowId = Math.floor(now / windowMs);
  const redisKey = `rl:v1:${key}:${windowId}`;
  /*
    SAYAC VE SURESI TEK ISLEMDE (2026-11-28). Onceki hali `INCR`, sonra ayri bir
    `PEXPIRE` gonderiyordu: ikisinin arasinda baglanti koparsa ya da surec duserse
    anahtar SURESIZ kaliyordu. Redis `volatile-ttl` ile calisiyor (docker-compose.yml):
    o politika yalnizca suresi olan anahtarlari bosaltir, suresiz sayaclar hic
    gitmez ve bellek dolunca yazmalar reddedilir. `PEXPIRE ... NX` yalnizca ilk
    artista sure koyar, pencere sonraki istekte uzamaz.
  */
  const replies = await redis.multi().incr(redisKey).pexpire(redisKey, windowMs, "NX").exec();
  const [incrError, count] = replies?.[0] ?? [new Error("rate_limit_multi_aborted"), null];
  if (incrError) throw incrError;
  // `PEXPIRE ... NX` Redis 7.0 oncesinde islem aninda hata verir; yutulursa sayac
  // SURESIZ kalir, yani bu degisikligin onlemek istedigi durumun ta kendisi.
  const expireError = replies?.[1]?.[0];
  if (expireError) throw expireError;
  return Number(count) <= max;
}

/**
 * Rate limit (async). Üretimde `REDIS_URL` ayarlayın.
 */
export async function rateLimit(
  key: string,
  max: number,
  windowMs: number
): Promise<boolean> {
  /**
   * E2E kaçışı — YALNIZCA production dışında. Playwright aynı IP'den 10 dakikada
   * onlarca rezervasyon/giriş üretir; gerçek kullanıcı limitleri (10/10dk) testi
   * ikinci koşuda sessizce düşürüyordu. Production'da bu bayrak okunmaz.
   */
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.E2E_DISABLE_RATE_LIMIT?.trim() === "true"
  ) {
    return true;
  }
  return redisRateLimit(key, max, windowMs);
}

const onceMemory = new Map<string, number>();

/**
 * Anahtari `ttlMs` boyunca BIR KEZ verir (webhook id tekillestirmesi).
 * `rateLimit` sabit pencere kullanir; pencere sinirinda ayni id yeniden
 * gecebilirdi. Burada sure ilk goruldugu andan sayilir (`SET NX PX`).
 */
export async function claimOnce(key: string, ttlMs: number): Promise<boolean> {
  const redis = getRedis();
  if (!redis) {
    if (process.env.NODE_ENV === "production" && isDistributedRateLimitRequired()) {
      throw new Error("Distributed rate limit is required in production. Set REDIS_URL.");
    }
    const now = Date.now();
    for (const [k, exp] of onceMemory) if (exp <= now) onceMemory.delete(k);
    if ((onceMemory.get(key) ?? 0) > now) return false;
    onceMemory.set(key, now + ttlMs);
    return true;
  }
  return (await redis.set(`once:v1:${key}`, "1", "PX", ttlMs, "NX")) === "OK";
}
