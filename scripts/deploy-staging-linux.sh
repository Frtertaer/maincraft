#!/usr/bin/env bash
# Staging шоу-стека на Linux-сервере рядом с боевым Paper (M9). Всё своё и отдельно: каталог /opt/show-staging,
# Paper 1.21.1-133 на порту 25566 со своим миром, мост плагина MaincraftBridge на своём порту, show-сервис
# (оверлей OBS, REST и WebSocket для сайта) на своём порту. Боевой сервер на 25565, его каталог и миры не
# трогаются: скрипт не пишет за пределы каталога staging (и /etc/systemd/system/show-staging-*.service),
# не останавливает чужие процессы и проверяет до и после, что на 25565 слушает тот же процесс, что и до запуска.
#
#   sudo scripts/deploy-staging-linux.sh --accept-eula --dry-run   # только проверки и план, ничего не меняется
#   sudo scripts/deploy-staging-linux.sh --accept-eula             # установить (службы systemd, без запуска)
#   sudo scripts/deploy-staging-linux.sh --accept-eula --start     # установить, запустить, дождаться цепочки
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
#   --plugin-jar FILE   MaincraftBridge-*.jar (иначе — server-pack/paper-plugin/build/libs, docs/SERVER_PACK.md)
#   --memory SIZE       куча Java для Paper staging (2G, не меньше 512M)
#   --cpu-quota PCT     потолок CPU для Paper staging в % одного ядра (половина ядер машины, не меньше 100)
#   --allow-low-memory  ставить, даже если свободной памяти меньше, чем нужно staging (по умолчанию — отказ)
#   --seed SEED         сид мира staging (пусто — случайный)
#   --user NAME         пользователь служб (show-staging; создаётся при установке от root с systemd)
#   --no-systemd        без systemd: start.sh и stop.sh в каталоге установки, процессы от текущего пользователя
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
    -h | --help) usage; exit 0 ;;
    *) bad "неизвестный параметр: $1 (--help — список)" ;;
  esac
done
[ -n "$HTTP_HOST" ] || { [ "$PUBLIC" = 1 ] && HTTP_HOST=0.0.0.0 || HTTP_HOST=127.0.0.1; }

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

say "== staging шоу-стека: проверки (ничего не меняется) =="
[ "$DRY" = 1 ] && note "режим --dry-run: только проверки и план"

# --- 0. окружение
[ "$(uname -s)" = Linux ] || die "нужен Linux"
command -v node >/dev/null 2>&1 || die "нужен Node.js 22+ (show-сервис и проверки портов)"
NODE_MAJOR=$(node -e 'console.log(process.versions.node.split(".")[0])')
[ "$NODE_MAJOR" -ge 22 ] && ok "Node.js $(node -v)" || fail "нужен Node.js 22+, сейчас $(node -v)"
if command -v java >/dev/null 2>&1; then
  JAVA_VER=$(java -version 2>&1 | awk -F'"' '/version/ {print $2; exit}')
  JAVA_MAJOR=${JAVA_VER%%.*}
  [[ "$JAVA_MAJOR" =~ ^[0-9]+$ ]] && [ "$JAVA_MAJOR" -ge 21 ] && ok "Java $JAVA_VER" || fail "нужна Java 21+ (Paper 1.21.1), сейчас ${JAVA_VER:-?}"
else
  fail "нет java: нужна Java 21+ (Paper 1.21.1), например apt install openjdk-21-jre-headless"
fi
for c in realpath sha256sum df awk; do command -v "$c" >/dev/null 2>&1 || fail "нет $c"; done
[ "$EULA" = 1 ] && ok "EULA: согласие владельца (--accept-eula)" || {
  if [ "$DRY" = 1 ]; then warn "для установки нужен --accept-eula (согласие с https://aka.ms/MinecraftEULA)"; else fail "нужен --accept-eula: staging запускает сервер Minecraft (https://aka.ms/MinecraftEULA)"; fi
}
IS_ROOT=0
[ "$(id -u)" = 0 ] && IS_ROOT=1
if [ "$SYSTEMD" = 1 ]; then
  if ! command -v systemctl >/dev/null 2>&1 || [ ! -d /run/systemd/system ]; then
    fail "systemd не найден: запустите с --no-systemd (start.sh и stop.sh)"
  elif [ "$IS_ROOT" != 1 ] && [ "$DRY" != 1 ]; then
    fail "службы systemd ставятся от root (sudo) — или --no-systemd"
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

