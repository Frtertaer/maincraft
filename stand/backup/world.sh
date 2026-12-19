#!/usr/bin/env bash
# Мир Paper на стенде: проверка, архивы по расписанию, восстановление из архивов. Работает внутри образа
# maincraft/paper-bridge (пользователь minecraft, том /data) и вызывает его entrypoint; на хосте его зовёт stand.sh.
# Подробности — stand/README.md, раздел «Бэкапы мира».
#
#   start [run]              перед запуском Paper (entrypoint сервиса paper): если мир не читается и AUTO_RESTORE=1 —
#                            вернуть его из последнего целого архива; затем exec entrypoint образа
#   schedule                 сервис backup: архив, когда последнему больше BACKUP_INTERVAL и Paper на связи
#   backup [метка]           архив сейчас, под замком (два архива сразу не идут); имя архива — в stdout
#   restore [latest|имя|-]   вернуть мир при остановленном Paper: latest — последний целый архив в /data/backups,
#                            имя — архив оттуда, «-» — архив из stdin. Прежний мир остаётся в /data/.pre-restore
#   list                     архивы в томе, итог последнего архива и восстановления
#   check                    мир читается? Печатает ok, absent (мира ещё нет) или broken; код 1 — только broken
#
# Переменные: BACKUP_INTERVAL (6h, 30m, 90s, 1d; 0 — без расписания), BACKUP_KEEP (сколько архивов хранить,
# применяет entrypoint образа), AUTO_RESTORE (1 — возвращать повреждённый мир при старте), PAPER_HOST и
# PAPER_BRIDGE_PORT (где спрашивать /health моста), DATA, ENTRYPOINT (для проверки вне Docker).
set -euo pipefail
umask 027

DATA="${DATA:-/data}"
ENTRYPOINT="${ENTRYPOINT:-/opt/maincraft/entrypoint.sh}"
BK="$DATA/backups"
LAST="$BK/.last"
PRE="$DATA/.pre-restore"
WORLDS=(world world_nether world_the_end)
NAME_RE='^maincraft-[0-9]{8}-[0-9]{6}\.tar\.gz$'

log() { printf '[world] %s\n' "$*" >&2; }
die() {
  log "$*"
  exit 1
}
now_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# "6h" → 21600, "30m" → 1800, "90s" или "90" → 90, "1d" → 86400; 0, off, пусто → 0
seconds() {
  local v="${1:-0}"
  if [[ -z "$v" || "$v" == 0 || "$v" == off ]]; then
    echo 0
    return 0
  fi
  [[ "$v" =~ ^([0-9]+)([smhd]?)$ ]] || return 1
  local n="${BASH_REMATCH[1]}"
  case "${BASH_REMATCH[2]}" in
    s | '') echo "$n" ;;
    m) echo $((n * 60)) ;;
    h) echo $((n * 3600)) ;;
    d) echo $((n * 86400)) ;;
  esac
}

# level.dat — сжатый gzip NBT: пустой или обрезанный файл gzip не пропустит
level_ok() { [[ -s "$1" ]] && gzip -t "$1" 2>/dev/null; }

# ok — мир читается; absent — мира ещё нет (первый запуск); broken — нет целого level.dat и level.dat_old
world_state() {
  local w="$DATA/world"
  if [[ ! -d "$w" ]] || [[ -z "$(ls -A "$w" 2>/dev/null)" ]]; then
    echo absent
  elif level_ok "$w/level.dat" || level_ok "$w/level.dat_old"; then
    echo ok
  else
    echo broken
  fi
}

# архивы в томе, новые первыми (в имени — время UTC)
archives() {
  local f
  for f in "$BK"/maincraft-*.tar.gz; do
    if [[ -f "$f" ]]; then printf '%s\n' "$f"; fi
  done | sort -r
}

newest_mtime() {
  local f m max=0
  for f in "$BK"/maincraft-*.tar.gz; do
    [[ -f "$f" ]] || continue
    m="$(stat -c %Y "$f")"
    if ((m > max)); then max="$m"; fi
  done
  echo "$max"
}

# Архив цел: gzip читается до конца, внутри world/level.dat, и сам level.dat — целый gzip.
verify() {
  local a="$1" list
  if ! gzip -t "$a" 2>/dev/null; then
    log "$(basename "$a"): не gzip или обрезан"
    return 1
  fi
  # список целиком, без grep -q в конвейере: ранний выход grep обрывает tar (SIGPIPE), и с pipefail проверка лжёт
  if ! list="$(tar -tzf "$a" 2>/dev/null)"; then
    log "$(basename "$a"): tar не читается"
    return 1
  fi
  if ! grep -qx 'world/level.dat' <<<"$list"; then
    log "$(basename "$a"): нет world/level.dat — это не архив мира"
    return 1
  fi
  if ! tar -xzOf "$a" world/level.dat 2>/dev/null | gzip -t 2>/dev/null; then
    log "$(basename "$a"): world/level.dat внутри повреждён"
    return 1
  fi
}

