#!/bin/bash
# Sunucudaki docker-compose.env'de manifest'teki zorunlu anahtarlar var mi diye bakar.
# Deploy bunu `pull`dan once calistirir. Ekrana hicbir DEGER basmaz.
set -e
export PATH=$PATH:/usr/local/bin:/usr/bin:/bin

readonly SCRIPT_NAME="$(basename "$0")"
readonly DEFAULT_ENV_FILE="/opt/emanetci/docker-compose.env"
readonly DEFAULT_MANIFEST="/opt/emanetci/secrets.manifest"

function log()       { >&2 echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] [$SCRIPT_NAME] $*"; }
function log_info()  { log "INFO  $*"; }
function log_error() { log "ERROR $*"; }

function print_usage() {
  echo
  echo "Kullanim: $SCRIPT_NAME [SECENEKLER]"
  echo
  echo "Manifest'teki her anahtarin env dosyasinda bos olmayan bir degeri oldugunu dogrular."
  echo "Eksik varsa 1 ile cikar; dosyalara dokunmaz."
  echo
  echo "Secenekler:"
  echo -e "  --env-file\tEnv dosyasi. Varsayilan: $DEFAULT_ENV_FILE"
  echo -e "  --manifest\tZorunlu anahtar listesi. Varsayilan: $DEFAULT_MANIFEST"
  echo -e "  --help\tBu yardim."
  echo
}

function main() {
  local env_file="$DEFAULT_ENV_FILE"
  local manifest="$DEFAULT_MANIFEST"

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --env-file) env_file="$2"; shift 2 ;;
      --manifest) manifest="$2"; shift 2 ;;
      --help)     print_usage; exit 0 ;;
      *)          log_error "bilinmeyen secenek: $1"; print_usage; exit 1 ;;
    esac
  done

  if [ ! -r "$env_file" ]; then
    log_error "env dosyasi okunamiyor: $env_file"; exit 1
  fi
  if [ ! -r "$manifest" ]; then
    log_error "manifest okunamiyor: $manifest"; exit 1
  fi

  local missing="" count=0 key
  while IFS= read -r key; do
    key="${key%%#*}"; key="$(echo "$key" | tr -d '[:space:]')"
    [ -z "$key" ] && continue
    count=$((count + 1))
    if ! grep -qE "^${key}=.+" "$env_file"; then
      missing="$missing $key"
    fi
  done < "$manifest"

  if [ -n "$missing" ]; then
    log_error "env dosyasinda eksik ya da bos anahtarlar:$missing"
    exit 1
  fi
  log_info "$count zorunlu anahtar dogrulandi ($env_file)"
}

main "$@"
