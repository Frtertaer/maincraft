#!/usr/bin/env bash
# Проверка stand/backup/world.sh без Docker и Minecraft: временный каталог вместо тома /data, заглушка вместо
# entrypoint образа (архив — tar мира, консоль — файл), заглушка /health моста на python3. Нужны bash, tar, gzip,
# flock, python3.
#
#   bash stand/e2e/world-test.sh
#
# Живой Paper, падение сервера и сервис backup проверяет stand/e2e/backup-e2e.mjs (CI, stand.yml, задание paper).
set -euo pipefail

WORLD_SH="$(cd "$(dirname "$0")/.." && pwd)/backup/world.sh"
T="$(mktemp -d)"
HTTP_PID=""
cleanup() {
  if [[ -n "$HTTP_PID" ]]; then kill "$HTTP_PID" 2>/dev/null || true; fi
  rm -rf "$T"
}
trap cleanup EXIT

pass=0
fail=0
check() { # check "имя" условие...
  local name="$1"
  shift
  if "$@"; then
    pass=$((pass + 1))
    echo "ok   $name"
  else
    fail=$((fail + 1))
    echo "FAIL $name"
  fi
}

export DATA="$T/data"
export ENTRYPOINT="$T/stub-entrypoint.sh"
cat >"$ENTRYPOINT" <<'EOF'
#!/usr/bin/env bash
# заглушка /opt/maincraft/entrypoint.sh
set -euo pipefail
case "${1:-run}" in
  backup)
    [[ -z "${STUB_FAIL:-}" ]] || exit 3
    mkdir -p "$DATA/backups"
    while :; do
      f="$DATA/backups/maincraft-$(date -u +%Y%m%d-%H%M%S).tar.gz"
      [[ -e "$f" ]] || break
      sleep 0.2
    done
    tar -C "$DATA" -czf "$f" world
    ;;
  console) shift; printf '%s\n' "$*" >>"$DATA/console.log" ;;
  run) printf 'run\n' >"$DATA/ran" ;;
  *) exit 9 ;;
esac
EOF
chmod +x "$ENTRYPOINT"

ws() { bash "$WORLD_SH" "$@"; }
level() { printf 'nbt %s' "$1" | gzip -c >"$2"; } # level.dat — gzip, как у Minecraft
mkworld() { # mkworld <каталог> <метка>
  rm -rf "$1"
  mkdir -p "$1/world/region" "$1/world_nether"
  level "$2" "$1/world/level.dat"
  printf '%s' "$2" >"$1/world/marker"
  printf 'r' >"$1/world/region/r.0.0.mca"
}
marker() { cat "$DATA/world/marker" 2>/dev/null || echo none; }
mkarchive() { # mkarchive <имя> <метка> — архив мира с меткой
  local d="$T/src-$RANDOM"
  mkworld "$d" "$2"
  printf 'server-port=25565\n' >"$d/server.properties"
  tar -C "$d" -czf "$DATA/backups/$1" world world_nether server.properties
  rm -rf "$d"
}
eq() { [[ "$1" == "$2" ]]; }
neq() { [[ "$1" != "$2" ]]; }
fails() { ! "$@" >/dev/null 2>&1; }
exists() { [[ -e "$1" ]]; }
absent() { [[ ! -e "$1" ]]; }
matches() { [[ "$1" =~ $2 ]]; }

mkdir -p "$DATA"

# ------------------------------------------------------------------------------------------------ check
check "check: мира нет → absent" eq "$(ws check)" absent
mkworld "$DATA" live1
check "check: целый мир → ok" eq "$(ws check)" ok
printf 'garbage' >"$DATA/world/level.dat"
check "check: level.dat испорчен, level.dat_old нет → broken, код 1" eq "$(ws check || echo code1)" "broken
code1"
level live1 "$DATA/world/level.dat_old"
check "check: level.dat испорчен, level.dat_old целый → ok" eq "$(ws check)" ok
mkworld "$DATA" live1

# ------------------------------------------------------------------------------------------------ backup
name="$(ws backup manual 2>/dev/null)"
check "backup: имя архива в stdout" matches "$name" '^maincraft-[0-9]{8}-[0-9]{6}\.tar\.gz$'
check "backup: архив в backups" exists "$DATA/backups/$name"
check "backup: итог в .last" grep -q "^ok .* manual $name$" "$DATA/backups/.last"
check "backup: неудача — код ≠ 0 и fail в .last" fails env STUB_FAIL=1 bash "$WORLD_SH" backup scheduled
check "backup: .last — fail scheduled" grep -q '^fail .* scheduled ' "$DATA/backups/.last"
check "backup: неудачный архив не появился" eq "$(find "$DATA/backups" -name 'maincraft-*' | wc -l | tr -d ' ')" 1