PREFIX=$(canon "$PREFIX")
STAGING_RUNNING=0
for p in MC_PORT BRIDGE_PORT HTTP_PORT; do
  read -r st pid _ cwd <<< "$(port_info "${!p}")"
  if [ "$st" = free ]; then
    ok "порт ${!p} свободен (${p})"
  elif [ "$cwd" != "?" ] && inside "$(canon "$cwd")" "$PREFIX"; then
    note "порт ${!p} занят прежним staging (PID $pid) — будет перезапущен"
    STAGING_RUNNING=1
  else
    fail "порт ${!p} (${p}) занят другим процессом${pid:+ (PID $pid)} — выберите другой"
  fi
done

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
if [ -e "$PREFIX" ] && [ ! -d "$PREFIX" ]; then
  fail "$PREFIX существует и это не каталог"
elif [ -d "$PREFIX" ] && [ -n "$(ls -A "$PREFIX" 2>/dev/null)" ] && [ ! -f "$PREFIX/$MARKER" ]; then
  fail "$PREFIX не пуст и это не staging (нет $MARKER): чужой каталог не перезаписываем"
elif [ -f "$PREFIX/$MARKER" ]; then
  note "$PREFIX — прежний staging: обновление (мир и секреты сохраняются)"
else
  ok "каталог $PREFIX будет создан"
fi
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

# --- 3. файлы
if [ -n "$PLUGIN_JAR" ]; then
  [ -f "$PLUGIN_JAR" ] || fail "--plugin-jar: нет файла $PLUGIN_JAR"
else
  shopt -s nullglob
  jars=("$ROOT"/server-pack/paper-plugin/build/libs/MaincraftBridge-*.jar)
  shopt -u nullglob
  if [ "${#jars[@]}" = 1 ]; then PLUGIN_JAR="${jars[0]}"; else fail "плагин не собран: server-pack/paper-plugin/build/libs (сборка — docs/SERVER_PACK.md) или --plugin-jar"; fi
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
elif [ -f "$PREFIX/paper/$PAPER_NAME" ] && [ "$(sha256sum "$PREFIX/paper/$PAPER_NAME" | awk '{print $1}')" = "$PAPER_SHA256" ]; then
  ok "Paper $PAPER_VERSION-$PAPER_BUILD уже в staging"
else
  command -v curl >/dev/null 2>&1 && note "Paper $PAPER_VERSION-$PAPER_BUILD будет скачан с fill-data.papermc.io (SHA-256 сверяется)" || fail "нет curl для скачивания Paper: --paper-jar FILE"
fi
[ -f "$ROOT/server-pack/paper-plugin/src/main/resources/config.yml" ] || fail "нет конфига плагина в репозитории"
[ -f "$ROOT/scripts/show-service.mjs" ] || fail "нет scripts/show-service.mjs"

if [ "$FAILS" -gt 0 ]; then
  say "проверки не пройдены: $FAILS — ничего не изменено"
  exit 1
fi
[ "$DRY" = 1 ] && [ "$EULA" != 1 ] && { say "== план не показан: нужен --accept-eula =="; exit 0; }

# --- 4. установка
say "== установка в $PREFIX =="
NODE_BIN=$(command -v node)
JAVA_BIN=$(command -v java)
if [ "$SYSTEMD" = 1 ]; then
  if ! id "$SVC_USER" >/dev/null 2>&1; then
    run useradd --system --user-group --home-dir "$PREFIX" --no-create-home --shell /usr/sbin/nologin "$SVC_USER"
  fi
fi
if [ "$STAGING_RUNNING" = 1 ]; then
  if [ "$SYSTEMD" = 1 ]; then
    run systemctl stop "$UNIT_SHOW" "$UNIT_PAPER"
  elif [ -x "$PREFIX/stop.sh" ]; then
    run "$PREFIX/stop.sh"
  fi
fi
run mkdir -p "$PREFIX/paper/plugins/MaincraftBridge" "$PREFIX/paper/plugins/bStats" "$PREFIX/show" "$PREFIX/logs" "$PREFIX/run" "$PREFIX/state"
put "$PREFIX/$MARKER" 644 <<EOF
# каталог staging шоу-стека (scripts/deploy-staging-linux.sh); боевой сервер — отдельно, порт $PROD_PORT
installed=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mc_port=$MC_PORT
bridge_port=$BRIDGE_PORT
http_port=$HTTP_PORT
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
if [ "$DRY" != 1 ]; then rm -f "$PREFIX"/paper/plugins/MaincraftBridge-*.jar; else note "[dry-run] удалить прежний $PREFIX/paper/plugins/MaincraftBridge-*.jar"; fi
run cp -f "$PLUGIN_JAR" "$PREFIX/paper/plugins/"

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
put "$PREFIX/paper/plugins/MaincraftBridge/config.yml" 644 <<< "$PLUGIN_CFG"

