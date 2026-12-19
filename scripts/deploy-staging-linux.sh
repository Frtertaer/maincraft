#!/usr/bin/env bash
# Staging шоу-стека на Linux-сервере рядом с боевым Paper (M9). Всё своё и отдельно: каталог /opt/show-staging,
# Paper 1.21.1-133 на порту 25566 со своим миром, мост плагина MaincraftBridge на своём порту, show-сервис
# (оверлей OBS, REST и WebSocket для сайта) на своём порту. Боевой сервер на 25565, его каталог и миры не
# трогаются: скрипт не пишет за пределы каталога staging (и /etc/systemd/system/show-staging-*.service),
# не останавливает чужие процессы и проверяет до и после, что на 25565 слушает тот же процесс, что и до запуска.
#
#   sudo scripts/deploy-staging-linux.sh --accept-eula --dry-run   # только проверки и план, ничего не меняется
#   sudo scripts/deploy-staging-linux.sh --accept-eula             # установить или обновить (службы, без запуска)
#   sudo scripts/deploy-staging-linux.sh --accept-eula --start     # установить, запустить, дождаться цепочки
#   sudo scripts/deploy-staging-linux.sh --rollback                # вернуть прежний выпуск
#   sudo scripts/deploy-staging-linux.sh --releases                # список выпусков
#   sudo scripts/deploy-staging-linux.sh --uninstall [--purge]     # убрать staging (мир — по желанию)
#
# Выпуски. Каждая установка кладёт свой код в <каталог>/releases/<выпуск>: jar плагина, его config.yml и код
# show-сервиса; ссылка <каталог>/current — на действующий выпуск. Мир, секреты (paper.env, show.env), отзыв токенов
# и состояние (state/) у выпусков общие: обновление и откат их не меняют. Установка того же кода нового выпуска не
# создаёт. Хранятся 5 последних выпусков (--keep), текущий и прежний — всегда; журнал — releases/HISTORY.
#
# Параметры:
#   --accept-eula       согласие владельца с Minecraft EULA (https://aka.ms/MinecraftEULA); без него не ставится
#   --dry-run           ничего не менять: проверки, план действий и содержимое файлов (без секретов)
#   --start             запустить после установки и дождаться: Paper слушает порт, show-сервис связан с мостом
#   --prefix DIR        каталог установки (/opt/show-staging)
#   --mc-port N         порт Minecraft staging (25566); 25565 запрещён всегда
#   --bridge-port N     порт моста плагина staging (8767; у боевого плагина по умолчанию 8765)
#   --http-port N       порт show-сервиса: оверлей, REST и WS (8791)
#   --http-host ADDR    адрес show-сервиса (127.0.0.1; снаружи — через TLS-прокси или ssh -L)
#   --public            Minecraft staging на 0.0.0.0 с online-mode и белым списком (по умолчанию только 127.0.0.1)
#   --prod-port N       порт боевого сервера для проверки (25565)
#   --prod-dir DIR      каталог боевого сервера (иначе — по процессу на --prod-port): staging не может быть в нём
#   --paper-jar FILE    готовый paper-1.21.1-133.jar (иначе — скачать с fill-data.papermc.io, сверить SHA-256)
#   --plugin-jar FILE   MaincraftBridge-*.jar (иначе — server-pack/paper-plugin/build/libs; если jar там нет или он
#                       собран не из текущих исходников, скрипт собирает его сам: scripts/build-plugin.sh)
#   --no-build          не собирать плагин: без свежего jar в build/libs (и без --plugin-jar) — отказ
#   --memory SIZE       куча Java для Paper staging (2G, не меньше 512M)
#   --cpu-quota PCT     потолок CPU для Paper staging в % одного ядра (половина ядер машины, не меньше 100)
#   --allow-low-memory  ставить, даже если свободной памяти меньше, чем нужно staging (по умолчанию — отказ)
#   --seed SEED         сид мира staging (пусто — случайный)
#   --user NAME         пользователь служб (show-staging; создаётся при установке от root с systemd)
#   --no-systemd        без systemd: start.sh и stop.sh в каталоге установки, процессы от текущего пользователя
#   --rollback          вернуть выпуск, действовавший до текущего: службы останавливаются, плагин, его конфиг и код
#                       show-сервиса берутся из того выпуска; запуск — если staging работал или задан --start.
#                       Повторный --rollback возвращает обратно. Порты и режим (systemd или нет) — как при установке
#   --releases          показать выпуски (текущий отмечен) и выйти
#   --uninstall         остановить и убрать staging: службы и их юниты, выпуски, Paper, start.sh и stop.sh. Мир,
#                       настройки сервера, секреты и состояние остаются в каталоге — повторная установка их подхватит
#   --purge             вместе с --uninstall: удалить каталог целиком, с миром (и пользователя служб, если его
#                       создал этот скрипт)
#   --keep N            сколько выпусков хранить (5; от 2 до 50)
#
# Ресурсы: staging уступает боевому серверу. Под systemd у служб жёсткий потолок памяти (Paper — куча плюс
# запас на JVM, show-сервис — 512 МБ) без свопа, потолок CPU (CPUQuota), половинный вес CPU и диска,
# nice 10, ввод-вывод best-effort 7, OOMScoreAdjust=500 (при нехватке памяти ядро снимает staging, а не
# боевой сервер) и не больше трёх перезапусков Paper за 10 минут. Без systemd — nice 10, ionice -c2 -n7 и
# oom_score_adj 500 (потолок памяти — только куча -Xmx). Если свободной памяти меньше, чем нужно staging,
# установка отказывается (--allow-low-memory — поставить всё равно).
#
# Код выхода: 0 — готово; 1 — проверка не пройдена, ничего не менялось или установка прервана; 2 — неверные
# параметры; 3 — процесс на порту боевого сервера сменился за время работы скрипта (staging его не трогал, но
# проверьте боевой сервер).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PAPER_VERSION=1.21.1
PAPER_BUILD=133
PAPER_SHA256=39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9
PAPER_URL="https://fill-data.papermc.io/v1/objects/${PAPER_SHA256}/paper-${PAPER_VERSION}-${PAPER_BUILD}.jar"
PAPER_NAME="paper-${PAPER_VERSION}-${PAPER_BUILD}.jar"
UNIT_PAPER=show-staging-paper
UNIT_SHOW=show-staging-show
MARKER=.show-staging

PREFIX=/opt/show-staging
MC_PORT=25566
BRIDGE_PORT=8767
HTTP_PORT=8791
HTTP_HOST=""
PROD_PORT=25565
PROD_DIR=""
PAPER_JAR=""
PLUGIN_JAR=""
MEMORY=2G
CPU_QUOTA=""
ALLOW_LOW_MEM=0
SEED=""
SVC_USER=show-staging
PUBLIC=0
SYSTEMD=1
START=0
DRY=0
EULA=0
ACTION=install
PURGE=0
KEEP=5
BUILD=1
BUILD_PLUGIN=0

usage() { sed -n '2,/^set -euo pipefail/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() {
  printf 'deploy-staging: %s\n' "$*" >&2
  exit 1
}
bad() {
  printf 'deploy-staging: %s\n' "$*" >&2
  exit 2
}
val() { [ $# -ge 2 ] && [ -n "$2" ] || bad "$1: нужно значение"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --accept-eula) EULA=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --start) START=1; shift ;;
    --public) PUBLIC=1; shift ;;
    --no-systemd) SYSTEMD=0; shift ;;
    --prefix) val "$@"; PREFIX="$2"; shift 2 ;;
    --mc-port) val "$@"; MC_PORT="$2"; shift 2 ;;
    --bridge-port) val "$@"; BRIDGE_PORT="$2"; shift 2 ;;
    --http-port) val "$@"; HTTP_PORT="$2"; shift 2 ;;
    --http-host) val "$@"; HTTP_HOST="$2"; shift 2 ;;
    --prod-port) val "$@"; PROD_PORT="$2"; shift 2 ;;
    --prod-dir) val "$@"; PROD_DIR="$2"; shift 2 ;;
    --paper-jar) val "$@"; PAPER_JAR="$2"; shift 2 ;;
    --plugin-jar) val "$@"; PLUGIN_JAR="$2"; shift 2 ;;
    --memory) val "$@"; MEMORY="$2"; shift 2 ;;
    --cpu-quota) val "$@"; CPU_QUOTA="$2"; shift 2 ;;
    --allow-low-memory) ALLOW_LOW_MEM=1; shift ;;
    --seed) val "$@"; SEED="$2"; shift 2 ;;
    --user) val "$@"; SVC_USER="$2"; shift 2 ;;
    --rollback | --uninstall | --releases)
      [ "$ACTION" = install ] || bad "$1 вместе с --$ACTION нельзя"
      ACTION=${1#--}
      shift ;;
    --purge) PURGE=1; shift ;;
    --no-build) BUILD=0; shift ;;
    --keep) val "$@"; KEEP="$2"; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) bad "неизвестный параметр: $1 (--help — список)" ;;
  esac
