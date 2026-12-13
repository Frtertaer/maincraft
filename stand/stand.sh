#!/usr/bin/env bash
# Управление стендом Maincraft (stand/docker-compose.yml). Подробности — stand/README.md.
#
#   ./stand.sh init [--accept-eula]      создать .env из .env.example со свежими секретами (chmod 600)
#   ./stand.sh up                        собрать образы и запустить; ждать, пока show-сервис увидит плагин
#   ./stand.sh down                      остановить (тома с миром и ключами остаются)
#   ./stand.sh status                    контейнеры и /api/v1/health
#   ./stand.sh logs [paper|show|backup|caddy]   журнал (-f)
#   ./stand.sh token <operator|app|overlay|tool> [ttl] [sub]    токен API (по умолчанию 12h)
#   ./stand.sh overlay-url               адрес оверлея для OBS на 24 ч
#   ./stand.sh console <команда>         команда в консоль Paper (ответ — в ./stand.sh logs paper)
#   ./stand.sh backup                    архив мира сейчас: в томе и копия в stand/backups/
#   ./stand.sh backups                   архивы в томе (и по расписанию) и в stand/backups/, итог последнего
#   ./stand.sh pull-backups              скопировать архивы из тома в stand/backups/ (для копии на другую машину)
#   ./stand.sh restore [latest|имя|файл] вернуть мир (Paper останавливается на время): latest или без аргумента —
#                                        последний целый архив в томе; имя — архив из тома; файл — архив на хосте
#   ./stand.sh update                    архив, git pull, сборка новой версии, запуск; прошлая версия остаётся
#   ./stand.sh rollback [--world]        вернуть образы прошлой версии; --world — и мир из архива перед update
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

world() { # stand/backup/world.sh в контейнере Paper: в работающем — exec, в остановленном — run
  if compose ps --status running --services 2>/dev/null | grep -qx paper; then
    compose exec -T paper bash /opt/stand/world.sh "$@"
  else
    compose run --rm --no-deps -T --entrypoint bash paper /opt/stand/world.sh "$@"
  fi
}