# show-сервис: модули без тестов и зависимостей (только Node)
if [ "$DRY" = 1 ]; then
  note "[dry-run] скопировать modules/ (без test/ и node_modules/), scripts/show-service.mjs, scripts/bridge-token.mjs, scripts/bench/linux-overlay.mjs → $PREFIX/show"
else
  rm -rf "$PREFIX/show/new"
  mkdir -p "$PREFIX/show/new" "$PREFIX/show/scripts/bench"
  tar -C "$ROOT" --exclude='modules/*/test' --exclude='modules/*/node_modules' --exclude='modules/*/.*' -cf - modules | tar -C "$PREFIX/show/new" -xf -
  [ -f "$PREFIX/show/new/modules/show-service/src/index.js" ] || die "копия modules/ неполна: нет show-service"
  rm -rf "$PREFIX/show/modules"
  mv "$PREFIX/show/new/modules" "$PREFIX/show/modules"
  rmdir "$PREFIX/show/new"
  cp -f "$ROOT/scripts/show-service.mjs" "$ROOT/scripts/bridge-token.mjs" "$PREFIX/show/scripts/"
  cp -f "$ROOT/scripts/bench/linux-overlay.mjs" "$PREFIX/show/scripts/bench/"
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
WorkingDirectory=$PREFIX/show
ExecStart=$NODE_BIN $PREFIX/show/scripts/show-service.mjs --env $PREFIX/show.env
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
  run chown -R "$SVC_USER:$SVC_USER" "$PREFIX"
  run systemctl daemon-reload
  run systemctl enable "$UNIT_PAPER" "$UNIT_SHOW"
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
  (cd "\$P/show" && lower && exec $LOWER nohup $NODE_BIN "\$P/show/scripts/show-service.mjs" --env "\$P/show.env" >> "\$P/logs/show.log" 2>&1 < /dev/null) &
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

# --- 5. запуск и проверка цепочки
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
if [ "$START" = 1 ]; then
  say "== запуск staging =="
  if [ "$SYSTEMD" = 1 ]; then run systemctl start "$UNIT_PAPER" "$UNIT_SHOW"; else run "$PREFIX/start.sh"; fi
  if [ "$DRY" != 1 ]; then
    wait_for 420 "Paper staging слушает порт $MC_PORT" port_open "$MC_PORT" || die "Paper staging не открыл порт $MC_PORT за 420 с: лог $([ "$SYSTEMD" = 1 ] && echo "journalctl -u $UNIT_PAPER" || echo "$PREFIX/logs/paper.log")"
    wait_for 60 "мост плагина слушает порт $BRIDGE_PORT" port_open "$BRIDGE_PORT" || die "мост плагина не открыл порт $BRIDGE_PORT"
    wait_for 60 "show-сервис связан с мостом: /api/v1/health upstream=open" chain_ok || die "show-сервис не связался с мостом: лог $([ "$SYSTEMD" = 1 ] && echo "journalctl -u $UNIT_SHOW" || echo "$PREFIX/logs/show.log")"
    limits_report
  fi
fi

# --- 6. боевой сервер после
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

say "== готово$([ "$DRY" = 1 ] && echo " (dry-run: ничего не изменено)") =="
say "  каталог:      $PREFIX (мир world-staging, логи $([ "$SYSTEMD" = 1 ] && echo "journalctl -u $UNIT_PAPER -u $UNIT_SHOW" || echo "$PREFIX/logs"))"
say "  Minecraft:    ${MC_IP:-0.0.0.0}:$MC_PORT ($([ "$PUBLIC" = 1 ] && echo "online-mode и белый список: /whitelist add <ник> в консоли" || echo "только с этой машины"))"
say "  мост плагина: ws://127.0.0.1:$BRIDGE_PORT/bridge (режим clean по умолчанию)"
say "  show-сервис:  http://$HTTP_HOST:$HTTP_PORT (оверлей /overlay, REST /api/v1, WS /api/v1/bridge; docs/WEB_API.md)"
say "  токен OBS:    sudo sh -c 'set -a; . $PREFIX/show.env; $NODE_BIN $PREFIX/show/scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 90d --overlay-url http://127.0.0.1:$HTTP_PORT'"
say "  отзыв токена: номер (jti) строкой в $PREFIX/revoked-tokens — сервис закроет такие соединения сам"
if [ "$SYSTEMD" = 1 ]; then
  say "  управление:   systemctl start|stop|status $UNIT_PAPER $UNIT_SHOW"
else
  say "  управление:   $PREFIX/start.sh, $PREFIX/stop.sh"
fi
