#!/usr/bin/env bash
# Управление стендом Maincraft (stand/docker-compose.yml). Подробности — stand/README.md.
#
#   ./stand.sh init [--accept-eula]      создать .env из .env.example со свежими секретами (chmod 600)
#   ./stand.sh up                        собрать образы и запустить; ждать, пока show-сервис увидит плагин
#   ./stand.sh down                      остановить (тома с миром и ключами остаются)
#   ./stand.sh status                    контейнеры и /api/v1/health
#   ./stand.sh logs [paper|show|caddy]   журнал (-f)
#   ./stand.sh token <operator|app|overlay|tool> [ttl] [sub]    токен API (по умолчанию 12h)
#   ./stand.sh overlay-url               адрес оверлея для OBS на 24 ч
#   ./stand.sh console <команда>         команда в консоль Paper (ответ — в ./stand.sh logs paper)
#   ./stand.sh backup                    архив мира в томе и копия в stand/backups/
#   ./stand.sh restore <архив.tar.gz>    вернуть мир из архива (сервер останавливается на время)
#   ./stand.sh update                    архив, git pull, сборка новой версии, запуск; прошлая версия остаётся
#   ./stand.sh rollback                  вернуть образы прошлой версии (мир — ./stand.sh restore)
#
# Переменные: STAND_WAIT (сек, ожидание плагина в up/update, по умолчанию 300).
set -euo pipefail
umask 077

cd "$(dirname "$0")"
HERE="$(pwd)"
STATE="$HERE/.stand-state"

log() { printf '[stand] %s\n' "$*" >&2; }
die() { log "$*"; exit 1; }

compose() { docker compose --project-directory "$HERE" -f "$HERE/docker-compose.yml" "$@"; }

