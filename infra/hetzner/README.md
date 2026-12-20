# infra/hetzner — canlı sunucu (2026-12-20'den beri)

Tek Hetzner Cloud sunucusu (x86, Ubuntu 26.04, Helsinki), Docker Compose. AWS'deki
kurulumun yerini alır; AWS dönemi `infra/aws/README.md`'de durur.

| Ne | Nerede |
|---|---|
| Uygulama | `/opt/emanetci` (`docker-compose.yml`, `docker-compose.env`, `nginx/`, `scripts/`, `public/`) |
| Medya deposu | `/opt/garage` — Garage (S3 uyumlu), bu dizindeki `garage/` dosyalarıyla |
| TLS | `/etc/ssl/cloudflare/bagajpark.{crt,key}` — Cloudflare Origin Certificate |
| Yedekler | `/opt/emanetci/backups` — 6 saatte bir, 14 gün; yalnız sunucu diskinde |
| Kullanıcı | `deploy` (docker grubunda): deploy ve cron bu kullanıcıyla çalışır |

## Deploy

`main`'e merge → `ci.yml` → `deploy` job'ı dosyaları `rsync` ile kopyalar ve SSH üzerinden
`env-check.sh` → `pull` → `migrate.sh` → `up -d` çalıştırır. GitHub tarafında gerekenler
(`production` ortamı):

| Ad | Tür | Değer |
|---|---|---|
| `DEPLOY_SSH_KEY` | secret | `deploy` kullanıcısının özel anahtarı |
| `DEPLOY_HOST` | variable | sunucu IP'si |
| `DEPLOY_USER` | variable | `deploy` |
| `DEPLOY_KNOWN_HOSTS` | variable | `ssh-keyscan -t ed25519 <ip>` çıktısı |
| `S3_PUBLIC_BASE_URL` | variable | `https://media.bagajpark.com` (imaja derlemede gömülür) |

## Sırlar

Tek doğruluk kaynağı sunucudaki `/opt/emanetci/docker-compose.env`. Deploy dosyaya
dokunmaz; yalnız `ops/secrets.manifest`'teki anahtarların dolu olduğunu doğrular
(`scripts/env-check.sh`), eksikse deploy durur. SSM akışı (`secrets-render.sh`) AWS
dönemine aittir ve bu sunucuda çalışmaz. Dosyanın bir kopyası sunucu dışında
saklanmalıdır: sunucu giderse sırlar da gider.

## Medya (Garage)

Uygulama Garage ile S3 API'si üzerinden konuşur; kod değişmedi, yalnız env:
`S3_ENDPOINT=https://media.bagajpark.com`, `S3_REGION=garage`, `S3_BUCKET=bagajpark-media`,
`S3_PUBLIC_BASE_URL=https://media.bagajpark.com` ve Garage anahtarı.

`media.bagajpark.com` (`nginx/conf.d/media.conf`) iki yol açar: `/shops/` herkese açık
okuma, `/bagajpark-media/` imzalı S3 API'si. Özel önekler (`seals/`, `team-issues/`)
yalnız imzalı bağlantıyla okunur. Kurulum:

```bash
mkdir -p /opt/garage && cd /opt/garage
# garage.toml ve .env: garage/garage.toml.example ve garage/env.example'dan, sırlar yerinde üretilir
docker compose up -d
docker compose exec garage /garage bucket website --allow bagajpark-media
```

Garage, uygulamanın `emanetci_default` ağına katılır; uygulama compose'u ayakta olmalıdır.

## Yedek

`backup-s3.sh --local-only` dump'ı yalnız sunucu diskine yazar. Disk dışı kopya için
Hetzner panelinden sunucu **Backups** açılmalıdır; kapalıyken sunucu ya da disk giderse
veritabanı, medya ve yedekler birlikte gider. Geri yükleme: `ops/README.md` § Yedek.

## S3'e dönüş

Env'de `S3_*` değerlerini AWS'ye çevirmek, dosyaları kopyalamak ve `Shop.image`
adreslerini yeni köke güncellemek yeter; `S3_PUBLIC_BASE_URL` değiştiği için imaj
yeniden derlenir.