# Прежний мир возвращается на место, если новый не встал целиком.
# MOVED — миры, которые restore_from уже отложил в .pre-restore. all: убрать и миры, пришедшие из архива
# (тех, что не откладывались, до восстановления не было).
MOVED=()
put_back() {
  local w m
  for w in "${WORLDS[@]}"; do
    m=0
    if [[ " ${MOVED[*]} " == *" $w "* ]]; then m=1; fi
    if ((m)); then
      rm -rf "${DATA:?}/$w"
      mv "$PRE/$w" "$DATA/"
    elif [[ "${1:-}" == all ]]; then
      rm -rf "${DATA:?}/$w"
    fi
  done
}

place() { # миры из распакованного каталога $1 на место, затем настройки поверх
  local tmp="$1" w
  for w in "${WORLDS[@]}"; do
    if [[ -e "$tmp/$w" ]]; then mv "$tmp/$w" "$DATA/" || return 1; fi
  done
  cp -a "$tmp/." "$DATA/" || return 1
}

# Мир из архива $1. Сначала распаковка рядом (.restore) и проверка level.dat: до этого прежний мир не тронут.
# Потом прежние миры переезжают в .pre-restore (одна копия, прошлая удаляется), новые — на их место.
restore_from() {
  # функцию зовут из if и ||, где set -e не действует: каждый шаг проверяется явно
  local a="$1" why="${2:-manual}" tmp="$DATA/.restore" w
  rm -rf "$tmp" && mkdir "$tmp" || return 1
  if ! tar -xzf "$a" -C "$tmp" 2>/dev/null || ! level_ok "$tmp/world/level.dat"; then
    rm -rf "$tmp"
    log "$(basename "$a") не распаковался целиком — прежний мир не тронут"
    return 1
  fi
  if ! { rm -rf "$PRE" && mkdir "$PRE"; }; then
    rm -rf "$tmp"
    log "не создать $PRE — прежний мир не тронут"
    return 1
  fi
  MOVED=()
  for w in "${WORLDS[@]}"; do
    [[ -e "$DATA/$w" ]] || continue
    if mv "$DATA/$w" "$PRE/"; then
      MOVED+=("$w")
    else
      put_back
      rm -rf "$tmp"
      log "не удалось отложить прежний $w — он возвращён на место"
      return 1
    fi
  done
  if ! place "$tmp"; then
    put_back all
    rm -rf "$tmp"
    log "не удалось разложить $(basename "$a") — прежний мир возвращён на место"
    return 1
  fi
  rm -rf "$tmp"
  printf '%s %s %s\n' "$(now_iso)" "$why" "$(basename "$a")" >"$DATA/.last-restore"
  log "мир возвращён из $(basename "$a"); прежний — в /data/.pre-restore до следующего восстановления"
}

# Последний архив, который проходит проверку и распаковывается; повреждённые пропускаются.
restore_latest() {
  local why="$1" a
  while read -r a; do
    [[ -n "$a" ]] || continue
    if verify "$a" && restore_from "$a" "$why"; then
      basename "$a"
      return 0
    fi
    log "пропускаю $(basename "$a"), беру архив старше"
  done < <(archives)
  log "целого архива в $BK нет"
  return 1
}

cmd_restore() {
  local src="${1:-latest}" why="${2:-manual}" a
  mkdir -p "$BK"
  case "$src" in
    latest)
      restore_latest "$why" || die "мир не восстановлен — прежний на месте"
      ;;
    -)
      a="$BK/.incoming.tar.gz"
      cat >"$a"
      if ! verify "$a" || ! restore_from "$a" "$why"; then
        rm -f "$a"
        die "архив из stdin не подошёл — прежний мир на месте"
      fi
      rm -f "$a"
      echo stdin
      ;;
    *)
      [[ "$src" =~ $NAME_RE ]] || die "архив: latest, «-» (stdin) или имя вида maincraft-20261213-043000.tar.gz из /data/backups"
      a="$BK/$src"
      [[ -f "$a" ]] || die "в /data/backups нет $src (список: ./stand.sh backups)"
      verify "$a" || die "архив $src повреждён — прежний мир на месте"
      restore_from "$a" "$why" || die "мир не восстановлен — прежний на месте"
      echo "$src"
      ;;
  esac
}

record() { printf '%s %s %s %s\n' "$1" "$(now_iso)" "$2" "$3" >"$LAST"; }

# Архив под замком: ручной (stand.sh backup, update) и по расписанию не идут одновременно —
# иначе второй save-off/save-on попал бы в середину первого архива.
cmd_backup() {
  local label="${1:-manual}" before after new rc=0
  mkdir -p "$BK"
  exec 9>"$BK/.lock"
  if ! flock -w 600 9; then
    record fail "$label" "замок-занят"
    die "другой архив идёт больше 10 минут"
  fi
  before="$(archives)"
  "$ENTRYPOINT" backup || rc=$?
  after="$(archives)"
  new="$(comm -13 <(sort <<<"$before") <(sort <<<"$after") | tail -n 1)"
  if ((rc != 0)) || [[ -z "$new" ]]; then
    record fail "$label" "код-$rc"
    die "архив не сделан (код $rc)"
  fi
  record ok "$label" "$(basename "$new")"
  basename "$new"
}