envget() { # значение переменной из .env (последнее), без кавычек
  [[ -f .env ]] || return 0
  sed -n "s/^$1=//p" .env | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

envset() { # заменить или дописать NAME=value в .env
  local name="$1" value="$2" tmp
  tmp="$(mktemp "$HERE/.env.XXXXXX")"
  if grep -q "^$name=" .env; then
    awk -v n="$name" -v v="$value" 'BEGIN { FS = OFS = "=" } $1 == n { print n "=" v; next } { print }' .env > "$tmp"
  else
    cat .env > "$tmp"
    printf '%s=%s\n' "$name" "$value" >> "$tmp"
  fi
  chmod 600 "$tmp"
  mv "$tmp" .env
}

secret() { openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-56; }

need() { command -v "$1" >/dev/null || die "нужна программа $1"; }

show_url() { printf 'http://127.0.0.1:%s' "$(envget SHOW_PORT | grep . || echo 8792)"; }

wait_ready() {
  local secs="${STAND_WAIT:-300}" url h i
  url="$(show_url)/api/v1/health"
  log "жду show-сервис и плагин (до $secs с): $url"
  for ((i = 0; i < secs; i += 2)); do
    h="$(curl -fsS --max-time 3 "$url" 2>/dev/null || true)"
    if [[ "$h" == *'"upstream":"open"'* ]]; then
      log "готово: $h"
      return 0
    fi
    sleep 2
  done
  log "за $secs с плагин не подключился. Последний ответ: ${h:-нет}"
  log "журналы: ./stand.sh logs paper, ./stand.sh logs show"
  return 1
}

cmd_init() {
  need openssl
  if [[ -f .env ]]; then
    log ".env уже есть — не трогаю. Секреты меняются вручную (и тогда старые токены перестают действовать)."
  else
    cp .env.example .env
    chmod 600 .env
    envset MAINCRAFT_BRIDGE_SECRET "$(secret)"
    envset SHOW_API_SECRET "$(secret)"
    log "создан .env (chmod 600) со свежими секретами"
  fi
  if [[ "${1:-}" == "--accept-eula" ]]; then
    envset EULA TRUE
    log "EULA=TRUE: вы согласились с Minecraft EULA (https://aka.ms/MinecraftEULA)"
  elif [[ "$(envget EULA)" != [Tt][Rr][Uu][Ee] ]]; then
    log "Прочитайте Minecraft EULA (https://aka.ms/MinecraftEULA) и, если согласны, выполните ./stand.sh init --accept-eula"
  fi
}

cmd_up() {
  need docker
  need curl
  [[ -f .env ]] || die "нет .env: ./stand.sh init"
  compose up -d --build
  wait_ready
  log "панель: $(show_url)/panel   токен: ./stand.sh token operator"
}

cmd_token() {
  local role="${1:-}" ttl="${2:-12h}" sub="${3:-}"
  [[ "$role" =~ ^(operator|app|overlay|tool)$ ]] || die "роль: operator, app, overlay или tool"
  local args=(token --role "$role" --ttl "$ttl")
  [[ -n "$sub" ]] && args+=(--sub "$sub")
  compose exec -T show maincraft-show "${args[@]}"
}

cmd_backup() {
  compose exec -T paper /opt/maincraft/entrypoint.sh backup
  local last
  last="$(compose exec -T paper sh -c 'ls -1 /data/backups/maincraft-*.tar.gz | tail -n 1')"
  last="${last//$'\r'/}"
  [[ -n "$last" ]] || die "архив не найден в /data/backups"
  mkdir -p backups
  compose cp "paper:$last" "backups/$(basename "$last")"
  log "копия на хосте: stand/backups/$(basename "$last")"
  # на хосте храним столько же архивов, сколько в томе
  local keep all
  keep="$(envget BACKUP_KEEP | grep . || echo 7)"
  mapfile -t all < <(ls -1 backups/maincraft-*.tar.gz 2>/dev/null)
  if ((${#all[@]} > keep)); then rm -f -- "${all[@]:0:${#all[@]}-keep}"; fi
}

cmd_restore() {
  local file="${1:-}"
  [[ -f "$file" ]] || die "нужен архив: ./stand.sh restore backups/maincraft-….tar.gz"
  file="$(cd "$(dirname "$file")" && pwd)/$(basename "$file")"
  # список целиком, без grep -q в конвейере: с pipefail ранний выход grep обрывает tar (SIGPIPE) и проверка лжёт
  local list
  list="$(tar -tzf "$file")" || die "архив не читается: $file"
  grep -q '^world/level.dat$' <<< "$list" || die "в архиве нет world/level.dat — это не архив ./stand.sh backup"
  log "останавливаю Paper и возвращаю мир из $file"
  compose stop paper
  # архив идёт через stdin (файл на хосте закрыт для uid сервера в контейнере) и сначала распаковывается рядом:
  # старый мир удаляется только после того, как новый целиком на диске
  local rc=0
  compose run --rm --no-deps -T --entrypoint bash paper -c '
    set -euo pipefail
    cd /data
    rm -rf .restore && mkdir .restore
    tar -xzf - -C .restore
    test -f .restore/world/level.dat
    rm -rf world world_nether world_the_end
    cp -a .restore/. /data/
    rm -rf .restore
    ls -d world*' < "$file" || rc=$?
  compose up -d paper
  ((rc == 0)) || die "восстановление не удалось (код $rc), Paper запущен снова. Если ошибка случилась до замены мира, прежний мир не тронут"
  wait_ready
}

current_rev() { git -C "$HERE" rev-parse --short=12 HEAD; }

cmd_update() {
  need git
  [[ -f .env ]] || die "нет .env: ./stand.sh init"
  [[ -z "$(git -C "$HERE" status --porcelain --untracked-files=no)" ]] || die "в рабочей копии есть правки: git status"
  local prev_rev prev_tag new_rev
  prev_rev="$(current_rev)"
  prev_tag="$(envget STAND_TAG | grep . || echo local)"
  if compose ps --status running --services 2>/dev/null | grep -qx paper; then
    log "архив мира перед обновлением"
    cmd_backup
  fi
  git -C "$HERE" pull --ff-only
  new_rev="$(current_rev)"
  if [[ "$new_rev" == "$prev_rev" && "$prev_tag" != local ]]; then
    log "новых коммитов нет ($new_rev)"
    return 0
  fi
  # сначала сборка, потом запись тега: если сборка упала, работает прежняя версия
  STAND_TAG="$new_rev" compose build
  printf 'PREV_REV=%s\nPREV_TAG=%s\n' "$prev_rev" "$prev_tag" > "$STATE"
  envset STAND_TAG "$new_rev"
  compose up -d
  if ! wait_ready; then
    log "новая версия $new_rev не поднялась. Вернуть прошлую: ./stand.sh rollback"
    exit 1
  fi
  log "обновлено: $prev_rev → $new_rev. Откат: ./stand.sh rollback"
}

cmd_rollback() {
  [[ -f "$STATE" ]] || die "нет $STATE: откатывать не на что (он пишется в ./stand.sh update)"
  local PREV_REV="" PREV_TAG=""
  # shellcheck disable=SC1090
  source "$STATE"
  [[ -n "$PREV_TAG" ]] || die "в $STATE нет PREV_TAG"
  docker image inspect "maincraft-show:$PREV_TAG" "maincraft/paper-bridge:$PREV_TAG" >/dev/null 2>&1 ||
    die "образов версии $PREV_TAG нет (docker image prune?) — соберите её: git checkout $PREV_REV && ./stand.sh up"
  envset STAND_TAG "$PREV_TAG"
  compose up -d --no-build
  wait_ready || true
  log "работают образы версии $PREV_TAG (коммит $PREV_REV). Файлы стенда в git — прежние;"
  log "если менялся docker-compose.yml: git checkout $PREV_REV && ./stand.sh up"
  log "мир не откатывается сам: ./stand.sh restore stand/backups/<архив перед обновлением>"
}

case "${1:-}" in
  init) shift; cmd_init "$@" ;;
  up) cmd_up ;;
  down) compose down ;;
  status)
    compose ps
    if curl -fsS --max-time 3 "$(show_url)/api/v1/health"; then echo; else log "show-сервис не отвечает"; fi ;;
  logs) shift; compose logs -f --tail 200 "$@" ;;
  token) shift; cmd_token "$@" ;;
  overlay-url)
    base="$(show_url)"
    [[ -n "$(envget SHOW_DOMAIN)" ]] && base="https://$(envget SHOW_DOMAIN)"
    compose exec -T show maincraft-show token --role overlay --ttl 24h --overlay-url "$base" ;;
  console) shift; [[ $# -gt 0 ]] || die "нужна команда"; compose exec -T paper /opt/maincraft/entrypoint.sh console "$@" ;;
  backup) cmd_backup ;;
  restore) shift; cmd_restore "$@" ;;
  update) cmd_update ;;
  rollback) cmd_rollback ;;
  *) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
