# shellcheck shell=bash
# Общее для установки шоу-стека: staging (deploy-staging-linux.sh) и боевой сервер (deploy-show-linux.sh).
# Подключается через «.» после разбора параметров. Функции читают глобальные переменные установки, заданные до
# вызова: DRY (1 — только план), BUILD (0 — не собирать), ROOT (корень репозитория), PREFIX, REL_DIR, CURRENT, HISTORY,
# KEEP, MARKER, PLUGIN_JAR, PLUGIN_CFG (пусто — без config.yml в выпуске), SERVICE и SERVICE_BIN (--service и
# --service-bin), DEPLOY_WHAT (что ставится — в сообщениях), ENV_HEADERS (заголовки env-файлов скрипта, regex).
# die — свой у скрипта. Свои переменные общих функций: BUILD_PLUGIN, BUILD_SERVICE, SERVICE_WHY, SERVICE_FREE,
# PLUGIN_BASE, PLUGIN_SHA, SHOW_SHA, SERVICE_SHA, CONTENT, REL_ID, REL_ACTION.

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
release_service() { # release_service ВЫПУСК — rust | node; прежние версии скрипта ставили сервис только на Node.js
  local s
  s=$(release_get "$1" service)
  printf '%s\n' "${s:-node}"
}
service_title() { if [ "$1" = rust ]; then echo Rust; else echo Node.js; fi; }
list_releases() {
  local cur prev id n=0
  cur=$(current_release)
  prev=$(previous_release)
  for id in $(release_ids | tac); do
    n=$((n + 1))
    if [ "$n" = 1 ]; then say "выпуски $DEPLOY_WHAT в $REL_DIR (новые сверху; * — текущий):"; fi
    printf '  %s %s  плагин %s (%s), show-сервис на %s (код %s), коммит %s, создан %s\n' "$([ "$id" = "$cur" ] && echo '*' || echo ' ')" "$id" \
      "$(release_get "$id" plugin)" "$(release_get "$id" plugin_sha256 | cut -c1-12)" "$(service_title "$(release_service "$id")")" \
      "$(release_get "$id" show_sha256 | cut -c1-12)" "$(release_get "$id" commit)" "$(release_get "$id" created)"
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

# --- сборка из рабочей копии: от её владельца, чтобы в ней не появлялись файлы root, и с низшим приоритетом —
# рядом работает боевой сервер
BUILD_AS=$(stat -c %U "$ROOT/server-pack/paper-plugin")
can_build() { [ "$(id -un)" = "$BUILD_AS" ] || { [ "$(id -u)" = 0 ] && command -v runuser > /dev/null 2>&1; }; }
as_owner() { # as_owner КОМАНДА...
  if [ "$(id -un)" = "$BUILD_AS" ]; then nice -n 19 "$@"; else runuser -u "$BUILD_AS" -- env "PATH=$PATH" nice -n 19 "$@"; fi
}

# Хватит ли машине памяти и места на сборку: нет — причина в stdout, код 1. Не хватит памяти — ядро снимет самый большой
# процесс, то есть боевой сервер; не хватит места — сервер не сохранит мир. Пик памяти — 510 МБ у плагина и 560 у сервиса
# на Rust в одно задание cargo; первая сборка занимает до 1,2 ГБ диска вместе с компилятором и зависимостями.
BUILD_MEM_MB=800
BUILD_DISK_MB=1500
build_room() {
  local mem disk
  mem=$(awk '/^MemAvailable:/ {print int($2 / 1024)}' /proc/meminfo)
  disk=$(df -Pm "$ROOT" | awk 'NR==2 {print $4}')
  if [ "$mem" -lt "$BUILD_MEM_MB" ]; then
    echo "свободно $mem МБ памяти, а сборке нужно $BUILD_MEM_MB"
  elif [ "$disk" -lt "$BUILD_DISK_MB" ]; then
    echo "свободно $disk МБ на диске, а сборке нужно $BUILD_DISK_MB"
  else
    return 0
  fi
  return 1
}

# --- плагин: --plugin-jar, свежий jar из build/libs или сборка из исходников
BUILD_PLUGIN=0
pick_plugin() { # → PLUGIN_JAR либо BUILD_PLUGIN=1 — собрать при установке
  local state jdk room
  if [ -n "$PLUGIN_JAR" ]; then
    [ -f "$PLUGIN_JAR" ] || fail "--plugin-jar: нет файла $PLUGIN_JAR"
  elif state=$("$ROOT/scripts/build-plugin.sh" --check); then
    PLUGIN_JAR=$state
  elif [ "$BUILD" = 0 ]; then
    fail "$state: соберите плагин (scripts/build-plugin.sh) или передайте --plugin-jar"
  elif ! jdk=$("$ROOT/scripts/build-plugin.sh" --jdk); then
    # тот же выбор JDK, что у сборки: JAVA_HOME, если там JDK 21+, иначе javac из PATH (под sudo JAVA_HOME бывает старым)
    fail "$state, а для сборки $jdk — или --plugin-jar"
  elif ! can_build; then
    fail "$state, а рабочая копия принадлежит $BUILD_AS: соберите плагин от него (scripts/build-plugin.sh) или --plugin-jar"
  elif ! room=$(build_room); then
    fail "$state, а собирать здесь нельзя: $room. Соберите на другой машине: --plugin-jar"
  else
    BUILD_PLUGIN=1
    note "$state — плагин будет собран: scripts/build-plugin.sh от $BUILD_AS (тесты JUnit, Paper — из той же сборки)"
    note "сборка: $jdk"
  fi
  if [ -n "$PLUGIN_JAR" ] && [ -f "$PLUGIN_JAR" ]; then ok "плагин: $(basename "$PLUGIN_JAR")"; fi
}
build_plugin() { # собрать, если так решил pick_plugin
  [ "$BUILD_PLUGIN" = 1 ] || return 0
  say "== сборка плагина из исходников =="
  if [ "$DRY" = 1 ]; then
    note "[dry-run] scripts/build-plugin.sh от $BUILD_AS"
    PLUGIN_JAR="$ROOT/server-pack/paper-plugin/build/libs/MaincraftBridge-$(sed -n 's/^version = "\(.*\)"$/\1/p' "$ROOT/server-pack/paper-plugin/build.gradle.kts" | head -n 1).jar"
    return 0
  fi
  as_owner "$ROOT/scripts/build-plugin.sh"
  PLUGIN_JAR=$("$ROOT/scripts/build-plugin.sh" --check) || die "после сборки плагин не свежий: $PLUGIN_JAR"
  ok "плагин собран: $(basename "$PLUGIN_JAR")"
}

# --- show-сервис на Rust (один бинарник) или на Node.js. Настройки, протокол и файлы состояния у них одни, поэтому
# обновление и откат переходят с одного на другой без потерь. Само обновление реализацию не меняет; новая установка
# берёт Rust, если бинарник уже собран или его есть чем собрать.
BUILD_SERVICE=0
SERVICE_WHY="" # почему сервиса на Rust не будет
SERVICE_FREE=0 # 1 — реализацию никто не просил, и вместо Rust подойдёт Node.js
service_bin() { # → SERVICE_BIN либо BUILD_SERVICE=1 — собрать при установке; иначе код 1 и SERVICE_WHY
  local tool version room
  if [ -n "$SERVICE_BIN" ]; then
    SERVICE_WHY="--service-bin: нет файла $SERVICE_BIN"
    [ -f "$SERVICE_BIN" ] || return 1
    SERVICE_BIN=$(canon "$SERVICE_BIN")
    SERVICE_WHY="--service-bin: у $SERVICE_BIN нет права на запуск (chmod +x)"
    [ -x "$SERVICE_BIN" ] || return 1
    SERVICE_WHY="--service-bin: $SERVICE_BIN не запускается на этой машине или это не maincraft-show"
    version=$("$SERVICE_BIN" --version 2> /dev/null) && [[ "$version" = "maincraft-show "* ]] || return 1
    ok "show-сервис на Rust: $SERVICE_BIN ($version)"
    if [[ "$version" != *"(исходники $("$ROOT/scripts/build-service.sh" --sources))" ]]; then
      warn "бинарник собран не из исходников этой рабочей копии, а оверлей и Директор берутся из неё: лучше того же коммита"
    fi
    return 0
  fi
  if SERVICE_WHY=$("$ROOT/scripts/build-service.sh" --check); then
    SERVICE_BIN=$SERVICE_WHY
    ok "show-сервис на Rust: $SERVICE_BIN"
    return 0
  fi
  if [ "$BUILD" = 0 ]; then
    SERVICE_WHY="$SERVICE_WHY, а сборка выключена (--no-build)"
  elif ! can_build; then
    SERVICE_WHY="$SERVICE_WHY, а рабочая копия принадлежит $BUILD_AS: соберите сервис от него (scripts/build-service.sh)"
  elif ! room=$(build_room); then
    SERVICE_WHY="$SERVICE_WHY, а собирать здесь нельзя: $room"
  elif ! tool=$(as_owner "$ROOT/scripts/build-service.sh" --toolchain); then
    SERVICE_WHY="$SERVICE_WHY, а собрать нечем: $tool"
  else
    BUILD_SERVICE=1
    note "$SERVICE_WHY — сервис будет собран: scripts/build-service.sh от $BUILD_AS ($tool)"
    return 0
  fi
  return 1
}
installed_service() { # на чём сервис стоит сейчас; пусто — его ещё нет
  local cur
  cur=$(current_release)
  if [ -n "$cur" ]; then
    release_service "$cur"
  elif [ -d "$PREFIX/show/modules" ]; then
    echo node # staging, поставленный до появления выпусков
  fi
}
pick_service() { # → SERVICE: rust | node
  local was want=$SERVICE
  was=$(installed_service)
  if [ -n "$SERVICE_BIN" ]; then want=rust; fi
  SERVICE=${want:-$was}
  if [ -z "$SERVICE" ]; then SERVICE_FREE=1; fi
  if [ "$SERVICE" = node ]; then
    ok "show-сервис на Node.js$([ -n "$want" ] || echo ", как в текущем выпуске (перейти на Rust — --service rust)")"
  elif service_bin; then
    SERVICE=rust
  elif [ "$SERVICE_FREE" = 0 ]; then
    fail "show-сервис на Rust: $SERVICE_WHY. Или --service-bin FILE, или --service node"
  else
    SERVICE=node
    note "show-сервис на Node.js. На Rust — нет: $SERVICE_WHY"
  fi
  if [ -n "$was" ] && [ "$was" != "$SERVICE" ]; then
    note "реализация show-сервиса сменится: $(service_title "$was") → $(service_title "$SERVICE"); вернуть — --rollback"
  fi
}
build_service() { # собрать, если так решил pick_service
  [ "$BUILD_SERVICE" = 1 ] || return 0
  say "== сборка show-сервиса на Rust =="
  if [ "$DRY" = 1 ]; then
    note "[dry-run] scripts/build-service.sh от $BUILD_AS"
    return 0
  fi
  if as_owner "$ROOT/scripts/build-service.sh" && SERVICE_BIN=$("$ROOT/scripts/build-service.sh" --check); then
    ok "show-сервис собран: $SERVICE_BIN"
  elif [ "$SERVICE_FREE" = 1 ]; then
    warn "show-сервис на Rust не собрался (причина выше) — ставится на Node.js. Перейти потом: --service rust"
    SERVICE=node
    SERVICE_BIN=""
  else
    die "show-сервис на Rust не собрался, ничего не изменено. Без сборки: --service-bin FILE или --service node"
  fi
}
# show/run выпуска — то, что запускают юнит и start.sh: реализация сервиса — часть выпуска, и --rollback возвращает её
# вместе с кодом. Где Node.js, говорит запуск (SHOW_DIRECTOR_NODE): выпуск не зависит от того, куда он установлен.
write_run() { # write_run rust|node КАТАЛОГ_SHOW
  {
    echo '#!/bin/sh'
    echo "# show-сервис этого выпуска — на $(service_title "$1") (scripts/lib/deploy-common.sh)"
    if [ "$1" = rust ]; then
      echo 'exec "$(dirname "$0")/bin/maincraft-show" "$@"'
    else
      echo 'exec "${SHOW_DIRECTOR_NODE:-node}" "$(dirname "$0")/scripts/show-service.mjs" "$@"'
    fi
  } > "$2/run"
  chmod 755 "$2/run"
}
upgrade_releases() { # выпуски прежних версий скрипта получают show/run: иначе откат к ним не запустится
  local id
  for id in $(release_ids); do
    if [ -d "$REL_DIR/$id/show" ] && [ ! -e "$REL_DIR/$id/show/run" ]; then write_run node "$REL_DIR/$id/show"; fi
  done
}

# --- код show-сервиса в выпуске
show_files() { # файлы кода show-сервиса относительно корня репозитория, по порядку
  (cd "$ROOT" && find modules \( -name node_modules -o -name '.*' -o -path 'modules/*/test' \) -prune -o -type f -print | LC_ALL=C sort)
  # разбор параметров обоих скриптов — scripts/lib/cli.mjs: без него код в выпуске не запустится
  printf '%s\n' scripts/show-service.mjs scripts/bridge-token.mjs scripts/lib/cli.mjs
}
show_scripts() { show_files | grep '^scripts/' | paste -sd ',' - | sed 's/,/, /g'; } # для плана --dry-run
tree_sha() { # tree_sha КАТАЛОГ — хеш файлов show_files (имена и содержимое) в каталоге
  show_files | (cd "$1" && xargs -d '\n' sha256sum) | sha256sum | cut -d' ' -f1
}
sha_of() { sha256sum "$1" | cut -d' ' -f1; }
# Содержимое выпуска: код show-сервиса, его бинарник (на Rust), плагин и ещё хеши скрипта (конфиг плагина у staging).
# То, что соберётся только при установке, в --dry-run неизвестно: planned.
content_of_release() { # content_of_release [ХЕШ...] → PLUGIN_BASE, PLUGIN_SHA, SHOW_SHA, SERVICE_SHA, CONTENT
  PLUGIN_BASE=$(basename "$PLUGIN_JAR")
  SHOW_SHA=$(tree_sha "$ROOT")
  if [ "$BUILD_PLUGIN" = 1 ] && [ "$DRY" = 1 ]; then PLUGIN_SHA=planned; else PLUGIN_SHA=$(sha_of "$PLUGIN_JAR"); fi
  SERVICE_SHA=""
  if [ "$SERVICE" = rust ] && [ "$BUILD_SERVICE" = 1 ] && [ "$DRY" = 1 ]; then
    SERVICE_SHA=planned
  elif [ "$SERVICE" = rust ]; then
    SERVICE_SHA=$(sha_of "$SERVICE_BIN")
  fi
  # хеш сервиса на Node.js пуст и в список не входит: у прежних выпусков он тот же, и повторная установка их узнаёт
  CONTENT=$(printf '%s\n' "$SHOW_SHA $PLUGIN_BASE $PLUGIN_SHA${*:+ $*}${SERVICE_SHA:+ $SERVICE_SHA}" | sha256sum | cut -c1-12)
}
# Выпуск с этим содержимым: прежний, если он есть, иначе новый. Имя — время UTC и хеш содержимого.
# shellcheck disable=SC2034 # REL_ACTION читают скрипты установки
choose_release() { # choose_release УСТАНОВЛЕНО(0|1) → REL_ID, REL_ACTION
  local t
  REL_ID=$(release_by_content "$CONTENT")
  if [ -n "$REL_ID" ] && [ "$REL_ID" = "$(current_release)" ]; then
    REL_ACTION=reinstall
    note "код тот же, что в текущем выпуске $REL_ID: новый выпуск не нужен"
    return 0
  fi
  REL_ACTION=$([ "$1" = 1 ] && echo update || echo install)
  if [ -n "$REL_ID" ]; then
    REL_ACTION=update
    note "код тот же, что в выпуске $REL_ID: он и станет текущим"
    return 0
  fi
  # выпуски упорядочены по времени в имени: двух выпусков в одну секунду не бывает
  t=$(date -u +%Y%m%dT%H%M%SZ)
  while [ "$DRY" != 1 ] && compgen -G "$REL_DIR/$t-*" > /dev/null; do
    sleep 1
    t=$(date -u +%Y%m%dT%H%M%SZ)
  done
  REL_ID="$t-$CONTENT"
  if [ "$DRY" = 1 ]; then
    note "[dry-run] выпуск $REL_ID → $REL_DIR/$REL_ID: plugin/$PLUGIN_BASE${PLUGIN_CFG:+, plugin/config.yml}, show/ — modules/ (без test/ и node_modules/), $(show_scripts), run$([ "$SERVICE" = rust ] && echo ", bin/maincraft-show"); RELEASE"
    if [ -n "$PLUGIN_CFG" ]; then put "$REL_DIR/$REL_ID/plugin/config.yml" 644 <<< "$PLUGIN_CFG"; fi
    return 0
  fi
  rm -rf -- "${REL_DIR:?}"/.new.*
  make_release "$REL_ID"
  ok "выпуск $REL_ID собран: плагин $PLUGIN_BASE, show-сервис на $(service_title "$SERVICE"), код $(cut -c1-12 <<< "$SHOW_SHA") (копии сверены по SHA-256)"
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
  [ "$(sha_of "$tmp/plugin/$PLUGIN_BASE")" = "$PLUGIN_SHA" ] || die "копия плагина не совпала (SHA-256)"
  if [ "$SERVICE" = rust ]; then
    mkdir "$tmp/show/bin"
    install -m 755 "$SERVICE_BIN" "$tmp/show/bin/maincraft-show"
    [ "$(sha_of "$tmp/show/bin/maincraft-show")" = "$SERVICE_SHA" ] || die "копия бинарника show-сервиса не совпала (SHA-256)"
  fi
  write_run "$SERVICE" "$tmp/show"
  commit=$(git -C "$ROOT" -c safe.directory="$ROOT" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)
  if [ "$commit" != unknown ] && [ -n "$(git -C "$ROOT" -c safe.directory="$ROOT" status --porcelain -- modules scripts rust 2>/dev/null)" ]; then commit="$commit-dirty"; fi
  cat > "$tmp/RELEASE" <<EOF
id=$id
created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
commit=$commit
plugin=$PLUGIN_BASE
plugin_sha256=$PLUGIN_SHA
show_sha256=$SHOW_SHA
service=$SERVICE
service_sha256=$SERVICE_SHA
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
