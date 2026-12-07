# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=bagajpark-deps,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund

# Calisma zamani agaci, devDependencies'siz. `prisma` CLI bu yuzden `dependencies`te:
# migrasyon bu imajla kosar (scripts/migrate.sh). postinstall atlandigi icin istemci
# burada acikca uretilir.
FROM base AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=bagajpark-deps,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN DATABASE_URL="postgresql://postgres:postgres@localhost:5432/placeholder?schema=public" \
  ./node_modules/.bin/prisma generate

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY prisma ./prisma
COPY prisma.config.ts ./
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATABASE_URL="postgresql://postgres:postgres@localhost:5432/placeholder?schema=public"
ENV RESEND_API_KEY=build_placeholder
ENV RESEND_WEBHOOK_SECRET=build_placeholder
ARG NEXT_PUBLIC_BETA_BADGE
ENV NEXT_PUBLIC_BETA_BADGE=${NEXT_PUBLIC_BETA_BADGE}
# NEXT_PUBLIC_* degerleri `next build` aninda pakete GOMULUR; compose ile
# calisma zamaninda vermek ise yaramaz (2026-09-23'e kadar Plausible, Crisp ve
# web push bu yuzden prod'da hic calismadi). Degerler CI'da GitHub repo
# degiskenlerinden gelir; `next-public-build-args` testi eksigi yakalar.
# Build aninda on-uretilen sayfalar canonical/hreflang/og:url'i bundan alir; yoksa
# `http://localhost:3000` pisiyordu ve her deploy sonrasi ilk istek (cogu kez
# Googlebot) onu goruyordu (2026-11-30, 821 sitemap URL'sinin 59'u). Bedeli: imaj
# prod adresine kilitlenir, calisma zamanindaki deger yok sayilir; baska ortam bu
# imaji kullanacaksa kendi degeriyle ayri derlenmeli.
ARG NEXT_PUBLIC_BASE_URL
ENV NEXT_PUBLIC_BASE_URL=${NEXT_PUBLIC_BASE_URL}
ARG NEXT_PUBLIC_PLAUSIBLE_DOMAIN
ENV NEXT_PUBLIC_PLAUSIBLE_DOMAIN=${NEXT_PUBLIC_PLAUSIBLE_DOMAIN}
ARG NEXT_PUBLIC_CRISP_WEBSITE_ID
ENV NEXT_PUBLIC_CRISP_WEBSITE_ID=${NEXT_PUBLIC_CRISP_WEBSITE_ID}
ARG NEXT_PUBLIC_VAPID_PUBLIC_KEY
ENV NEXT_PUBLIC_VAPID_PUBLIC_KEY=${NEXT_PUBLIC_VAPID_PUBLIC_KEY}
# TikTok pixel kimligi (gizli degil). Bos -> pixel hic yuklenmez; dolu olsa da
# `tiktok_tracking` bayragi ve pazarlama onayi gerekir (docs/BUYUME.md).
ARG NEXT_PUBLIC_TIKTOK_PIXEL_ID
ENV NEXT_PUBLIC_TIKTOK_PIXEL_ID=${NEXT_PUBLIC_TIKTOK_PIXEL_ID}
# `next.config.ts` `images.remotePatterns`i build aninda bundan turetir; yalnizca
# calisma zamaninda verilirse next/image vitrin fotografini 400 ile reddeder
# (2026-10-18). Yalnizca adres; sir degil.
ARG S3_PUBLIC_BASE_URL
ENV S3_PUBLIC_BASE_URL=${S3_PUBLIC_BASE_URL}
RUN npx prisma generate
COPY . .
RUN --mount=type=cache,target=/app/.next/cache npm run build

# trustHostHeader yamasi build aninda, dogrulamali. Next 16 bu degeri server.js'e
# `hasNextSupport` (yalniz Vercel) olarak gomer ve next.config'teki degeri ezer
# (next/dist/build/index.js); desteklenen ayar yok. Eskiden entrypoint `sed || true`
# yapiyordu: Next metni degistirirse yama sessizce bosa duserdi. Simdi imaj derlenmez.
# `.next` ayrica tasinir: runner'da yazilabilir tek dizin o (ISR + onbellek).
RUN set -eu; f=.next/standalone/server.js; \
  n=$(grep -o '"trustHostHeader":false' "$f" | wc -l); \
  if [ "$n" -ne 1 ]; then \
    echo "HATA: $f icinde '\"trustHostHeader\":false' $n kez bulundu (beklenen 1). Next surumu degisti mi? docker-entrypoint yamasini yeniden degerlendirin." >&2; \
    exit 1; \
  fi; \
  sed -i 's/"trustHostHeader":false/"trustHostHeader":true/' "$f"; \
  grep -q '"trustHostHeader":true' "$f"; \
  mv .next/standalone/.next /app/standalone-dotnext

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV CHECKPOINT_DISABLE=1

# Root degil: `node` (uid 1000). Kod ve node_modules root'a ait, yalniz `.next` node'a.
# web servisinin volume'u yok, sunucuda chown gerekmez. node_modules standalone'in
# budanmis agaci degil prod-deps: standalone tracer prisma CLI'yi icermiyor (2026-08-21).
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/standalone-dotnext ./.next
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY scripts/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod 755 /docker-entrypoint.sh

USER node
EXPOSE 3000
ENTRYPOINT ["/docker-entrypoint.sh"]
