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

# Migrasyon ACILISTA KOSMAZ (2026-12-06). Eskiden her konteyner baslangicinda
# `prisma migrate deploy` set -e altinda kosuyordu: bozuk bir migrasyon prod'u
# crash-loop'a sokuyordu ve eski konteyner coktan durdurulmus oluyordu. Artik deploy
# yeni imajla, `up -d`den ONCE, tek seferlik kosturuyor (scripts/migrate.sh);
# basarisizsa deploy durur ve eski konteyner trafigi tasimaya devam eder.
#
#   docker compose --env-file docker-compose.env run --rm -T web migrate
if [ "${1:-}" = "migrate" ]; then
  echo "==> prisma migrate deploy"
  exec ./node_modules/.bin/prisma migrate deploy
fi

# Eğer dışarıdan bir komut verilmişse (ör: npm run dev), onu çalıştır.
# Verilmemişse varsayılan olarak server.js ile başlat.
if [ "$#" -gt 0 ]; then
  exec "$@"
else
  exec node server.js
fi
