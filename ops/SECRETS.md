# Üretim sırları — SSM Parameter Store

`docker-compose.env` elle düzenlenmez. Tek doğruluk kaynağı **AWS SSM Parameter Store**
(`/bagajpark/env/app/*`, SecureString); sunucudaki dosya her deploy'da oradan üretilir.

## Son durum — 2026-11-23

| Parça | Durum |
|---|---|
| Parameter Store `/bagajpark/env/app/*` | canlı; 2026-10-25 hesap taşımasında 42 anahtar yeni hesaba kopyalandı (`infra/aws/README.md`) |
| CI deploy'da render adımı | `main`'de (2026-08-29'dan beri): `scripts/secrets-render.sh --prefix ${{ vars.SSM_APP_PARAMETER_PREFIX }} --out /opt/emanetci/docker-compose.env --manifest /opt/emanetci/secrets.manifest` |
| `ops/secrets.manifest` | 10 zorunlu anahtar; biri SSM'de yoksa render durur ve mevcut dosyaya dokunmaz |
| IAM `read-app-env-ssm-parameters` | instance rolünde, uygulanmış |
| IAM `seed-app-env-ssm-parameters` | `enable_secret_seeding = false` ile kapalı (yalnızca toplu seed için açılır) |
| Sunucudaki dosya | `/opt/emanetci/docker-compose.env`, `ec2-user` okuyabilir (640) — cron işleri `CRON_SECRET`'i buradan okur. `/opt/emanetci/.env` yok |

Neden: sırlar tek EC2'nin diskinde, tek kopya, yedeksiz duruyordu — instance giderse
`AUTH_SECRET`, `POSTGRES_PASSWORD`, `RESEND_API_KEY` vb. de giderdi.

**Render prefix altındaki bütün parametreleri yazar**, manifest yalnızca zorunlu olanları
denetler. Ama bir anahtarın konteynere ulaşması için `docker-compose.yml`'de `web` →
`environment` altında da adıyla geçmesi gerekir; dosyada olup orada olmayan anahtar
uygulamaya **sessizce ulaşmaz** (2026-09-23 ve 2026-10-15'te mobil giriş, push ve inceleme
hesabı anahtarları bu yüzden eksik kaldı). Derleme anında gömülen `NEXT_PUBLIC_*`
değerleri ise imaj build-arg'ı olarak CI'dan gelir, SSM'den değil.

## Bir sırrı eklemek / değiştirmek (normal akış)

```bash
export AWS_PROFILE=<prod-profiliniz> AWS_REGION=eu-central-1
aws sts get-caller-identity --query Account --output text   # canlı hesap: infra/aws/README.md

# 1. Parameter Store'a yaz (değer argv'ye ve shell geçmişine düşmesin diye dosyadan):
printf '%s' 'yeni-deger' > /tmp/v && chmod 600 /tmp/v
aws ssm put-parameter --name /bagajpark/env/app/<KEY> \
  --value "file:///tmp/v" --type SecureString --overwrite
rm -f /tmp/v

# 2. Yeni anahtarsa: docker-compose.yml → web.environment'a ekle (PR). Zorunluysa
#    ops/secrets.manifest'e de ekle.

# 3. Deploy'u tetikle (merge) ya da yalnızca render + yeniden başlatma:
bash scripts/secrets-remote.sh render
```

Örnek: web'de Apple ile giriş için `APPLE_KEY_ID` ve `APPLE_PRIVATE_KEY_B64` SSM'de durur;
istemci sırrı çalışma anında anahtardan üretilir (`docker-compose.yml`). Sunucuda dosyayı
elle düzenlemeyin — bir sonraki deploy üzerine yazar.

## Mobil oturum anahtarı (`MOBILE_JWT_SECRET`)

Boşken mobil JWT'ler `AUTH_SECRET` ile imzalanır; QR, misafir sorgu ve web oturumu da aynı
sırrı kullanır. Ayrı bir anahtara geçiş **kimseyi çıkış yaptırmaz** (2026-12-06'dan beri,
`src/lib/mobile-auth.ts`): yeni token'lar yeni anahtarla imzalanır, `AUTH_SECRET` ile imzalı
eskiler doğrulamada bir kez daha denenir ve ilk yenilemede yeni anahtara geçer.

1. `openssl rand -hex 32` değerini yukarıdaki akışla `/bagajpark/env/app/MOBILE_JWT_SECRET`
   olarak yaz (compose satırı zaten var). Deploy'u tetikle.
2. Uygulamada giriş ve yenilemenin çalıştığını doğrula (`/api/mobile/auth/refresh` 200).
3. **30 gün sonra** (refresh token ömrü) `legacySecret()` geri düşüşünü koddan silen bir PR aç;
   o zamana kadar `AUTH_SECRET`'e sahip biri hâlâ mobil token üretebilir.

Geri alma: SSM parametresini sil ve deploy et. O arada yeni anahtarla imzalanmış token'lar
geçersiz olur (o kullanıcılar bir kez yeniden girer).

## Wallet kartları (Apple / Google)

Anahtarlar `docker-compose.env.example`'da (`WALLET_APPLE_*`, `WALLET_GOOGLE_*`); bir tarafın
tek değişkeni boşsa o taraf kapalıdır. PEM'ler tek satır base64 SecureString.

**`WALLET_PASS_AUTH_SECRET` (boşsa `AUTH_SECRET`) değişirse verilmiş Apple kartları
güncelleme alamaz:** her kartın PassKit kimliği bu sırdan türetilir ve kartın içine
gömülüdür. Cihaz eski kimlikle gelir, sunucu 401 döner; kart iptal/saat değişikliğini
göstermez. Misafirin kartı yeniden eklemesi gerekir. Bu yüzden `AUTH_SECRET`'i
döndürmeden önce `WALLET_PASS_AUTH_SECRET`'i eski `AUTH_SECRET` değeriyle sabitleyin.
Pass Type ID sertifikasının yenilenmesi bu kimliği etkilemez.

## TikTok ölçümü (`TIKTOK_*`)

Opsiyonel, manifestte yok; boşken hiçbir şey gönderilmez. `TIKTOK_EVENTS_ACCESS_TOKEN` ve
`TIKTOK_PIXEL_ID` SSM'de `/bagajpark/env/app/` altına, `TIKTOK_TEST_EVENT_CODE` yalnızca
Events Manager doğrulaması süresince. Tarayıcı pixel kimliği derlemede gömülür: aynı değer
GitHub repo değişkeni `NEXT_PUBLIC_TIKTOK_PIXEL_ID` olarak da girilir (yeni imaj gerekir).
İki pixel kimliği farklıysa tekilleştirme çalışmaz ve dönüşüm iki kez sayılır; sunucu ilk
olayda `tiktok_pixel_id_mismatch` uyarısı loglar.
Açma sırası ve `tiktok_tracking` bayrağı: `docs/BUYUME.md` § TikTok reklam ölçümü.

## Google Translate (`GOOGLE_TRANSLATE_API_KEY`)

Opsiyonel, manifestte yok; boşken rezervasyon mesajları çevrilmez, orijinal gösterilir
(`src/lib/translation`). Anahtar SSM'de `/bagajpark/env/app/` altına girer.

Kurulu anahtar (2026-12-07): GCP projesi `bagajpark-694ad`, anahtar adı
`bagajpark-server-translate`, SSM `/bagajpark/env/app/GOOGLE_TRANSLATE_API_KEY` (SecureString).
İki kısıtı var: **API restrictions** yalnızca Cloud Translation API (`translate.googleapis.com`),
**Application restrictions** "IP addresses" ile sunucunun EIP'si. **EIP değişirse anahtarın IP
kısıtı da güncellenmeli**; yoksa her çağrı 403 `ACCESS_DENIED` alır, mesajlar orijinal
gösterilir ve log'a bir kez `booking_message_translate_key_denied` düşer. Aynı sebeple
dev ve CI'dan çağrı 403 alır: testler `fetch`i taklit eder, gerçek API'yi çağırmaz.

Maliyet tavanı: `TRANSLATE_MONTHLY_CHAR_BUDGET` (sır değil, opsiyonel; boşsa 400.000 karakter,
ücretsiz kotanın altında). Ayın kayıtlı karakteri tavanı geçince sağlayıcı çağrılmaz, mesajlar
orijinal gösterilir ve log'a ayda bir `booking_message_translate_budget_exhausted` düşer.
Yönetici `/admin/booking-messages` sayfasında bu ayın toplamını ve tavanı görür.
İstek anahtarı `x-goog-api-key` başlığında taşır (URL'de değil). Rotasyon: yeni anahtarı
oluştur → SSM'ye yaz → deploy → eskisini GCP'de sil; arada çeviri yalnızca bir kaç dakika
orijinale düşer, mesajlaşma durmaz. Aylık karakter toplamı `/admin/booking-messages`'ta.

## `scripts/secrets-remote.sh` — SSH'sız, değer basmadan

Bütün işler sunucuda SSM Run Command ile olur; çıktı yalnızca anahtar adlarıdır (SSM komut
çıktısı CloudTrail/SSM geçmişinde saklanır, bu yüzden değer basmak seçenek değil).

| Komut | Ne yapar |
|---|---|
| `keys` | Sunucudaki `docker-compose.env`'in anahtar adlarını listeler |
| `diff` | Dosya ile Parameter Store aynı anahtarları mı taşıyor |
| `render` | Parameter Store'dan dosyayı yeniden üretir (manifest doğrulanır) |
| `seed-dry` / `seed` | Dosyadaki anahtarları Parameter Store'a yazar — yalnızca toplu taşıma için |

Komut göndermek `ssm:SendCommand` ister; hedef `Project=bagajpark-aws-test` etiketli
instance'lar (deploy rolündeki kapsamla aynı, `infra/aws/bootstrap/main.tf`). Yerel IAM
kullanıcınızda yoksa, hesap kimliğini kendi hesabınızla değiştirerek şu politikayı ekleyin:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "RunCommandOnProjectInstances",
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": "arn:aws:ec2:eu-central-1:<account-id>:instance/*",
      "Condition": { "StringEquals": { "ssm:resourceTag/Project": "bagajpark-aws-test" } }
    },
    {
      "Sid": "RunCommandDocument",
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": "arn:aws:ssm:eu-central-1::document/AWS-RunShellScript"
    },
    {
      "Sid": "ReadCommandStatus",
      "Effect": "Allow",
      "Action": ["ssm:GetCommandInvocation", "ssm:ListCommandInvocations", "ssm:ListCommands"],
      "Resource": "*"
    }
  ]
}
```

## Toplu seed (yalnızca dosyadan Parameter Store'a ilk taşıma)

2026-08-29'da bir kez yapıldı; hesap taşımasında parametreler doğrudan hesaptan hesaba
kopyalandı, seed gerekmedi. Gerekirse sıra:

1. `infra/aws/stack`: `terraform apply -var="enable_secret_seeding=true"` — plan yalnızca
   `aws_iam_role_policy.app_ssm_write_env[0]` **1 to add** göstermeli.
2. `bash scripts/secrets-remote.sh seed-dry`, sonra `seed`, sonra `diff`.
3. `terraform apply` (varsayılan `false`) — izin **1 to destroy**. Bu adım atlanırsa
   kutuyu ele geçiren biri kendi sırlarını kalıcı olarak değiştirebilir.
4. `bash scripts/secrets-remote.sh render`.

## Geri alma

**Deploy render'da patlarsa:** sunucudaki `docker-compose.env` değişmemiştir, çalışan
konteynerler etkilenmez. Eksik anahtarı yazın ve deploy'u yeniden tetikleyin.

**Bir sır bozulduysa:** Parameter Store sürüm tutar.

```bash
aws ssm get-parameter-history --name /bagajpark/env/app/<KEY> \
  --query 'Parameters[].[Version,LastModifiedDate]' --output table
```

Değeri basmadan sürümleri görürsünüz; geri almak için o sürümü okuyup yukarıdaki akışla
yeniden yazın.
