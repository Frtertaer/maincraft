# shellcheck shell=bash
# Общее для установки шоу-стека: staging (deploy-staging-linux.sh) и боевой сервер (deploy-show-linux.sh).
# Подключается через «.» после разбора параметров. Функции читают глобальные переменные установки, заданные до
# вызова: DRY (1 — только план), ROOT (корень репозитория), PREFIX, REL_DIR, CURRENT, HISTORY, KEEP, MARKER,
# PLUGIN_JAR, PLUGIN_BASE, PLUGIN_SHA, PLUGIN_CFG (пусто — без config.yml в выпуске), SHOW_SHA, CONTENT,
# DEPLOY_WHAT (что ставится — в сообщениях), ENV_HEADERS (заголовки env-файлов скрипта, regex). die — свой у скрипта.

say() { printf '%s\n' "$*"; }
ok() { printf '  ✓ %s\n' "$*"; }
note() { printf '  · %s\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }
FAILS=0
fail() {
  printf '  ✗ %s\n' "$*"
  FAILS=$((FAILS + 1))
}
# Службы systemd ставятся с ProtectHome=true: /home, /root и /run/user им не видны. Программа оттуда (node или java из
# nvm, SDKMAN) или каталог установки там — служба не запустится. systemd_visible ЧТО ПУТЬ СОВЕТ: иначе отказ с советом.
home_hidden() { case "$1" in /home | /home/* | /root | /root/* | /run/user | /run/user/*) return 0 ;; *) return 1 ;; esac; }
systemd_visible() {
  local real
  real=$(readlink -f -- "$2" 2> /dev/null) || real=$2
  if home_hidden "$2" || home_hidden "$real"; then
    fail "$1 $2$([ "$real" != "$2" ] && printf ' (→ %s)' "$real") — в домашнем каталоге, а службе systemd он не виден (ProtectHome=true): $3 или --no-systemd"
  fi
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

# --- выпуски: releases/<выпуск>/{RELEASE, plugin/<jar>[, plugin/config.yml], show/}, ссылка current, журнал HISTORY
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
    if [ "$n" = 1 ]; then say "выпуски $DEPLOY_WHAT в $REL_DIR (новые сверху; * — текущий):"; fi
    printf '  %s %s  плагин %s (%s), код show-сервиса %s, коммит %s, создан %s\n' "$([ "$id" = "$cur" ] && echo '*' || echo ' ')" "$id" \
      "$(release_get "$id" plugin)" "$(release_get "$id" plugin_sha256 | cut -c1-12)" "$(release_get "$id" show_sha256 | cut -c1-12)" \
      "$(release_get "$id" commit)" "$(release_get "$id" created)"
  done
  if [ "$n" = 0 ]; then
    say "выпусков нет: в $PREFIX нет $DEPLOY_WHAT с выпусками"
  elif [ -n "$prev" ]; then
    say "  --rollback вернёт $prev"
  else
    say "  вернуть некуда: прежнего выпуска нет"
  fi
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

# --- ожидание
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

# --- код show-сервиса в выпуске
show_files() { # файлы кода show-сервиса относительно корня репозитория, по порядку
  (cd "$ROOT" && find modules \( -name node_modules -o -name '.*' -o -path 'modules/*/test' \) -prune -o -type f -print | LC_ALL=C sort)
  # разбор параметров обоих скриптов — scripts/lib/cli.mjs: без него код в выпуске не запустится
  printf '%s\n' scripts/show-service.mjs scripts/bridge-token.mjs scripts/lib/cli.mjs scripts/bench/linux-overlay.mjs
}
show_scripts() { show_files | grep '^scripts/' | paste -sd ',' - | sed 's/,/, /g'; } # для плана --dry-run
tree_sha() { # tree_sha КАТАЛОГ — хеш файлов show_files (имена и содержимое) в каталоге
  show_files | (cd "$1" && xargs -d '\n' sha256sum) | sha256sum | cut -d' ' -f1
}
make_release() { # make_release ВЫПУСК — собрать во временном каталоге, сверить копию, переименовать на место
  local id=$1 tmp="$REL_DIR/.new.$$" commit
  rm -rf -- "${tmp:?}"
  mkdir -p "$tmp/plugin" "$tmp/show"
  cp -f "$PLUGIN_JAR" "$tmp/plugin/$PLUGIN_BASE"
  # config.yml плагина — в выпуске staging; на боевом сервере конфиг принадлежит серверу и в выпуск не входит
  if [ -n "${PLUGIN_CFG:-}" ]; then printf '%s\n' "$PLUGIN_CFG" > "$tmp/plugin/config.yml"; fi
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

# --- env-файлы: секреты прежней установки, свои строки владельца
old_secret() { [ -f "$PREFIX/show.env" ] && sed -n "s/^$1=//p" "$PREFIX/show.env" | head -n 1 || true; }
keep_lines() { # keep_lines FILE 'KEY1|KEY2' — строки файла без управляемых ключей и заголовков скрипта
  [ -f "$1" ] || return 0
  grep -vE "^($2)=|^# ($ENV_HEADERS)|^# — свои настройки" "$1" || true
}
old_or() { # old_or KEY DEFAULT
  if [ -f "$PREFIX/show.env" ] && grep -qE "^$1=" "$PREFIX/show.env"; then old_secret "$1"; else printf '%s' "$2"; fi
}
kept() { # kept ИМЯ_ФАЙЛА "строки"
  local n
  n=$(printf '%s\n' "$2" | grep -cE '^[A-Z_][A-Z0-9_]*=' || true)
  if [ "${n:-0}" -gt 0 ]; then note "$1: свои ключи сохранены ($n)"; fi
}
