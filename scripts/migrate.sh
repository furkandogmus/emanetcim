#!/bin/bash
# Prisma migrasyonlarini web imajiyla, tek seferlik bir konteynerde uygular.
# Deploy bunu `up -d`den ONCE cagirir: basarisizsa deploy durur, calisan web
# konteyneri eski imajla trafigi tasimaya devam eder (docker-entrypoint.sh).

set -e

readonly SCRIPT_NAME="$(basename "$0")"
LOG_FILE=""

function log {
  local -r level="$1"
  local -r message="$2"
  local -r timestamp=$(date +"%Y-%m-%d %H:%M:%S")
  local -r line="${timestamp} [${level}] [$SCRIPT_NAME] ${message}"
  >&2 echo -e "$line"
  if [[ -n "$LOG_FILE" ]]; then
    echo -e "$line" >> "$LOG_FILE"
  fi
}

function log_info {
  log "INFO" "$1"
}

function log_error {
  log "ERROR" "$1"
}

function print_usage {
  echo
  echo "Usage: $SCRIPT_NAME [OPTIONS]"
  echo
  echo "Bekleyen Prisma migrasyonlarini web imajiyla uygular (docker compose run --rm web migrate)."
  echo "--apply olmadan yalnizca ne yapacagini soyler, hicbir sey degistirmez."
  echo
  echo "Options:"
  echo
  echo -e "  --app-dir\t\tdocker-compose.yml dizini. Default: \$APP_DIR ya da /opt/emanetci."
  echo -e "  --apply\t\tMigrasyonlari gercekten uygula."
  echo -e "  --log-file\t\tCiktiyi bu dosyaya da yaz. Default: <app-dir>/logs/migrate.log."
  echo -e "  --no-log-file\t\tYalnizca terminal."
  echo -e "  --help\t\tBu metin."
  echo
  echo "Example:"
  echo
  echo "  $SCRIPT_NAME --app-dir /opt/emanetci --apply"
}

function assert_is_installed {
  local -r name="$1"
  if [[ ! $(command -v "$name") ]]; then
    log_error "'$name' gerekli ama PATH'te yok."
    exit 1
  fi
}

# compose argumanlari: env dosyasi varsa acikca verilir (sunucuda `.env` yok).
function compose {
  if [[ -f docker-compose.env ]]; then
    docker compose --env-file docker-compose.env "$@"
  else
    docker compose "$@"
  fi
}

# Ciktiyi log dosyasina da yazar; durum kodu `tee`ye degil komutun kendisine aittir.
function run_logged {
  if [[ -n "$LOG_FILE" ]]; then
    "$@" >> "$LOG_FILE" 2>&1
  else
    "$@"
  fi
}

function main {
  local app_dir="${APP_DIR:-/opt/emanetci}"
  local apply="false"
  local log_file_arg=""
  local no_log_file="false"

  while [[ $# -gt 0 ]]; do
    local key="$1"
    case "$key" in
      --app-dir)
        app_dir="$2"
        shift
        ;;
      --apply)
        apply="true"
        ;;
      --log-file)
        log_file_arg="$2"
        shift
        ;;
      --no-log-file)
        no_log_file="true"
        ;;
      --help)
        print_usage
        exit
        ;;
      *)
        log_error "Taninmayan arguman: $key"
        print_usage
        exit 1
        ;;
    esac
    shift
  done

  if [[ ! -f "$app_dir/docker-compose.yml" ]]; then
    log_error "$app_dir/docker-compose.yml yok (--app-dir ile verin)."
    exit 1
  fi
  cd "$app_dir"

  if [[ "$no_log_file" == "false" ]]; then
    LOG_FILE="${log_file_arg:-$app_dir/logs/migrate.log}"
    mkdir -p "$(dirname "$LOG_FILE")"
    touch "$LOG_FILE"
  fi

  assert_is_installed docker

  log_info "plan: docker compose run --rm -T web migrate ($app_dir, imaj: compose'taki web imaji)"
  if [[ "$apply" == "false" ]]; then
    log_info "hicbir sey degismedi. Uygulamak icin --apply ile yeniden calistirin."
    return 0
  fi

  log_info "migrate deploy basliyor"
  if run_logged compose run --rm -T web migrate; then
    log_info "migrasyonlar uygulandi"
  else
    log_error "migrate deploy BASARISIZ; deploy durduruluyor, calisan web konteynerine dokunulmadi.${LOG_FILE:+ Ayrinti: $LOG_FILE}"
    # SSM cagrisinin ciktisinda (CI logu) sebep gorunsun.
    if [[ -n "$LOG_FILE" ]]; then
      >&2 tail -n 40 "$LOG_FILE"
    fi
    exit 1
  fi
}

main "$@"