host_keep() { # на хосте храним столько же архивов, сколько в томе
  local keep all
  keep="$(envget BACKUP_KEEP | grep . || echo 7)"
  mapfile -t all < <(ls -1 backups/maincraft-*.tar.gz 2>/dev/null)
  if ((${#all[@]} > keep)); then rm -f -- "${all[@]:0:${#all[@]}-keep}"; fi
}

LAST_BACKUP=""
cmd_backup() {
  local name
  # под тем же замком, что и архивы по расписанию: два архива сразу не идут
  name="$(compose exec -T paper bash /opt/stand/world.sh backup manual)"
  name="${name//$'\r'/}"
  [[ "$name" =~ ^maincraft-[0-9]{8}-[0-9]{6}\.tar\.gz$ ]] || die "архив не сделан: ./stand.sh logs paper"
  mkdir -p backups
  compose cp "paper:/data/backups/$name" "backups/$name"
  log "архив: $name, копия на хосте: stand/backups/$name"
  LAST_BACKUP="$name"
  host_keep
}

cmd_backups() {
  world list
  echo "копии на хосте (stand/backups):"
  local f
  for f in backups/maincraft-*.tar.gz; do
    if [[ -f "$f" ]]; then printf '  %s\n' "${f#backups/}"; fi
  done
}

cmd_pull_backups() {
  local names n copied=0
  names="$(world list | sed -n 's/^  \(maincraft-[0-9]\{8\}-[0-9]\{6\}\.tar\.gz\) .*/\1/p')"
  mkdir -p backups
  for n in $names; do
    [[ -f "backups/$n" ]] && continue
    compose cp "paper:/data/backups/$n" "backups/$n"
    copied=$((copied + 1))
  done
  host_keep
  log "скопировано в stand/backups: $copied"
}

cmd_restore() {
  local src="${1:-latest}" file="" rc=0 used=""
  if [[ -f "$src" ]]; then
    file="$(cd "$(dirname "$src")" && pwd)/$(basename "$src")"
    # список целиком, без grep -q в конвейере: с pipefail ранний выход grep обрывает tar (SIGPIPE) и проверка лжёт
    local list
    list="$(tar -tzf "$file")" || die "архив не читается: $file"
    grep -q '^world/level.dat$' <<< "$list" || die "в архиве нет world/level.dat — это не архив ./stand.sh backup"
  elif [[ "$src" != latest && ! "$src" =~ ^maincraft-[0-9]{8}-[0-9]{6}\.tar\.gz$ ]]; then
    die "нет файла $src. Архив: latest, имя из ./stand.sh backups или файл на хосте"
  fi
  log "останавливаю Paper и архивы по расписанию, возвращаю мир из ${file:-$src}"
  compose stop backup paper
  # проверка и распаковка — в stand/backup/world.sh: прежний мир заменяется только после того, как новый целиком
  # на диске, и остаётся в /data/.pre-restore до следующего восстановления. Файл с хоста идёт через stdin
  # (он закрыт для uid сервера в контейнере)
  if [[ -n "$file" ]]; then
    used="$(compose run --rm --no-deps -T --entrypoint bash paper /opt/stand/world.sh restore - < "$file")" || rc=$?
  else
    used="$(compose run --rm --no-deps -T --entrypoint bash paper /opt/stand/world.sh restore "$src")" || rc=$?
  fi
  compose up -d paper backup
  ((rc == 0)) || die "восстановление не удалось (код $rc), Paper запущен снова с прежним миром"
  log "мир возвращён из ${file:-${used//$'\r'/}}; прежний — в томе, /data/.pre-restore"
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
  local prev_backup="$LAST_BACKUP"
  git -C "$HERE" pull --ff-only
  new_rev="$(current_rev)"
  if [[ "$new_rev" == "$prev_rev" && "$prev_tag" != local ]]; then
    log "новых коммитов нет ($new_rev)"
    return 0
  fi
  # сначала сборка, потом запись тега: если сборка упала, работает прежняя версия
  STAND_TAG="$new_rev" compose build
  printf 'PREV_REV=%s\nPREV_TAG=%s\nPREV_BACKUP=%s\n' "$prev_rev" "$prev_tag" "$prev_backup" > "$STATE"
  envset STAND_TAG "$new_rev"
  compose up -d
  if ! wait_ready; then
    log "новая версия $new_rev не поднялась. Вернуть прошлую: ./stand.sh rollback (с миром: ./stand.sh rollback --world)"
    exit 1
  fi
  log "обновлено: $prev_rev → $new_rev. Откат: ./stand.sh rollback"
}

cmd_rollback() {
  local world=0
  case "${1:-}" in
    --world) world=1 ;;
    '') ;;
    *) die "rollback [--world]" ;;
  esac
  [[ -f "$STATE" ]] || die "нет $STATE: откатывать не на что (он пишется в ./stand.sh update)"
  local PREV_REV="" PREV_TAG="" PREV_BACKUP=""
  # shellcheck disable=SC1090
  source "$STATE"
  [[ -n "$PREV_TAG" ]] || die "в $STATE нет PREV_TAG"
  docker image inspect "maincraft-show:$PREV_TAG" "maincraft/paper-bridge:$PREV_TAG" >/dev/null 2>&1 ||
    die "образов версии $PREV_TAG нет (docker image prune?) — соберите её: git checkout $PREV_REV && ./stand.sh up"
  if ((world)); then
    [[ -n "$PREV_BACKUP" ]] || die "в $STATE нет архива перед обновлением (Paper тогда не работал): ./stand.sh restore <архив>"
  fi
  envset STAND_TAG "$PREV_TAG"
  compose up -d --no-build
  if ((world)); then
    # копия на хосте переживает ротацию архивов в томе; если её нет — тот же архив из тома
    if [[ -f "backups/$PREV_BACKUP" ]]; then cmd_restore "backups/$PREV_BACKUP"; else cmd_restore "$PREV_BACKUP"; fi
  else
    wait_ready || true
  fi
  log "работают образы версии $PREV_TAG (коммит $PREV_REV). Файлы стенда в git — прежние;"
  log "если менялся docker-compose.yml: git checkout $PREV_REV && ./stand.sh up"
  if ((world)); then
    log "мир — из архива перед обновлением: $PREV_BACKUP"
  else
    log "мир не откатывался. С миром: ./stand.sh rollback --world${PREV_BACKUP:+ (архив $PREV_BACKUP)}"
  fi
}

case "${1:-}" in
  init) shift; cmd_init "$@" ;;
  up) cmd_up ;;
  down) compose down ;;
  status)
    compose ps
    if curl -fsS --max-time 3 "$(show_url)/api/v1/health"; then echo; else log "show-сервис не отвечает"; fi
    printf 'последний архив мира: %s\n' "$(world last 2>/dev/null | tr -d '\r' || echo неизвестно)" ;;
  logs) shift; compose logs -f --tail 200 "$@" ;;
  token) shift; cmd_token "$@" ;;
  overlay-url)
    base="$(show_url)"
    [[ -n "$(envget SHOW_DOMAIN)" ]] && base="https://$(envget SHOW_DOMAIN)"
    compose exec -T show maincraft-show token --role overlay --ttl 24h --overlay-url "$base" ;;
  console) shift; [[ $# -gt 0 ]] || die "нужна команда"; compose exec -T paper /opt/maincraft/entrypoint.sh console "$@" ;;
  backup) cmd_backup ;;
  backups) cmd_backups ;;
  pull-backups) cmd_pull_backups ;;
  restore) shift; cmd_restore "$@" ;;
  update) cmd_update ;;
  rollback) shift; cmd_rollback "$@" ;;
  *) sed -n '2,20p' "$HERE/$(basename "$0")" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
