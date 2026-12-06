#!/bin/sh
set -e
cd /app

# trustHostHeader yamasi artik BUILD ANINDA yapiliyor ve dogrulaniyor (Dockerfile,
# builder asamasi). Burada yalnizca imajin o adimdan gecmis oldugunu teyit ediyoruz:
# yama yoksa nginx arkasinda yanlis host ile acmak yerine yuksek sesle dus.
# (Eskiden burada `sed ... || true` vardi; Next yukseltmesi metni degistirse yama
# sessizce bosa duserdi. Konteyner artik root degil, server.js'i zaten yazamaz.)
if [ -f /app/server.js ] && ! grep -q '"trustHostHeader":true' /app/server.js; then
  echo "HATA: /app/server.js trustHostHeader yamasi tasimiyor; imaj Dockerfile'daki dogrulamadan gecmemis." >&2
  exit 1
fi

# Prisma migration'larını uygula. Sessizce yutulmuyor: migrate deploy basarisiz olursa
# container baslamiyor (2026-08-21: prisma.config.ts imaja hic girmemisti).
echo "==> Running prisma migrate deploy..."
./node_modules/.bin/prisma migrate deploy

# Eğer dışarıdan bir komut verilmişse (ör: npm run dev), onu çalıştır.
# Verilmemişse varsayılan olarak server.js ile başlat.
if [ "$#" -gt 0 ]; then
  exec "$@"
else
  exec node server.js
fi