paper_up() {
  local r
  # bash /dev/tcp: в образе нет curl; timeout — на случай, если Paper завис. Адрес — аргументы $0 и $1 вложенного bash
  # shellcheck disable=SC2016
  r="$(timeout 8 bash -c 'exec 3<>"/dev/tcp/$0/$1" || exit 1
    printf "GET /health HTTP/1.1\r\nHost: paper\r\nConnection: close\r\n\r\n" >&3
    cat <&3' "${PAPER_HOST:-paper}" "${PAPER_BRIDGE_PORT:-8765}" 2>/dev/null)" || true
  [[ "$r" =~ ^HTTP/1\.[01]\ 200 && "$r" == *'"ok":true'* ]]
}

cmd_schedule() {
  local interval tick retry now newest last_try=0 up=unknown name
  interval="$(seconds "${BACKUP_INTERVAL:-6h}")" || die "BACKUP_INTERVAL=${BACKUP_INTERVAL:-}: нужно число с s, m, h или d (6h), 0 — выключено"
  # docker stop: если архив идёт, trap сработает после него — Paper не останется с выключенным автосохранением
  trap 'log "остановка"; exit 0' TERM INT
  if ((interval == 0)); then
    log "архивы по расписанию выключены (BACKUP_INTERVAL=0); вручную — ./stand.sh backup"
    while :; do
      sleep 3600 &
      wait $! || true
    done
  fi
  tick=$((interval / 4))
  if ((tick > 60)); then tick=60; fi
  if ((tick < 2)); then tick=2; fi
  retry=$((interval < 600 ? interval : 600))
  mkdir -p "$BK"
  log "архив каждые ${BACKUP_INTERVAL:-6h} (${interval} с), храню ${BACKUP_KEEP:-7}; проверка каждые ${tick} с"
  # прошлый экземпляр мог умереть посреди архива (kill, OOM) — вернуть автосохранение, если архив сейчас не идёт
  if paper_up && (
    exec 9>"$BK/.lock"
    flock -n 9 && "$ENTRYPOINT" console save-on
  ) 2>/dev/null; then
    log "save-on: автосохранение Paper включено"
  fi
  while :; do
    sleep "$tick" &
    wait $! || true
    now="$(date +%s)"
    newest="$(newest_mtime)"
    ((now - newest >= interval)) || continue
    ((now - last_try >= retry)) || continue
    if ! paper_up; then
      if [[ "$up" != down ]]; then log "Paper не на связи — архив, когда вернётся"; fi
      up=down
      continue
    fi
    up=up
    last_try="$now"
    if name="$(cmd_backup scheduled)"; then
      log "архив по расписанию: $name"
    else
      log "архив по расписанию не получился, следующая попытка через ${retry} с"
    fi
  done
}

cmd_start() {
  local a
  if [[ "${1:-run}" == run ]]; then
    # архив, оборванный падением сервера посреди tar
    rm -f "$BK"/maincraft-*.tar.gz.part
    if [[ "${AUTO_RESTORE:-0}" == 1 && "$(world_state)" == broken ]]; then
      log "мир не читается: ни world/level.dat, ни world/level.dat_old — возвращаю из последнего целого архива"
      if a="$(restore_latest auto)"; then
        log "автовосстановление: мир из $a"
      else
        log "автовосстановление не удалось: Paper стартует с прежним миром как есть"
      fi
    fi
  fi
  exec "$ENTRYPOINT" "$@"
}

cmd_list() {
  local a
  echo "архивы в томе (/data/backups), новые первыми:"
  while read -r a; do
    [[ -n "$a" ]] || continue
    printf '  %s  %s\n' "$(basename "$a")" "$(du -h "$a" | cut -f1)"
  done < <(archives)
  if [[ -f "$LAST" ]]; then echo "последний архив: $(cat "$LAST")"; fi
  if [[ -f "$DATA/.last-restore" ]]; then echo "последнее восстановление: $(cat "$DATA/.last-restore")"; fi
}

case "${1:-}" in
  start)
    shift
    cmd_start "$@"
    ;;
  schedule) cmd_schedule ;;
  backup) cmd_backup "${2:-manual}" ;;
  restore) cmd_restore "${2:-latest}" "${3:-manual}" ;;
  list) cmd_list ;;
  last) if [[ -f "$LAST" ]]; then cat "$LAST"; else echo "архивов ещё не было"; fi ;;
  check)
    s="$(world_state)"
    echo "$s"
    [[ "$s" != broken ]]
    ;;
  *)
    sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