# ------------------------------------------------------------------------------------------------ restore latest
mkarchive maincraft-20260101-000000.tar.gz old
mkarchive maincraft-20260102-000000.tar.gz good
printf 'not a gzip' >"$DATA/backups/maincraft-29991231-235959.tar.gz" # «новейший», но битый
d="$T/badlevel"
mkdir -p "$d/world"
printf 'garbage' >"$d/world/level.dat"
tar -C "$d" -czf "$DATA/backups/maincraft-29991230-000000.tar.gz" world # gzip целый, level.dat внутри — нет
rm "$DATA/backups/$name"                                                  # чтобы «good» был новейшим целым
out="$(ws restore latest 2>"$T/err")"
check "restore latest: битые новые архивы пропущены, взят новейший целый" eq "$out" maincraft-20260102-000000.tar.gz
check "restore latest: в журнале — почему пропущены" grep -q 'level.dat внутри повреждён' "$T/err"
check "restore latest: мир из архива" eq "$(marker)" good
check "restore latest: настройки из архива" exists "$DATA/server.properties"
check "restore latest: прежний мир в .pre-restore" eq "$(cat "$DATA/.pre-restore/world/marker")" live1
check "restore latest: .last-restore" grep -q ' manual maincraft-20260102-000000.tar.gz$' "$DATA/.last-restore"
check "restore latest: временный .restore убран" absent "$DATA/.restore"

# ------------------------------------------------------------------------------------------------ restore по имени
check "restore по имени: ../ отвергнут" fails ws restore ../../etc/passwd
check "restore по имени: битый архив — отказ" fails ws restore maincraft-29991230-000000.tar.gz
check "restore по имени: после отказа мир прежний" eq "$(marker)" good
check "restore по имени: после отказа .pre-restore прежний" eq "$(cat "$DATA/.pre-restore/world/marker")" live1
check "restore по имени: нет такого — отказ" fails ws restore maincraft-20000101-000000.tar.gz
check "restore по имени: целый" eq "$(ws restore maincraft-20260101-000000.tar.gz 2>/dev/null)" maincraft-20260101-000000.tar.gz
check "restore по имени: мир из архива" eq "$(marker)" old

# ------------------------------------------------------------------------------------------------ restore из stdin
d="$T/in"
mkworld "$d" stdin1
tar -C "$d" -czf "$T/in.tar.gz" world
check "restore -: архив из stdin" eq "$(ws restore - <"$T/in.tar.gz" 2>/dev/null)" stdin
check "restore -: мир из stdin" eq "$(marker)" stdin1
check "restore -: битый stdin — отказ" fails ws restore - <<<"garbage"
check "restore -: после отказа мир прежний" eq "$(marker)" stdin1
check "restore -: временный файл убран" absent "$DATA/backups/.incoming.tar.gz"

# ------------------------------------------------------------------------------------------------ сбой посреди замены
# config — файл, а в архиве config/ — каталог: cp не разложит настройки, мир должен вернуться прежним
d="$T/cfg"
mkworld "$d" withcfg
mkdir -p "$d/config"
printf 'x: 1\n' >"$d/config/paper-global.yml"
tar -C "$d" -czf "$DATA/backups/maincraft-20260103-000000.tar.gz" world world_nether config
rm -rf "$DATA/world_nether" # у прежнего мира нет nether, а в архиве есть
printf 'file' >"$DATA/config"
check "сбой раскладки: отказ" fails ws restore maincraft-20260103-000000.tar.gz
check "сбой раскладки: прежний мир на месте" eq "$(marker)" stdin1
check "сбой раскладки: nether из архива убран (его не было)" absent "$DATA/world_nether"
rm -f "$DATA/config"