done
[ -n "$HTTP_HOST" ] || { [ "$PUBLIC" = 1 ] && HTTP_HOST=0.0.0.0 || HTTP_HOST=127.0.0.1; }
[ "$PURGE" = 0 ] || [ "$ACTION" = uninstall ] || bad "--purge — только вместе с --uninstall"
[[ "$KEEP" =~ ^[0-9]{1,2}$ ]] && [ "$((10#$KEEP))" -ge 2 ] && [ "$((10#$KEEP))" -le 50 ] || bad "--keep: от 2 до 50 выпусков, получено $KEEP"
KEEP=$((10#$KEEP))

say() { printf '%s\n' "$*"; }
ok() { printf '  ✓ %s\n' "$*"; }
note() { printf '  · %s\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }
FAILS=0
fail() {
  printf '  ✗ %s\n' "$*"
  FAILS=$((FAILS + 1))
}
# действие: в --dry-run только печатается
run() {
  if [ "$DRY" = 1 ]; then printf '  [dry-run] %s\n' "$*"; else "$@"; fi
}
# файл без секретов: содержимое со stdin; в --dry-run печатается целиком
put() { # put PATH MODE
  local path=$1 mode=$2 body
  body="$(cat)"
  if [ "$DRY" = 1 ]; then
    printf '  [dry-run] записать %s (%s):\n' "$path" "$mode"
    printf '%s\n' "$body" | sed 's/^/      | /'
  else
    printf '%s\n' "$body" > "$path.tmp.$$"
    chmod "$mode" "$path.tmp.$$"
    mv -f "$path.tmp.$$" "$path"
  fi
}
# файл с секретами: создаётся сразу с правами 600, содержимое не печатается никогда
put_secret() { # put_secret PATH  (stdin)
  local path=$1
  if [ "$DRY" = 1 ]; then
    cat > /dev/null
    printf '  [dry-run] записать %s (600, секреты не показываются)\n' "$path"
  else
    (umask 077 && cat > "$path.tmp.$$")
    mv -f "$path.tmp.$$" "$path"
  fi
}

is_port() { [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1024 ] && [ "$1" -le 65535 ]; }

# Кто слушает TCP-порт: «free» | «listening PID START CWD» (START — время старта процесса из /proc/PID/stat;
# пара PID+START однозначно задаёт процесс). Без ss: /proc/net/tcp{,6} и сокеты в /proc/*/fd (PID видно от root).
port_info() {
  node - "$1" <<'NODE'
const fs = require("fs");
const port = Number(process.argv[2]);
const inodes = new Set();
for (const f of ["/proc/net/tcp", "/proc/net/tcp6"]) {
  let text = "";
  try { text = fs.readFileSync(f, "utf8"); } catch { continue; }
  for (const line of text.split("\n").slice(1)) {
    const c = line.trim().split(/\s+/);
    if (c.length < 10 || c[3] !== "0A") continue; // 0A — LISTEN
    if (parseInt(c[1].split(":")[1], 16) === port) inodes.add(c[9]);
  }
}
if (!inodes.size) { console.log("free"); process.exit(0); }
let pid = null;
for (const p of fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
  let fds;
  try { fds = fs.readdirSync(`/proc/${p}/fd`); } catch { continue; }
  for (const fd of fds) {
    let l;
    try { l = fs.readlinkSync(`/proc/${p}/fd/${fd}`); } catch { continue; }
    const m = /^socket:\[(\d+)\]$/.exec(l);
    if (m && inodes.has(m[1])) { pid = p; break; }
  }
  if (pid) break;
}
if (!pid) { console.log("listening ? ? ?"); process.exit(0); }
let start = "?";
try { const st = fs.readFileSync(`/proc/${pid}/stat`, "utf8"); start = st.slice(st.lastIndexOf(")") + 2).split(" ")[19]; } catch {}
let cwd = "?";
try { cwd = fs.readlinkSync(`/proc/${pid}/cwd`); } catch {}
console.log(`listening ${pid} ${start} ${cwd}`);
NODE
}

canon() { realpath -m -- "$1"; }
# $1 внутри $2 или совпадает
inside() {
  case "$1/" in "$2"/*) return 0 ;; esac
  return 1
}

# --- выпуски: releases/<выпуск>/{RELEASE, plugin/<jar>, plugin/config.yml, show/}, ссылка current, журнал HISTORY
command -v realpath >/dev/null 2>&1 || die "нет realpath (coreutils)"
PREFIX=$(canon "$PREFIX")
REL_DIR="$PREFIX/releases"
CURRENT="$PREFIX/current"
HISTORY="$REL_DIR/HISTORY"
current_release() {
  if [ -L "$CURRENT" ]; then basename "$(readlink "$CURRENT")"; fi
  return 0
}
release_get() { # release_get ВЫПУСК КЛЮЧ — значение из RELEASE выпуска
  if [ -f "$REL_DIR/$1/RELEASE" ]; then sed -n "s/^$2=//p" "$REL_DIR/$1/RELEASE" | head -n 1; fi
  return 0
}
release_ids() { # выпуски по времени создания, старые первыми: имя выпуска начинается с времени UTC
  local f
  for f in "$REL_DIR"/*/RELEASE; do
    if [ -f "$f" ]; then basename "$(dirname "$f")"; fi
  done
  return 0
}
# выпуск, действовавший до текущего: последний в журнале, кто не текущий и ещё лежит на диске
previous_release() {
  local cur id
  cur=$(current_release)
  [ -f "$HISTORY" ] || return 0
  while read -r _ _ id _; do
    if [ -n "$id" ] && [ "$id" != "$cur" ] && [ -f "$REL_DIR/$id/RELEASE" ]; then
      printf '%s\n' "$id"
      return 0
    fi
  done < <(tac "$HISTORY")
  return 0
}
release_by_content() { # выпуск с тем же содержимым (хеш content), если он уже есть
  local id
  for id in $(release_ids); do
    if [ "$(release_get "$id" content)" = "$1" ]; then
      printf '%s\n' "$id"
      return 0
    fi
  done
  return 0
}
list_releases() {
  local cur prev id n=0
  cur=$(current_release)
  prev=$(previous_release)
  for id in $(release_ids | tac); do
    n=$((n + 1))
    if [ "$n" = 1 ]; then say "выпуски staging в $REL_DIR (новые сверху; * — текущий):"; fi
    printf '  %s %s  плагин %s (%s), код show-сервиса %s, коммит %s, создан %s\n' "$([ "$id" = "$cur" ] && echo '*' || echo ' ')" "$id" \
      "$(release_get "$id" plugin)" "$(release_get "$id" plugin_sha256 | cut -c1-12)" "$(release_get "$id" show_sha256 | cut -c1-12)" \
      "$(release_get "$id" commit)" "$(release_get "$id" created)"
  done
  if [ "$n" = 0 ]; then
    say "выпусков нет: в $PREFIX нет staging с выпусками"
  elif [ -n "$prev" ]; then
    say "  --rollback вернёт $prev"
  else
    say "  вернуть некуда: прежнего выпуска нет"
  fi
}
# activate ВЫПУСК ДЕЙСТВИЕ JAR — плагин и его config.yml из выпуска в Paper, current → выпуск, строка в журнале.
# Службы к этому времени остановлены; файлы подменяются переименованием, ссылка — тоже.
activate() {
  local id=$1 action=$2 jar=$3 pl="$PREFIX/paper/plugins"
  if [ "$DRY" = 1 ]; then
    printf '  [dry-run] плагин %s и его config.yml из выпуска %s → %s; %s → releases/%s\n' "$jar" "$id" "$pl" "$CURRENT" "$id"
    return 0
  fi
  [ -f "$REL_DIR/$id/plugin/$jar" ] && [ -f "$REL_DIR/$id/plugin/config.yml" ] || die "выпуск $id неполон: нет plugin/$jar или plugin/config.yml"
  mkdir -p "$pl/MaincraftBridge"
  cp -f "$REL_DIR/$id/plugin/$jar" "$pl/.$jar.new"
  # порт моста — как у установки (метка): выпуск мог быть собран, когда порт был другим
  sed -e "s/^  port: [0-9]*$/  port: $BRIDGE_PORT/" "$REL_DIR/$id/plugin/config.yml" > "$pl/MaincraftBridge/.config.yml.new"
  grep -q "^  port: $BRIDGE_PORT$" "$pl/MaincraftBridge/.config.yml.new" || die "config.yml выпуска $id: нет строки порта моста"
  rm -f -- "${pl:?}"/MaincraftBridge-*.jar
  mv -f "$pl/.$jar.new" "$pl/$jar"
  mv -f "$pl/MaincraftBridge/.config.yml.new" "$pl/MaincraftBridge/config.yml"
  ln -sfn "releases/$id" "$PREFIX/.current.new"
  mv -Tf "$PREFIX/.current.new" "$CURRENT"
  printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$action" "$id" >> "$HISTORY"
  if [ "$SYSTEMD" = 1 ]; then chown "$SVC_USER:$SVC_USER" "$pl/$jar" "$pl/MaincraftBridge/config.yml"; fi
  ok "текущий выпуск: $id ($action)"
}
prune_releases() { # хранить KEEP последних выпусков; текущий и прежний — всегда
  local cur prev id n=0
  cur=$(current_release)
  prev=$(previous_release)
  for id in $(release_ids | tac); do
    n=$((n + 1))
    if [ "$n" -gt "$KEEP" ] && [ "$id" != "$cur" ] && [ "$id" != "$prev" ]; then
      rm -rf -- "${REL_DIR:?}/${id:?}"
      note "старый выпуск $id удалён (хранятся $KEEP последних)"
    fi
  done
}
marker_get() { # marker_get КЛЮЧ — значение из метки установки
  if [ -f "$PREFIX/$MARKER" ]; then sed -n "s/^$1=//p" "$PREFIX/$MARKER" | head -n 1; fi
  return 0
}
# откат и удаление — по тому, как staging установлен: порты, адрес, пользователь и режим служб из метки установки
if [ "$ACTION" != install ] && [ -f "$PREFIX/$MARKER" ]; then
  for kv in mc_port:MC_PORT bridge_port:BRIDGE_PORT http_port:HTTP_PORT http_host:HTTP_HOST user:SVC_USER; do
    v=$(marker_get "${kv%%:*}")
    if [ -n "$v" ]; then printf -v "${kv#*:}" '%s' "$v"; fi
  done
  v=$(marker_get systemd)
  if [ -n "$v" ]; then
    SYSTEMD=$v
  elif [ -f "/etc/systemd/system/$UNIT_PAPER.service" ] && grep -qF "WorkingDirectory=$PREFIX/paper" "/etc/systemd/system/$UNIT_PAPER.service"; then
    SYSTEMD=1
  elif [ -f "$PREFIX/start.sh" ]; then
    SYSTEMD=0
  fi
  [[ "$SYSTEMD" =~ ^[01]$ ]] || bad "метка $PREFIX/$MARKER: systemd=$SYSTEMD (ожидалось 0 или 1)"
fi
if [ "$ACTION" = releases ]; then
  list_releases
  exit 0
fi

# --- запуск, проверка цепочки и боевой сервер после: общие для установки и отката
staging_active() { # службы staging работают: по systemd или по PID из run/
  local n
  if [ "$SYSTEMD" = 1 ]; then
    command -v systemctl >/dev/null 2>&1 || return 1
    if systemctl is-active --quiet "$UNIT_PAPER" || systemctl is-active --quiet "$UNIT_SHOW"; then return 0; fi
    return 1
  fi
  for n in paper show; do
    if [ -f "$PREFIX/run/$n.pid" ] && kill -0 "$(cat "$PREFIX/run/$n.pid")" 2>/dev/null; then return 0; fi
  done
  return 1
}
staging_port_pid() { # PID процесса staging, который держит один из портов staging (пусто — никто)
  local p st pid cwd
  for p in "$MC_PORT" "$BRIDGE_PORT" "$HTTP_PORT"; do
    read -r st pid _ cwd <<< "$(port_info "$p")"
    if [ "$st" = listening ] && [ "$cwd" != "?" ] && inside "$(canon "$cwd")" "$PREFIX"; then
      printf '%s\n' "$pid"
      return 0
    fi
  done
  return 0
}
# остановить staging и дождаться, пока его порты освободятся: файлы под работающим сервером не подменяются
stop_staging() {
  local pid i
  if [ "$SYSTEMD" = 1 ]; then
    run systemctl stop "$UNIT_SHOW" "$UNIT_PAPER"
  elif [ -x "$PREFIX/stop.sh" ]; then
    run "$PREFIX/stop.sh"
  fi
  [ "$DRY" = 1 ] && return 0
  for ((i = 0; i < 15; i++)); do
    pid=$(staging_port_pid)
    [ -n "$pid" ] || return 0
    sleep 1
  done
  die "staging не остановился: порт staging держит PID $pid — остановите его и повторите"
}
wait_for() { # wait_for SECONDS DESCRIPTION CMD...
  local limit=$1 what=$2 i
  shift 2
  for ((i = 0; i < limit; i++)); do
    if "$@" >/dev/null 2>&1; then
      ok "$what (${i} с)"
      return 0
    fi
    sleep 1
  done
  return 1
}
port_open() { [ "$(port_info "$1" | cut -d' ' -f1)" = listening ]; }
chain_ok() {
  node -e 'fetch(process.argv[1]).then((r) => r.json()).then((j) => process.exit(j.upstream === "open" ? 0 : 1)).catch(() => process.exit(1))' "http://127.0.0.1:$HTTP_PORT/api/v1/health"
}
# что ядро и systemd на самом деле применили к запущенным процессам staging
limits_report() {
  local unit name pid ni adj
  if [ "$SYSTEMD" = 1 ]; then
    for unit in "$UNIT_PAPER" "$UNIT_SHOW"; do
      ok "$unit: $(systemctl show "$unit" -p MemoryMax -p MemorySwapMax -p CPUQuotaPerSecUSec -p Nice -p OOMScoreAdjust | tr '\n' ' ')"
    done
    return 0
  fi
  for name in paper show; do
    pid=$(cat "$PREFIX/run/$name.pid" 2>/dev/null) || { warn "$name: нет PID в $PREFIX/run"; continue; }
    ni=$(awk '{ sub(/^.*\) /, ""); print $17 }' "/proc/$pid/stat" 2>/dev/null)
    adj=$(cat "/proc/$pid/oom_score_adj" 2>/dev/null)
    if [ "$ni" = 10 ] && [ "$adj" = 500 ]; then
      ok "$name (PID $pid): nice $ni, oom_score_adj $adj"
    else
      warn "$name (PID $pid): nice ${ni:-?}, oom_score_adj ${adj:-?} — ожидалось 10 и 500"
    fi
  done
}
start_and_check() {
  say "== запуск staging =="
  if [ "$SYSTEMD" = 1 ]; then run systemctl start "$UNIT_PAPER" "$UNIT_SHOW"; else run "$PREFIX/start.sh"; fi
  if [ "$DRY" != 1 ]; then
    wait_for 420 "Paper staging слушает порт $MC_PORT" port_open "$MC_PORT" || die "Paper staging не открыл порт $MC_PORT за 420 с: лог $([ "$SYSTEMD" = 1 ] && echo "journalctl -u $UNIT_PAPER" || echo "$PREFIX/logs/paper.log")"
    wait_for 60 "мост плагина слушает порт $BRIDGE_PORT" port_open "$BRIDGE_PORT" || die "мост плагина не открыл порт $BRIDGE_PORT"
    wait_for 60 "show-сервис связан с мостом: /api/v1/health upstream=open" chain_ok || die "show-сервис не связался с мостом: лог $([ "$SYSTEMD" = 1 ] && echo "journalctl -u $UNIT_SHOW" || echo "$PREFIX/logs/show.log")"
    limits_report
  fi
}
prod_after() {
  PROD_AFTER=$(port_info "$PROD_PORT")
  if [ "$PROD_STATE" = listening ]; then
    if [ "$PROD_AFTER" = "$PROD_BEFORE" ]; then
      ok "боевой сервер цел: порт $PROD_PORT слушает тот же процесс${PROD_PID:+ (PID $PROD_PID)}"
    else
      say "ВНИМАНИЕ: на порту $PROD_PORT было «$PROD_BEFORE», стало «$PROD_AFTER». Staging этот процесс не трогал — проверьте боевой сервер."
      exit 3
    fi
  else
    note "порт $PROD_PORT по-прежнему: $(cut -d' ' -f1 <<< "$PROD_AFTER")"
  fi
}

say "== staging шоу-стека: проверки (ничего не меняется) =="
[ "$DRY" = 1 ] && note "режим --dry-run: только проверки и план"

# --- 0. окружение
[ "$(uname -s)" = Linux ] || die "нужен Linux"
command -v node >/dev/null 2>&1 || die "нужен Node.js 22+ (show-сервис и проверки портов)"
NODE_MAJOR=$(node -e 'console.log(process.versions.node.split(".")[0])')
[ "$NODE_MAJOR" -ge 22 ] && ok "Node.js $(node -v)" || fail "нужен Node.js 22+, сейчас $(node -v)"
if [ "$ACTION" != uninstall ]; then
  if command -v java >/dev/null 2>&1; then
    JAVA_VER=$(java -version 2>&1 | awk -F'"' '/version/ {print $2; exit}')
    JAVA_MAJOR=${JAVA_VER%%.*}
    [[ "$JAVA_MAJOR" =~ ^[0-9]+$ ]] && [ "$JAVA_MAJOR" -ge 21 ] && ok "Java $JAVA_VER" || fail "нужна Java 21+ (Paper 1.21.1), сейчас ${JAVA_VER:-?}"
  else
    fail "нет java: нужна Java 21+ (Paper 1.21.1), например apt install openjdk-21-jre-headless"
  fi
fi
for c in realpath sha256sum df awk tar find xargs tac; do command -v "$c" >/dev/null 2>&1 || fail "нет $c"; done
case "$ACTION" in
  install)
    [ "$EULA" = 1 ] && ok "EULA: согласие владельца (--accept-eula)" || {
      if [ "$DRY" = 1 ]; then warn "для установки нужен --accept-eula (согласие с https://aka.ms/MinecraftEULA)"; else fail "нужен --accept-eula: staging запускает сервер Minecraft (https://aka.ms/MinecraftEULA)"; fi
    } ;;
  rollback)
    # откат запускает тот же сервер, что и установка: согласие владельца записано в метке при установке
    if [ "$(marker_get eula)" = accepted-by-owner ]; then ok "EULA: согласие владельца записано при установке"; else fail "в метке установки нет согласия с EULA: установите заново с --accept-eula"; fi ;;
esac
IS_ROOT=0
[ "$(id -u)" = 0 ] && IS_ROOT=1
if [ "$SYSTEMD" = 1 ]; then
  if ! command -v systemctl >/dev/null 2>&1 || [ ! -d /run/systemd/system ]; then
    fail "systemd не найден$([ "$ACTION" = install ] && echo ": запустите с --no-systemd (start.sh и stop.sh)")"
  elif [ "$IS_ROOT" != 1 ] && [ "$DRY" != 1 ]; then
    fail "службы systemd $([ "$ACTION" = install ] && echo "ставятся от root (sudo) — или --no-systemd" || echo "staging управляются от root (sudo)")"
  else
    ok "systemd: службы $UNIT_PAPER и $UNIT_SHOW"
  fi
else
  note "без systemd: $PREFIX/start.sh и $PREFIX/stop.sh, процессы от $(id -un)"
fi

# --- 1. порты
for p in MC_PORT BRIDGE_PORT HTTP_PORT PROD_PORT; do is_port "${!p}" || bad "$p: порт 1024–65535, получено ${!p}"; done
[ "$MC_PORT" != 25565 ] || bad "--mc-port 25565 запрещён: это порт боевого сервера"
for p in MC_PORT BRIDGE_PORT HTTP_PORT; do [ "${!p}" != "$PROD_PORT" ] || bad "$p совпадает с портом боевого сервера ($PROD_PORT)"; done
[ "$MC_PORT" != "$BRIDGE_PORT" ] && [ "$MC_PORT" != "$HTTP_PORT" ] && [ "$BRIDGE_PORT" != "$HTTP_PORT" ] || bad "порты staging должны различаться"
[[ "$MEMORY" =~ ^[0-9]{1,6}[MG]$ ]] || bad "--memory: например 2G или 1536M"
HEAP_MB=$(( 10#${MEMORY%[MG]} * $([ "${MEMORY: -1}" = G ] && echo 1024 || echo 1) ))
[ "$HEAP_MB" -ge 512 ] || bad "--memory: не меньше 512M (Paper $PAPER_VERSION), получено $MEMORY"
if [ -z "$CPU_QUOTA" ]; then
  CPU_QUOTA=$(( $(nproc 2>/dev/null || echo 2) * 50 ))
  [ "$CPU_QUOTA" -ge 100 ] || CPU_QUOTA=100
fi
[[ "$CPU_QUOTA" =~ ^[0-9]{1,4}$ ]] && [ "$((10#$CPU_QUOTA))" -ge 50 ] && [ "$((10#$CPU_QUOTA))" -le 6400 ] || bad "--cpu-quota: проценты одного ядра, 50–6400, получено $CPU_QUOTA"
CPU_QUOTA=$((10#$CPU_QUOTA))
[[ "$SVC_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || bad "--user: имя пользователя Linux"
[[ -z "$SEED" || "$SEED" =~ ^-?[0-9A-Za-z_]{1,40}$ ]] || bad "--seed: число или слово без пробелов"

PROD_BEFORE=$(port_info "$PROD_PORT")
read -r PROD_STATE PROD_PID _ PROD_CWD <<< "$PROD_BEFORE"
if [ "$PROD_STATE" = listening ]; then
  if [ "$PROD_PID" = "?" ]; then
    ok "боевой сервер: порт $PROD_PORT слушается (процесс не виден без root — проверка по факту прослушивания)"
  else
    ok "боевой сервер: порт $PROD_PORT слушает PID $PROD_PID (каталог ${PROD_CWD}) — его не трогаем"
  fi
else
  warn "порт $PROD_PORT никто не слушает: боевого сервера на этой машине нет или он остановлен"
fi
if [ -z "$PROD_DIR" ] && [ "$PROD_STATE" = listening ] && [ "$PROD_CWD" != "?" ] && [ "$PROD_CWD" != / ]; then
  PROD_DIR="$PROD_CWD"
  note "каталог боевого сервера (по процессу): $PROD_DIR"
fi

STAGING_RUNNING=0
for p in MC_PORT BRIDGE_PORT HTTP_PORT; do
  read -r st pid _ cwd <<< "$(port_info "${!p}")"
  if [ "$st" = free ]; then
    [ "$ACTION" = uninstall ] || ok "порт ${!p} свободен (${p})"
  elif [ "$cwd" != "?" ] && inside "$(canon "$cwd")" "$PREFIX"; then
    note "порт ${!p} занят прежним staging (PID $pid) — будет $([ "$ACTION" = uninstall ] && echo остановлен || echo перезапущен)"
    STAGING_RUNNING=1
  elif [ "$ACTION" = uninstall ]; then
    note "порт ${!p} занят не staging${pid:+ (PID $pid)} — его не трогаем"
  else
    fail "порт ${!p} (${p}) занят другим процессом${pid:+ (PID $pid)} — выберите другой"
  fi
done
if [ "$STAGING_RUNNING" = 0 ] && [ "$ACTION" != install ] && staging_active; then STAGING_RUNNING=1; fi

# --- 2. каталог
case "$PREFIX" in
  / | /bin | /boot | /dev | /etc | /home | /lib | /lib64 | /media | /mnt | /opt | /proc | /root | /run | /sbin | /srv | /sys | /tmp | /usr | /var | /var/lib)
    bad "--prefix $PREFIX: нужен отдельный каталог, например /opt/show-staging" ;;
esac
if [ -n "$PROD_DIR" ]; then
  PROD_DIR=$(canon "$PROD_DIR")
  if inside "$PREFIX" "$PROD_DIR"; then
    fail "staging $PREFIX внутри каталога боевого сервера $PROD_DIR"
  elif inside "$PROD_DIR" "$PREFIX"; then
    fail "каталог боевого сервера $PROD_DIR внутри staging $PREFIX"
  else
    ok "staging $PREFIX не пересекается с боевым $PROD_DIR"
  fi
else
  warn "каталог боевого сервера не определён: укажите --prod-dir, чтобы проверить, что staging не внутри него"
fi
if [ "$ACTION" != install ]; then
  if [ -f "$PREFIX/$MARKER" ]; then
    ok "$PREFIX — staging ($([ "$SYSTEMD" = 1 ] && echo "службы systemd" || echo "без systemd"), порты $MC_PORT, $BRIDGE_PORT, $HTTP_PORT)"
  else
    fail "в $PREFIX нет staging (нет $MARKER): $([ "$ACTION" = rollback ] && echo "откатывать" || echo "убирать") нечего"
  fi
elif [ -e "$PREFIX" ] && [ ! -d "$PREFIX" ]; then
  fail "$PREFIX существует и это не каталог"
elif [ -d "$PREFIX" ] && [ -n "$(ls -A "$PREFIX" 2>/dev/null)" ] && [ ! -f "$PREFIX/$MARKER" ]; then
  fail "$PREFIX не пуст и это не staging (нет $MARKER): чужой каталог не перезаписываем"
elif [ -f "$PREFIX/$MARKER" ]; then
  note "$PREFIX — прежний staging: обновление (мир и секреты сохраняются, прежний выпуск остаётся для --rollback)"
else
  ok "каталог $PREFIX будет создан"
fi
if [ "$ACTION" = install ]; then
PARENT="$PREFIX"
while [ ! -d "$PARENT" ]; do PARENT=$(dirname "$PARENT"); done
FREE_KB=$(df -Pk "$PARENT" | awk 'NR==2 {print $4}')
[ "${FREE_KB:-0}" -ge $((2 * 1024 * 1024)) ] && ok "свободно $((FREE_KB / 1024 / 1024)) ГБ на $(df -P "$PARENT" | awk 'NR==2 {print $6}')" || fail "нужно ≥ 2 ГБ свободного места под $PARENT, есть $((${FREE_KB:-0} / 1024)) МБ"
AVAIL_KB=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
# Paper: куча плюс память JVM вне кучи (метаданные классов, код, буферы сети, стеки потоков): с -Xmx1G сразу после
# старта RSS ≈ 1,5 ГБ, под нагрузкой больше — потолок с запасом не меньше 1 ГБ сверх кучи; show-сервис — 512 МБ
PAPER_MAX_MB=$(( HEAP_MB + (HEAP_MB / 2 > 1024 ? HEAP_MB / 2 : 1024) ))
SHOW_MAX_MB=512
NEED_MB=$(( HEAP_MB + 768 + 256 ))
XMS_MB=$(( HEAP_MB < 1024 ? HEAP_MB : 1024 ))
if [ $((AVAIL_KB / 1024)) -ge "$NEED_MB" ]; then
  ok "память: доступно $((AVAIL_KB / 1024)) МБ, staging нужно ≈ $NEED_MB МБ (Paper -Xmx$MEMORY с JVM и show-сервис)"
elif [ "$ALLOW_LOW_MEM" = 1 ]; then
  warn "память: доступно $((AVAIL_KB / 1024)) МБ, staging нужно ≈ $NEED_MB МБ — ставим по --allow-low-memory; под systemd staging упрётся в свой потолок, а не в боевой сервер"
else
  fail "память: доступно $((AVAIL_KB / 1024)) МБ, staging нужно ≈ $NEED_MB МБ — боевой сервер может пострадать; уменьшите --memory (не меньше 512M) или поставьте с --allow-low-memory"
fi
if [ "$SYSTEMD" = 1 ]; then
  ok "ресурсы staging: Paper ≤ ${PAPER_MAX_MB} МБ и ≤ ${CPU_QUOTA}% CPU, show-сервис ≤ ${SHOW_MAX_MB} МБ и ≤ 50% CPU; nice 10, вес CPU и диска 50, без свопа, OOMScoreAdjust=500"
else
  ok "ресурсы staging: nice 10, ionice best-effort 7, oom_score_adj 500; потолок памяти — куча -Xmx$MEMORY (без systemd cgroup-лимитов нет)"
fi
fi # install: диск, память, ресурсы

# --- 3. файлы
CACHE_PAPER="$ROOT/server-pack/.cache/paper-$PAPER_VERSION-$PAPER_BUILD/$PAPER_NAME"
paper_ok() { [ -f "$1" ] && [ "$(sha256sum "$1" | awk '{print $1}')" = "$PAPER_SHA256" ]; }
if [ "$ACTION" = install ]; then
if [ -n "$PLUGIN_JAR" ]; then
  [ -f "$PLUGIN_JAR" ] || fail "--plugin-jar: нет файла $PLUGIN_JAR"
elif PLUGIN_STATE=$("$ROOT/scripts/build-plugin.sh" --check); then
  PLUGIN_JAR=$PLUGIN_STATE
elif [ "$BUILD" = 0 ]; then
  fail "$PLUGIN_STATE: соберите плагин (scripts/build-plugin.sh) или передайте --plugin-jar"
else
  # jar нет или он собран не из текущих исходников: соберём сами, от владельца рабочей копии
  BUILD_PLUGIN=1
  BUILD_AS=$(stat -c %U "$ROOT/server-pack/paper-plugin")
  if ! command -v javac > /dev/null 2>&1; then
    fail "$PLUGIN_STATE, а для сборки нужен JDK 21 (javac): apt install openjdk-21-jdk-headless — или --plugin-jar"
  elif [ "$(id -un)" != "$BUILD_AS" ] && { [ "$IS_ROOT" != 1 ] || ! command -v runuser > /dev/null 2>&1; }; then
    fail "$PLUGIN_STATE, а рабочая копия принадлежит $BUILD_AS: соберите плагин от него (scripts/build-plugin.sh) или --plugin-jar"
  else
    note "$PLUGIN_STATE — плагин будет собран: scripts/build-plugin.sh от $BUILD_AS (тесты JUnit, Paper — из той же сборки)"
  fi
fi
[ -n "$PLUGIN_JAR" ] && [ -f "$PLUGIN_JAR" ] && ok "плагин: $(basename "$PLUGIN_JAR")"
if [ -n "$PAPER_JAR" ]; then
  if [ ! -f "$PAPER_JAR" ]; then
    fail "--paper-jar: нет файла $PAPER_JAR"
  elif [ "$(sha256sum "$PAPER_JAR" | awk '{print $1}')" != "$PAPER_SHA256" ]; then
    fail "--paper-jar: SHA-256 не совпадает с Paper $PAPER_VERSION-$PAPER_BUILD"
  else
    ok "Paper $PAPER_VERSION-$PAPER_BUILD: $PAPER_JAR (SHA-256 сверен)"
  fi
elif paper_ok "$PREFIX/paper/$PAPER_NAME"; then
  ok "Paper $PAPER_VERSION-$PAPER_BUILD уже в staging"
elif paper_ok "$CACHE_PAPER"; then
  PAPER_JAR=$CACHE_PAPER
  ok "Paper $PAPER_VERSION-$PAPER_BUILD: кеш сборки плагина server-pack/.cache (SHA-256 сверен)"
elif [ "$BUILD_PLUGIN" = 1 ]; then
  note "Paper $PAPER_VERSION-$PAPER_BUILD скачает сборка плагина (fetch-paper.mjs, SHA-256 сверяется)"
else
  command -v curl >/dev/null 2>&1 && note "Paper $PAPER_VERSION-$PAPER_BUILD будет скачан с fill-data.papermc.io (SHA-256 сверяется)" || fail "нет curl для скачивания Paper: --paper-jar FILE"
fi
[ -f "$ROOT/server-pack/paper-plugin/src/main/resources/config.yml" ] || fail "нет конфига плагина в репозитории"
[ -f "$ROOT/scripts/show-service.mjs" ] || fail "нет scripts/show-service.mjs"
fi # install: файлы
if [ "$ACTION" = rollback ]; then
  CUR_ID=$(current_release)
  PREV_ID=$(previous_release)
  if [ -z "$PREV_ID" ]; then
    fail "вернуть некуда: в $REL_DIR нет прежнего выпуска (--releases — список)"
  else
    ok "откат: ${CUR_ID:-?} → $PREV_ID (плагин $(release_get "$PREV_ID" plugin), коммит $(release_get "$PREV_ID" commit))"
  fi
fi

if [ "$FAILS" -gt 0 ]; then
  say "проверки не пройдены: $FAILS — ничего не изменено"
  exit 1
fi
[ "$ACTION" = install ] && [ "$DRY" = 1 ] && [ "$EULA" != 1 ] && { say "== план не показан: нужен --accept-eula =="; exit 0; }

# --- откат: службы стоят, выпуск подменён, запуск — если staging работал или задан --start
if [ "$ACTION" = rollback ]; then
  say "== откат staging: ${CUR_ID:-?} → $PREV_ID =="
  RESTART=$STAGING_RUNNING
  if [ "$START" = 1 ]; then RESTART=1; fi
  if [ "$STAGING_RUNNING" = 1 ]; then stop_staging; fi
  activate "$PREV_ID" rollback "$(release_get "$PREV_ID" plugin)"
  if [ "$RESTART" = 1 ]; then
    start_and_check
  else
    note "staging не был запущен: запуск — --start или $([ "$SYSTEMD" = 1 ] && echo "systemctl start $UNIT_PAPER $UNIT_SHOW" || echo "$PREFIX/start.sh")"
  fi
  prod_after
  say "== откат готов$([ "$DRY" = 1 ] && echo " (dry-run: ничего не изменено)"): текущий выпуск $PREV_ID; повторный --rollback вернёт ${CUR_ID:-?} =="
  exit 0
fi

# --- удаление: службы и их юниты, выпуски, Paper; без --purge мир, настройки, секреты и состояние остаются
if [ "$ACTION" = uninstall ]; then
  say "== удаление staging из $PREFIX$([ "$PURGE" = 1 ] && echo " вместе с миром (--purge)") =="
  if [ "$STAGING_RUNNING" = 1 ]; then stop_staging; fi
  if [ "$SYSTEMD" = 1 ]; then
    for u in "$UNIT_SHOW" "$UNIT_PAPER"; do
      f="/etc/systemd/system/$u.service"
      [ -f "$f" ] || continue
      # юниты с фиксированными именами: убираем только те, что смотрят в этот каталог
      if ! grep -qF "WorkingDirectory=$PREFIX/" "$f"; then
        warn "$f — от другого каталога staging, не трогаем"
        continue
      fi
      run systemctl disable --now "$u.service" || warn "$u: systemctl disable --now вернул ошибку"
      run rm -f "$f"
    done
    run systemctl daemon-reload
    run systemctl reset-failed "$UNIT_PAPER.service" "$UNIT_SHOW.service" 2>/dev/null || true
  fi
  if [ "$PURGE" = 1 ]; then
    run rm -rf --one-file-system -- "${PREFIX:?}"
    # пользователь служб — только если его создал этот скрипт: его домашний каталог — каталог staging
    if [ "$SYSTEMD" = 1 ] && id "$SVC_USER" >/dev/null 2>&1 && [ "$(getent passwd "$SVC_USER" | cut -d: -f6)" = "$PREFIX" ]; then
      run userdel "$SVC_USER" || warn "userdel $SVC_USER не удался: уберите пользователя служб вручную"
    fi
  else
    for x in "$REL_DIR" "$CURRENT" "$PREFIX/show" "$PREFIX/start.sh" "$PREFIX/stop.sh" "$PREFIX/run" "$PREFIX/paper/$PAPER_NAME" "$PREFIX/paper/libraries" "$PREFIX/paper/versions" "$PREFIX/paper/cache" "$PREFIX/paper/plugins/.paper-remapped"; do
      if [ -e "$x" ] || [ -L "$x" ]; then run rm -rf --one-file-system -- "${x:?}"; fi
    done
    if [ "$DRY" = 1 ]; then
      note "[dry-run] удалить $PREFIX/paper/plugins/MaincraftBridge-*.jar, отметить удаление в $PREFIX/$MARKER"
    else
      rm -f -- "${PREFIX:?}"/paper/plugins/MaincraftBridge-*.jar
      printf 'uninstalled=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$PREFIX/$MARKER"
    fi
  fi
  prod_after
  say "== staging убран$([ "$DRY" = 1 ] && echo " (dry-run: ничего не изменено)") =="
  if [ "$PURGE" = 1 ]; then
    say "  каталог $PREFIX удалён целиком"
  else
    say "  в $PREFIX остались мир и настройки сервера (paper/), секреты (paper.env, show.env), отзыв токенов, state/ и логи:"
    say "  повторная установка их подхватит; удалить и их — --uninstall --purge"
  fi
  exit 0
fi

# --- 4. сборка плагина (до любых изменений в staging) и установка
if [ "$BUILD_PLUGIN" = 1 ]; then
  say "== сборка плагина из исходников =="
  if [ "$DRY" = 1 ]; then
    note "[dry-run] scripts/build-plugin.sh от $BUILD_AS"
    PLUGIN_JAR="$ROOT/server-pack/paper-plugin/build/libs/MaincraftBridge-$(sed -n 's/^version = "\(.*\)"$/\1/p' "$ROOT/server-pack/paper-plugin/build.gradle.kts" | head -n 1).jar"
  else
    if [ "$(id -un)" = "$BUILD_AS" ]; then
      "$ROOT/scripts/build-plugin.sh"
    else
      # от владельца рабочей копии: build/, .gradle и кеш Paper остаются его, а не root
      runuser -u "$BUILD_AS" -- env "PATH=$PATH" "$ROOT/scripts/build-plugin.sh"
    fi
    PLUGIN_JAR=$("$ROOT/scripts/build-plugin.sh" --check) || die "после сборки плагин не свежий: $PLUGIN_JAR"
    ok "плагин собран: $(basename "$PLUGIN_JAR")"
  fi
  if [ -z "$PAPER_JAR" ] && ! paper_ok "$PREFIX/paper/$PAPER_NAME" && paper_ok "$CACHE_PAPER"; then PAPER_JAR=$CACHE_PAPER; fi
fi
say "== установка в $PREFIX =="
WAS_INSTALLED=0
if [ -f "$PREFIX/$MARKER" ]; then WAS_INSTALLED=1; fi
OLD_INSTALLED=$(marker_get installed)
NODE_BIN=$(command -v node)
JAVA_BIN=$(command -v java)
if [ "$SYSTEMD" = 1 ]; then
  if ! id "$SVC_USER" >/dev/null 2>&1; then
    run useradd --system --user-group --home-dir "$PREFIX" --no-create-home --shell /usr/sbin/nologin "$SVC_USER"
  fi
fi
if [ "$STAGING_RUNNING" = 1 ]; then stop_staging; fi
run mkdir -p "$PREFIX/paper/plugins/MaincraftBridge" "$PREFIX/paper/plugins/bStats" "$REL_DIR" "$PREFIX/logs" "$PREFIX/run" "$PREFIX/state"
put "$PREFIX/$MARKER" 644 <<EOF
# каталог staging шоу-стека (scripts/deploy-staging-linux.sh); боевой сервер — отдельно, порт $PROD_PORT
installed=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mc_port=$MC_PORT
bridge_port=$BRIDGE_PORT
http_port=$HTTP_PORT
http_host=$HTTP_HOST
systemd=$SYSTEMD
user=$SVC_USER
eula=accepted-by-owner
EOF

# Paper
if [ -n "$PAPER_JAR" ]; then
  run cp -f "$PAPER_JAR" "$PREFIX/paper/$PAPER_NAME"
elif ! { [ -f "$PREFIX/paper/$PAPER_NAME" ] && [ "$(sha256sum "$PREFIX/paper/$PAPER_NAME" | awk '{print $1}')" = "$PAPER_SHA256" ]; }; then
  run curl -fsSL --retry 3 -A "maincraft-staging/1.0" -o "$PREFIX/paper/$PAPER_NAME.part" "$PAPER_URL"
  if [ "$DRY" != 1 ]; then
    [ "$(sha256sum "$PREFIX/paper/$PAPER_NAME.part" | awk '{print $1}')" = "$PAPER_SHA256" ] || { rm -f "$PREFIX/paper/$PAPER_NAME.part"; die "SHA-256 скачанного Paper не совпал"; }
  fi
  run mv -f "$PREFIX/paper/$PAPER_NAME.part" "$PREFIX/paper/$PAPER_NAME"
fi

MC_IP=127.0.0.1
ONLINE=false
WHITELIST=false
if [ "$PUBLIC" = 1 ]; then
  MC_IP=""
  ONLINE=true
  WHITELIST=true
fi
put "$PREFIX/paper/server.properties" 644 <<EOF
# staging (scripts/deploy-staging-linux.sh): свой порт и свой мир; боевой сервер — порт $PROD_PORT, не здесь
server-ip=$MC_IP
server-port=$MC_PORT
online-mode=$ONLINE
white-list=$WHITELIST
enforce-whitelist=$WHITELIST
level-name=world-staging
level-seed=$SEED
motd=maincraft staging
max-players=5
difficulty=normal
gamemode=survival
spawn-protection=0
view-distance=8
simulation-distance=6
enable-rcon=false
enable-query=false
enforce-secure-profile=false
EOF
put "$PREFIX/paper/plugins/bStats/config.yml" 644 <<'EOF'
enabled: false
logFailedRequests: false
EOF
PLUGIN_CFG=$(sed -e "s/^  port: [0-9]*$/  port: $BRIDGE_PORT/" -e 's/^  host: .*$/  host: 127.0.0.1/' -e 's/^mode: .*$/mode: clean/' "$ROOT/server-pack/paper-plugin/src/main/resources/config.yml")
grep -q "^  port: $BRIDGE_PORT$" <<< "$PLUGIN_CFG" || die "не удалось задать порт моста в config.yml плагина"

# Выпуск: jar плагина, его config.yml и код show-сервиса — модули без тестов и зависимостей (только Node) и три
# скрипта. Имя выпуска — время UTC и хеш содержимого: тот же код повторно выпуском не становится.
show_files() { # файлы кода show-сервиса относительно корня репозитория, по порядку
  (cd "$ROOT" && find modules \( -name node_modules -o -name '.*' -o -path 'modules/*/test' \) -prune -o -type f -print | LC_ALL=C sort)
  printf '%s\n' scripts/show-service.mjs scripts/bridge-token.mjs scripts/bench/linux-overlay.mjs
}
tree_sha() { # tree_sha КАТАЛОГ — хеш файлов show_files (имена и содержимое) в каталоге
  show_files | (cd "$1" && xargs -d '\n' sha256sum) | sha256sum | cut -d' ' -f1
}
PLUGIN_BASE=$(basename "$PLUGIN_JAR")
SHOW_SHA=$(tree_sha "$ROOT")
if [ "$BUILD_PLUGIN" = 1 ] && [ "$DRY" = 1 ]; then
  PLUGIN_SHA=planned # jar соберётся заново: каким будет выпуск, до сборки не известно
else
  PLUGIN_SHA=$(sha256sum "$PLUGIN_JAR" | cut -d' ' -f1)
fi
CFG_SHA=$(printf '%s\n' "$PLUGIN_CFG" | sha256sum | cut -d' ' -f1)
CONTENT=$(printf '%s %s %s %s\n' "$SHOW_SHA" "$PLUGIN_BASE" "$PLUGIN_SHA" "$CFG_SHA" | sha256sum | cut -c1-12)
make_release() { # make_release ВЫПУСК — собрать во временном каталоге, сверить копию, переименовать на место
  local id=$1 tmp="$REL_DIR/.new.$$" commit
  rm -rf -- "${tmp:?}"
  mkdir -p "$tmp/plugin" "$tmp/show"
  cp -f "$PLUGIN_JAR" "$tmp/plugin/$PLUGIN_BASE"
  printf '%s\n' "$PLUGIN_CFG" > "$tmp/plugin/config.yml"
  (cd "$ROOT" && show_files | tar -cf - --no-recursion -T -) | tar -C "$tmp/show" -xf -
  [ -f "$tmp/show/modules/show-service/src/index.js" ] || die "копия кода show-сервиса неполна: нет modules/show-service/src/index.js"
  [ "$(tree_sha "$tmp/show")" = "$SHOW_SHA" ] || die "копия кода show-сервиса не совпала с репозиторием (SHA-256)"
  [ "$(sha256sum "$tmp/plugin/$PLUGIN_BASE" | cut -d' ' -f1)" = "$PLUGIN_SHA" ] || die "копия плагина не совпала (SHA-256)"
  commit=$(git -C "$ROOT" -c safe.directory="$ROOT" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)
  if [ "$commit" != unknown ] && [ -n "$(git -C "$ROOT" -c safe.directory="$ROOT" status --porcelain -- modules scripts 2>/dev/null)" ]; then commit="$commit-dirty"; fi
  cat > "$tmp/RELEASE" <<EOF
id=$id
created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
commit=$commit
plugin=$PLUGIN_BASE
plugin_sha256=$PLUGIN_SHA
show_sha256=$SHOW_SHA
content=$CONTENT
EOF
  mv -T "$tmp" "$REL_DIR/$id"
}

# установка прежней версией скрипта (код в $PREFIX/show, без выпусков) становится выпуском: к ней вернёт --rollback
if [ "$WAS_INSTALLED" = 1 ] && [ ! -L "$CURRENT" ] && [ -d "$PREFIX/show/modules" ]; then
  LEG_T=$(tr -d ':-' <<< "$OLD_INSTALLED")
  [[ "$LEG_T" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || LEG_T=00000000T000000Z
  LEG_ID="$LEG_T-legacy"
  shopt -s nullglob
  legjars=("$PREFIX"/paper/plugins/MaincraftBridge-*.jar)
  shopt -u nullglob
  if [ "${#legjars[@]}" = 1 ] && [ -f "$PREFIX/paper/plugins/MaincraftBridge/config.yml" ]; then
    if [ "$DRY" = 1 ]; then
      note "[dry-run] прежняя установка без выпусков: $PREFIX/show, $(basename "${legjars[0]}") и его config.yml → releases/$LEG_ID (к ней вернёт --rollback)"
    else
      rm -rf -- "${REL_DIR:?}/${LEG_ID:?}"
      mkdir -p "$REL_DIR/$LEG_ID/plugin"
      cp -f "${legjars[0]}" "$PREFIX/paper/plugins/MaincraftBridge/config.yml" "$REL_DIR/$LEG_ID/plugin/"
      mv -T "$PREFIX/show" "$REL_DIR/$LEG_ID/show"
      printf 'id=%s\ncreated=%s\ncommit=unknown\nplugin=%s\nplugin_sha256=%s\nshow_sha256=unknown\ncontent=legacy\n' "$LEG_ID" "${OLD_INSTALLED:-unknown}" \
        "$(basename "${legjars[0]}")" "$(sha256sum "${legjars[0]}" | cut -d' ' -f1)" > "$REL_DIR/$LEG_ID/RELEASE"
      printf '%s legacy %s\n' "${OLD_INSTALLED:-unknown}" "$LEG_ID" >> "$HISTORY"
      note "прежняя установка без выпусков сохранена как выпуск $LEG_ID (к ней вернёт --rollback)"
    fi
  else
    run rm -rf -- "${PREFIX:?}/show"
    note "прежний код $PREFIX/show без плагина рядом убран: вернуться к нему нельзя"
  fi
fi
CUR_ID=$(current_release)
REL_ID=$(release_by_content "$CONTENT")
if [ -n "$REL_ID" ] && [ "$REL_ID" = "$CUR_ID" ]; then
  REL_ACTION=reinstall
  note "код тот же, что в текущем выпуске $REL_ID: новый выпуск не нужен, плагин и конфиг ставятся заново"
elif [ -n "$REL_ID" ]; then
  REL_ACTION=update
  note "код тот же, что в выпуске $REL_ID: он и станет текущим"
else
  # выпуски упорядочены по времени в имени: двух выпусков в одну секунду не бывает
  REL_T=$(date -u +%Y%m%dT%H%M%SZ)
  while [ "$DRY" != 1 ] && compgen -G "$REL_DIR/$REL_T-*" > /dev/null; do
    sleep 1
    REL_T=$(date -u +%Y%m%dT%H%M%SZ)
  done
  REL_ID="$REL_T-$CONTENT"
  REL_ACTION=$([ "$WAS_INSTALLED" = 1 ] && echo update || echo install)
  if [ "$DRY" = 1 ]; then
    note "[dry-run] выпуск $REL_ID → $REL_DIR/$REL_ID: plugin/$PLUGIN_BASE, plugin/config.yml, show/ — modules/ (без test/ и node_modules/), scripts/show-service.mjs, scripts/bridge-token.mjs, scripts/bench/linux-overlay.mjs; RELEASE"
    put "$REL_DIR/$REL_ID/plugin/config.yml" 644 <<< "$PLUGIN_CFG"
  else
    rm -rf -- "${REL_DIR:?}"/.new.*
    make_release "$REL_ID"
    ok "выпуск $REL_ID собран: плагин $PLUGIN_BASE, код show-сервиса $(cut -c1-12 <<< "$SHOW_SHA") (копии сверены по SHA-256)"
  fi
fi

# секреты: новые при первой установке, прежние при обновлении; в вывод не попадают
old_secret() { [ -f "$PREFIX/show.env" ] && sed -n "s/^$1=//p" "$PREFIX/show.env" | head -n 1 || true; }
BRIDGE_SECRET=$(old_secret MAINCRAFT_BRIDGE_SECRET)
API_SECRET=$(old_secret SHOW_API_SECRET)
[ -n "$BRIDGE_SECRET" ] || BRIDGE_SECRET=$(node "$ROOT/scripts/bridge-token.mjs" --gen-secret)
[ -n "$API_SECRET" ] || API_SECRET=$(node "$ROOT/scripts/bridge-token.mjs" --gen-secret)
# Свои строки владельца в paper.env и show.env (флаги донатов плагина MAINCRAFT_DONATIONS_*, донаты и DonationAlerts
# сервиса, Директор — modules/show-service/.env.example) при обновлении сохраняются как есть: скрипт управляет только
# своими ключами. Значения в вывод не попадают.
keep_lines() { # keep_lines FILE 'KEY1|KEY2' — строки файла без управляемых ключей и заголовков скрипта
  [ -f "$1" ] || return 0
  grep -vE "^($2)=|^# (show-сервис staging|Paper staging|состояние между перезапусками)|^# — свои настройки" "$1" || true
}
# Состояние show-сервиса между перезапусками: журнал донатов (ключи повторов вебхука, незакрытые донаты), стоп-лист и
# журнал модерации. По умолчанию — в $PREFIX/state; путь владельца (и пустое значение — «только в памяти») сохраняется.
old_or() { # old_or KEY DEFAULT
  if [ -f "$PREFIX/show.env" ] && grep -qE "^$1=" "$PREFIX/show.env"; then old_secret "$1"; else printf '%s' "$2"; fi
}
LEDGER_FILE=$(old_or SHOW_DONATIONS_LEDGER_FILE "$PREFIX/state/donations-ledger.jsonl")
BLOCKLIST_FILE=$(old_or SHOW_MODERATION_BLOCKLIST_FILE "$PREFIX/state/moderation-blocklist.json")
MOD_JOURNAL_FILE=$(old_or SHOW_MODERATION_JOURNAL_FILE "$PREFIX/state/moderation-journal.jsonl")
ok "состояние между перезапусками: журнал донатов ${LEDGER_FILE:-(только в памяти)}, стоп-лист ${BLOCKLIST_FILE:-(только в памяти)}, журнал модерации ${MOD_JOURNAL_FILE:-(нет)}"
kept() { # kept ИМЯ_ФАЙЛА "строки"
  local n
  n=$(printf '%s\n' "$2" | grep -cE '^[A-Z_][A-Z0-9_]*=' || true)
  if [ "${n:-0}" -gt 0 ]; then note "$1: свои ключи сохранены ($n)"; fi
}
PAPER_KEEP=$(keep_lines "$PREFIX/paper.env" 'MAINCRAFT_BRIDGE_SECRET')
SHOW_KEEP=$(keep_lines "$PREFIX/show.env" 'SHOW_API_SECRET|MAINCRAFT_BRIDGE_SECRET|SHOW_BRIDGE_URL|SHOW_HTTP_HOST|SHOW_HTTP_PORT|SHOW_REVOKED_TOKENS_FILE|SHOW_DONATIONS_LEDGER_FILE|SHOW_MODERATION_BLOCKLIST_FILE|SHOW_MODERATION_JOURNAL_FILE')
kept paper.env "$PAPER_KEEP"
kept show.env "$SHOW_KEEP"
put_secret "$PREFIX/paper.env" <<EOF
# Paper staging: окружение процесса сервера; секреты — только здесь, права 600
MAINCRAFT_BRIDGE_SECRET=$BRIDGE_SECRET
# — свои настройки (MAINCRAFT_DONATIONS_TRIGGER_GAMEPLAY, MAINCRAFT_DONATIONS_SHOW_TEXT_IN_WORLD, MAINCRAFT_STREAMER…) ниже: обновление их не трогает
$PAPER_KEEP
EOF
put_secret "$PREFIX/show.env" <<EOF
# show-сервис staging (docs/WEB_API.md); секреты — только здесь, права 600
SHOW_API_SECRET=$API_SECRET
MAINCRAFT_BRIDGE_SECRET=$BRIDGE_SECRET
SHOW_BRIDGE_URL=ws://127.0.0.1:$BRIDGE_PORT/bridge
SHOW_HTTP_HOST=$HTTP_HOST
SHOW_HTTP_PORT=$HTTP_PORT
SHOW_REVOKED_TOKENS_FILE=$PREFIX/revoked-tokens
# состояние между перезапусками (свой путь здесь или пусто — «только в памяти» — обновление сохраняет)
SHOW_DONATIONS_LEDGER_FILE=$LEDGER_FILE
SHOW_MODERATION_BLOCKLIST_FILE=$BLOCKLIST_FILE
SHOW_MODERATION_JOURNAL_FILE=$MOD_JOURNAL_FILE
# — свои настройки (донаты, DonationAlerts, Директор) ниже: обновление их не трогает
$SHOW_KEEP
EOF
unset BRIDGE_SECRET API_SECRET SHOW_KEEP PAPER_KEEP LEDGER_FILE BLOCKLIST_FILE MOD_JOURNAL_FILE
# файл отзыва токенов: создаётся один раз, обновление его не трогает
if [ ! -f "$PREFIX/revoked-tokens" ]; then
  put "$PREFIX/revoked-tokens" 644 <<EOF
# Отозванные токены show-сервиса: номер токена (jti) по одному в строке, после # — комментарий.
# Сервис перечитывает файл сам и сразу закрывает соединения с этими токенами. Номер печатает bridge-token.mjs.
EOF
fi

JAVA_ARGS="-Xms${XMS_MB}M -Xmx$MEMORY -Dcom.mojang.eula.agree=true -DIReallyKnowWhatIAmDoingISwear=true -Dstdout.encoding=UTF-8 -jar $PAPER_NAME --nogui"
if [ "$SYSTEMD" = 1 ]; then
  put "/etc/systemd/system/$UNIT_PAPER.service" 644 <<EOF
# staging (scripts/deploy-staging-linux.sh): Paper $PAPER_VERSION-$PAPER_BUILD на порту $MC_PORT, мост $BRIDGE_PORT
[Unit]
Description=maincraft staging: Paper $PAPER_VERSION (порт $MC_PORT)
After=network-online.target
Wants=network-online.target
# не больше трёх запусков за 10 минут: падающий staging не грузит машину боевого сервера
StartLimitIntervalSec=600
StartLimitBurst=3

[Service]
User=$SVC_USER
Group=$SVC_USER
WorkingDirectory=$PREFIX/paper
EnvironmentFile=$PREFIX/paper.env
# -Dcom.mojang.eula.agree=true: владелец согласился с Minecraft EULA при установке (--accept-eula)
ExecStart=$JAVA_BIN $JAVA_ARGS
Restart=on-failure
RestartSec=15
TimeoutStopSec=120
# staging уступает боевому серверу: потолки памяти и CPU, половинный вес CPU и диска, первым под OOM
MemoryMax=${PAPER_MAX_MB}M
MemorySwapMax=0
CPUQuota=${CPU_QUOTA}%
CPUWeight=50
IOWeight=50
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
OOMScoreAdjust=500
TasksMax=1024
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$PREFIX

[Install]
WantedBy=multi-user.target
EOF
  put "/etc/systemd/system/$UNIT_SHOW.service" 644 <<EOF
# staging (scripts/deploy-staging-linux.sh): show-сервис — оверлей OBS, REST и WS на $HTTP_HOST:$HTTP_PORT
[Unit]
Description=maincraft staging: show-сервис (порт $HTTP_PORT)
After=network-online.target $UNIT_PAPER.service
Wants=network-online.target
StartLimitIntervalSec=600
StartLimitBurst=5

[Service]
User=$SVC_USER
Group=$SVC_USER
# код — из действующего выпуска: $PREFIX/current → releases/<выпуск> (--rollback подменяет ссылку)
WorkingDirectory=$PREFIX/current/show
ExecStart=$NODE_BIN $PREFIX/current/show/scripts/show-service.mjs --env $PREFIX/show.env
Restart=on-failure
RestartSec=5
MemoryMax=${SHOW_MAX_MB}M
MemorySwapMax=0
CPUQuota=50%
CPUWeight=50
IOWeight=50
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
OOMScoreAdjust=500
TasksMax=256
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$PREFIX

[Install]
WantedBy=multi-user.target
EOF
else
  # без systemd нет cgroup-потолков: staging уступает боевому серверу приоритетом CPU и диска и первым идёт под OOM
  LOWER="nice -n 10"
  command -v ionice >/dev/null 2>&1 && LOWER="$LOWER $(command -v ionice) -t -c 2 -n 7"
  put "$PREFIX/start.sh" 755 <<EOF
#!/usr/bin/env bash
# staging без systemd (scripts/deploy-staging-linux.sh): Paper $PAPER_VERSION на $MC_PORT и show-сервис на $HTTP_PORT
set -euo pipefail
P="\$(cd "\$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
alive() { [ -f "\$P/run/\$1.pid" ] && kill -0 "\$(cat "\$P/run/\$1.pid")" 2>/dev/null; }
# staging уступает боевому серверу: nice 10, ввод-вывод best-effort 7, при нехватке памяти ядро снимает его первым
lower() { echo 500 > /proc/self/oom_score_adj 2>/dev/null || true; }
if alive paper; then echo "paper уже запущен (PID \$(cat "\$P/run/paper.pid"))"; else
  # -Dcom.mojang.eula.agree=true: владелец согласился с Minecraft EULA при установке (--accept-eula)
  (cd "\$P/paper" && set -a && . "\$P/paper.env" && set +a && lower && exec $LOWER nohup $JAVA_BIN $JAVA_ARGS >> "\$P/logs/paper.log" 2>&1 < /dev/null) &
  echo \$! > "\$P/run/paper.pid"
  echo "paper: PID \$(cat "\$P/run/paper.pid"), лог \$P/logs/paper.log"
fi
if alive show; then echo "show уже запущен (PID \$(cat "\$P/run/show.pid"))"; else
  (cd "\$P/current/show" && lower && exec $LOWER nohup $NODE_BIN "\$P/current/show/scripts/show-service.mjs" --env "\$P/show.env" >> "\$P/logs/show.log" 2>&1 < /dev/null) &
  echo \$! > "\$P/run/show.pid"
  echo "show: PID \$(cat "\$P/run/show.pid"), лог \$P/logs/show.log"
fi
EOF
  put "$PREFIX/stop.sh" 755 <<'EOF'
#!/usr/bin/env bash
# staging без systemd: штатная остановка (Paper сохраняет мир по SIGTERM), только свои PID из run/
set -uo pipefail
P="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
for name in show paper; do
  f="$P/run/$name.pid"
  [ -f "$f" ] || continue
  pid=$(cat "$f")
  if kill -0 "$pid" 2>/dev/null && [ "$(readlink -f "/proc/$pid/cwd")" != "" ] && case "$(readlink -f "/proc/$pid/cwd")/" in "$P"/*) true ;; *) false ;; esac; then
    kill -TERM "$pid"
    for _ in $(seq 1 120); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    kill -0 "$pid" 2>/dev/null && echo "$name: PID $pid не остановился за 120 с" || echo "$name: остановлен"
  fi
  rm -f "$f"
done
EOF
fi
activate "$REL_ID" "$REL_ACTION" "$PLUGIN_BASE"
if [ "$DRY" != 1 ]; then prune_releases; fi
if [ "$SYSTEMD" = 1 ]; then
  run chown -R "$SVC_USER:$SVC_USER" "$PREFIX"
  run systemctl daemon-reload
  run systemctl enable "$UNIT_PAPER" "$UNIT_SHOW"
fi

# --- 5. запуск и проверка цепочки
if [ "$START" = 1 ]; then start_and_check; fi

# --- 6. боевой сервер после
prod_after

say "== готово$([ "$DRY" = 1 ] && echo " (dry-run: ничего не изменено)") =="
say "  каталог:      $PREFIX (мир world-staging, логи $([ "$SYSTEMD" = 1 ] && echo "journalctl -u $UNIT_PAPER -u $UNIT_SHOW" || echo "$PREFIX/logs"))"
say "  Minecraft:    ${MC_IP:-0.0.0.0}:$MC_PORT ($([ "$PUBLIC" = 1 ] && echo "online-mode и белый список: /whitelist add <ник> в консоли" || echo "только с этой машины"))"
say "  мост плагина: ws://127.0.0.1:$BRIDGE_PORT/bridge (режим clean по умолчанию)"
say "  show-сервис:  http://$HTTP_HOST:$HTTP_PORT (оверлей /overlay, REST /api/v1, WS /api/v1/bridge; docs/WEB_API.md)"
say "  токен OBS:    sudo sh -c 'set -a; . $PREFIX/show.env; $NODE_BIN $PREFIX/current/show/scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 90d --overlay-url http://127.0.0.1:$HTTP_PORT'"
say "  отзыв токена: номер (jti) строкой в $PREFIX/revoked-tokens — сервис закроет такие соединения сам"
if [ "$SYSTEMD" = 1 ]; then
  say "  управление:   systemctl start|stop|status $UNIT_PAPER $UNIT_SHOW"
else
  say "  управление:   $PREFIX/start.sh, $PREFIX/stop.sh"
fi
say "  выпуск:       $REL_ID ($REL_ACTION); список — --releases, вернуть прежний — --rollback, убрать — --uninstall"