# ------------------------------------------------------------------------------------------------ start
rm -f "$DATA/ran"
printf 'part' >"$DATA/backups/maincraft-20260104-000000.tar.gz.part"
AUTO_RESTORE=1 ws start run 2>/dev/null
check "start: целый мир не трогается, Paper запускается" eq "$(marker):$(cat "$DATA/ran")" stdin1:run
check "start: оборванный .part убран" absent "$DATA/backups/maincraft-20260104-000000.tar.gz.part"
rm -f "$DATA/ran"
printf '' >"$DATA/world/level.dat" # сервер упал посреди записи
rm -f "$DATA/world/level.dat_old"
AUTO_RESTORE=0 ws start run 2>/dev/null
check "start: AUTO_RESTORE=0 — мир не трогается" eq "$(ws check || true)" broken
AUTO_RESTORE=1 ws start run 2>"$T/err"
check "start: повреждённый мир возвращён из последнего целого архива" eq "$(marker)" withcfg
check "start: в журнале — из какого архива" grep -q 'автовосстановление: мир из maincraft-20260103-000000.tar.gz' "$T/err"
check "start: затем запуск Paper" eq "$(cat "$DATA/ran")" run
check "start: повреждённый мир сохранён в .pre-restore" test -e "$DATA/.pre-restore/world/level.dat" -a ! -s "$DATA/.pre-restore/world/level.dat"
check "start: .last-restore — auto" grep -q ' auto maincraft-20260103-000000.tar.gz$' "$DATA/.last-restore"
rm -rf "$DATA/world"
AUTO_RESTORE=1 ws start run 2>/dev/null
check "start: мира нет (первый запуск) — не восстанавливается" absent "$DATA/world"
mkworld "$DATA" live2
mkdir -p "$T/empty/backups"
printf 'garbage' >"$T/empty/backups/maincraft-20260101-000000.tar.gz"
mkworld "$T/empty" broken1
printf 'garbage' >"$T/empty/world/level.dat"
DATA="$T/empty" AUTO_RESTORE=1 bash "$WORLD_SH" start run 2>"$T/err"
check "start: целых архивов нет — Paper всё равно стартует, мир как есть" eq "$(cat "$T/empty/ran"):$(cat "$T/empty/world/marker")" run:broken1
check "start: в журнале — что не удалось" grep -q 'автовосстановление не удалось' "$T/err"

# ------------------------------------------------------------------------------------------------ schedule
check "schedule: неверный BACKUP_INTERVAL — отказ" fails env BACKUP_INTERVAL=6x bash "$WORLD_SH" schedule
port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
python3 -c '
import http.server, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"{\"ok\":true}"
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
' "$port" &
HTTP_PID=$!
for _ in $(seq 1 50); do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then break; fi
  sleep 0.1
done
rm -rf "$DATA/backups"
mkdir -p "$DATA/backups"
BACKUP_INTERVAL=3s PAPER_HOST=127.0.0.1 PAPER_BRIDGE_PORT="$port" bash "$WORLD_SH" schedule 2>"$T/sched.log" &
sched=$!
for _ in $(seq 1 60); do
  n="$(find "$DATA/backups" -name 'maincraft-*.tar.gz' | wc -l | tr -d ' ')"
  if ((n >= 2)); then break; fi
  sleep 0.25
done
check "schedule: архивы по расписанию (≥ 2 за ~15 с при 3s)" test "$n" -ge 2
check "schedule: .last — ok scheduled" grep -q '^ok .* scheduled maincraft-' "$DATA/backups/.last"
check "schedule: при старте — save-on в консоль" grep -qx 'save-on' "$DATA/console.log"
kill -TERM "$sched"
rc=0
wait "$sched" || rc=$?
check "schedule: SIGTERM — выход с кодом 0" eq "$rc" 0
kill "$HTTP_PID"
wait "$HTTP_PID" 2>/dev/null || true
HTTP_PID=""
rm -rf "$DATA/backups"
mkdir -p "$DATA/backups"
BACKUP_INTERVAL=2s PAPER_HOST=127.0.0.1 PAPER_BRIDGE_PORT="$port" bash "$WORLD_SH" schedule 2>"$T/sched2.log" &
sched=$!
sleep 5
kill -TERM "$sched"
wait "$sched" || true
check "schedule: Paper не на связи — архивов нет" eq "$(find "$DATA/backups" -name 'maincraft-*' | wc -l | tr -d ' ')" 0
check "schedule: в журнале — Paper не на связи (один раз)" eq "$(grep -c 'Paper не на связи' "$T/sched2.log")" 1

echo "итог: $pass ok, $fail FAIL"
((fail == 0))
