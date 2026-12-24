#!/usr/bin/env bash
# Шоу-стек на боевой сервер Paper 1.21.1 (R1.f): плагин MaincraftBridge — в plugins/ сервера (прежний jar — в копию),
# show-сервис (оверлей OBS, REST и WebSocket, docs/WEB_API.md) — службой рядом, в своём каталоге. Сервер скрипт не
# останавливает и не перезапускает, его мир и настройки не трогает. Новый плагин и секрет моста сервер подхватит при
# следующем перезапуске, который владелец делает сам, когда удобно; --check потом покажет, что цепочка работает.
# В каталог сервера пишется только jar плагина в plugins/. С --prod-unit — ещё дополнение к юниту systemd сервера
# (EnvironmentFile с секретом моста), без перезапуска. Jar плагина в plugins/ узнаётся по содержимому (класс
# maincraft/bridge/MaincraftBridgePlugin), как бы он ни назывался: прежние копии уходят в backup/, чужие jar не трогаются.
#
#   sudo scripts/deploy-show-linux.sh --prod-dir /srv/minecraft --dry-run    # только проверки и план
#   sudo scripts/deploy-show-linux.sh --prod-dir /srv/minecraft              # поставить или обновить, запустить сервис
#   sudo scripts/deploy-show-linux.sh --check                                # сервер с плагином и секретом ↔ сервис
#   sudo scripts/deploy-show-linux.sh --rollback                             # вернуть прежний выпуск
#   sudo scripts/deploy-show-linux.sh --releases                             # список выпусков
#   sudo scripts/deploy-show-linux.sh --uninstall [--purge]                  # убрать шоу-стек
#
# Секрет моста плагин берёт только из окружения сервера (MAINCRAFT_BRIDGE_SECRET). Скрипт кладёт его в
# <каталог>/bridge.env: права 640, группа — владельца каталога сервера. Передать его серверу:
#   - сервер под systemd: --prod-unit ИМЯ — дополнение юнита EnvironmentFile=-<каталог>/bridge.env;
#   - иначе — в скрипте запуска сервера перед java: set -a; . <каталог>/bridge.env; set +a
# Выпуски — как у staging (deploy-staging-linux.sh): <каталог>/releases/<выпуск> с jar плагина и кодом show-сервиса,
# ссылка current, журнал releases/HISTORY; тот же код нового выпуска не создаёт, хранятся 5 последних (--keep).
#
# Параметры:
#   --prod-dir DIR      каталог боевого сервера Paper: там plugins/ и server.properties (для установки обязателен)
#   --prod-port N       порт сервера (server-port из server.properties, иначе 25565): по нему находится процесс
#   --prod-unit NAME    юнит systemd сервера: дополнение с EnvironmentFile (без него — подсказка для скрипта запуска)
#   --prefix DIR        каталог шоу-стека (/opt/maincraft-show); не внутри каталога сервера
#   --http-port N       порт show-сервиса: оверлей, REST и WS (8790)
#   --http-host ADDR    адрес show-сервиса (127.0.0.1; снаружи — через TLS-прокси или ssh -L)
#   --streamer NICK     ник стримера (MAINCRAFT_STREAMER в bridge.env): воздействия бьют только по нему
#   --plugin-jar FILE   MaincraftBridge-<версия>.jar с плагином внутри (иначе — server-pack/paper-plugin/build/libs; если jar там нет или он
#                       собран не из текущих исходников, скрипт собирает его сам: scripts/build-plugin.sh)
#   --no-build          не собирать плагин: без свежего jar (и без --plugin-jar) — отказ
#   --no-systemd        show-сервис без systemd: start.sh и stop.sh в каталоге шоу-стека
#   --dry-run           ничего не менять: проверки, план и содержимое файлов (без секретов)
#   --check             проверить цепочку: show-сервис, jar в plugins/, сервер работает с этим jar (Paper держит jar
#                       загруженного плагина открытым — сверяется по /proc) и с секретом моста этой установки
#   --rollback          вернуть выпуск, действовавший до текущего (jar в plugins/ и код show-сервиса)
#   --releases          список выпусков
#   --uninstall         убрать show-сервис, выпуски и jar плагина из plugins/ (в копию); секреты и состояние остаются
#   --purge             вместе с --uninstall: каталог шоу-стека целиком и пользователь службы, если его создал скрипт
#   --keep N            сколько выпусков хранить (5; от 2 до 50)
#   -h, --help          эта справка
#
# Код выхода: 0 — готово; 1 — проверки не пройдены, ошибка или (--check) цепочка не работает; 2 — неверные параметры;
# 3 — на порту сервера за время работы скрипта сменился процесс (скрипт его не трогал — проверьте сервер).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROD_DIR=""
PROD_PORT=""
PROD_UNIT=""
PREFIX=/opt/maincraft-show
HTTP_PORT=""
HTTP_HOST=""
STREAMER=""
PLUGIN_JAR=""
BUILD=1
BUILD_PLUGIN=0
SYSTEMD=1
DRY=0
ACTION=install
PURGE=0
KEEP=5
MARKER=.maincraft-show
UNIT_SHOW=maincraft-show
SVC_USER=maincraft-show

usage() { sed -n '2,/^set -euo pipefail/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() {
  printf 'deploy-show: %s\n' "$*" >&2
  exit 1
}
bad() {
  printf 'deploy-show: %s\n' "$*" >&2
  exit 2
}
val() { [ $# -ge 2 ] && [ -n "$2" ] || bad "$1: нужно значение"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --prod-dir) val "$@"; PROD_DIR="$2"; shift 2 ;;
    --prod-port) val "$@"; PROD_PORT="$2"; shift 2 ;;
    --prod-unit) val "$@"; PROD_UNIT="${2%.service}"; shift 2 ;;
    --prefix) val "$@"; PREFIX="$2"; shift 2 ;;
    --http-port) val "$@"; HTTP_PORT="$2"; shift 2 ;;
    --http-host) val "$@"; HTTP_HOST="$2"; shift 2 ;;
    --streamer) val "$@"; STREAMER="$2"; shift 2 ;;
    --plugin-jar) val "$@"; PLUGIN_JAR="$2"; shift 2 ;;
    --no-build) BUILD=0; shift ;;
    --no-systemd) SYSTEMD=0; shift ;;
    --dry-run) DRY=1; shift ;;
    --check | --rollback | --releases | --uninstall)
      [ "$ACTION" = install ] || bad "${1} вместе с --$ACTION нельзя"
      ACTION=${1#--}
      shift ;;
    --purge) PURGE=1; shift ;;
    --keep) val "$@"; KEEP="$2"; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) bad "неизвестный параметр: $1 (--help — список)" ;;
  esac
done
[ "$PURGE" = 0 ] || [ "$ACTION" = uninstall ] || bad "--purge — только вместе с --uninstall"
[[ "$KEEP" =~ ^[0-9]{1,2}$ ]] && [ "$((10#$KEEP))" -ge 2 ] && [ "$((10#$KEEP))" -le 50 ] || bad "--keep: от 2 до 50 выпусков, получено $KEEP"
KEEP=$((10#$KEEP))
[ -z "$STREAMER" ] || [[ "$STREAMER" =~ ^[A-Za-z0-9_]{3,16}$ ]] || bad "--streamer: ник Minecraft — 3–16 символов A-Z, a-z, 0-9, _"
[ -z "$PROD_UNIT" ] || [[ "$PROD_UNIT" =~ ^[A-Za-z0-9@._-]+$ ]] || bad "--prod-unit: имя юнита systemd, получено $PROD_UNIT"
[ "$ACTION" = install ] || [ -z "$PLUGIN_JAR$STREAMER" ] || bad "--plugin-jar и --streamer — только при установке"

# общие функции установки (с deploy-staging-linux.sh): вывод, запись файлов, порты, выпуски, код show-сервиса
DEPLOY_WHAT="шоу-стека"
ENV_HEADERS='show-сервис боевого сервера|секрет моста для боевого сервера|состояние между перезапусками'
# shellcheck source=scripts/lib/deploy-common.sh
. "$ROOT/scripts/lib/deploy-common.sh"
for p in "$PROD_PORT" "$HTTP_PORT"; do
  [ -z "$p" ] || is_port "$p" || bad "порт $p: нужен номер от 1024 до 65535"
done

command -v realpath >/dev/null 2>&1 || die "нет realpath (coreutils)"
PREFIX=$(canon "$PREFIX")
REL_DIR="$PREFIX/releases"
CURRENT="$PREFIX/current"
HISTORY="$REL_DIR/HISTORY"
marker_get() { # marker_get КЛЮЧ — последнее значение из метки установки
  if [ -f "$PREFIX/$MARKER" ]; then sed -n "s/^$1=//p" "$PREFIX/$MARKER" | tail -n 1; fi
  return 0
}

# установленный шоу-стек: сервер, порты и режим службы — из метки; явные параметры установки сильнее
INSTALLED=0
if [ -f "$PREFIX/$MARKER" ] && [ -z "$(marker_get uninstalled)" ]; then INSTALLED=1; fi
M_PROD_DIR=$(marker_get prod_dir)
if [ "$ACTION" = install ] && [ -n "$M_PROD_DIR" ] && [ -n "$PROD_DIR" ] && [ "$(canon "$PROD_DIR")" != "$M_PROD_DIR" ]; then
  bad "$PREFIX уже ставился для сервера $M_PROD_DIR, а --prod-dir — $(canon "$PROD_DIR"): другой --prefix"
fi
[ -n "$PROD_DIR" ] || PROD_DIR=$M_PROD_DIR
[ -n "$PROD_PORT" ] || PROD_PORT=$(marker_get prod_port)
[ -n "$PROD_UNIT" ] || PROD_UNIT=$(marker_get prod_unit)
[ -n "$HTTP_PORT" ] || HTTP_PORT=$(marker_get http_port)
[ -n "$HTTP_HOST" ] || HTTP_HOST=$(marker_get http_host)
if [ "$ACTION" != install ] && [ -n "$(marker_get systemd)" ]; then SYSTEMD=$(marker_get systemd); fi
[ -n "$HTTP_PORT" ] || HTTP_PORT=8790
[ -n "$HTTP_HOST" ] || HTTP_HOST=127.0.0.1
if [ "$ACTION" = releases ]; then
  list_releases
  exit 0
fi
[ -n "$PROD_DIR" ] || bad "нужен --prod-dir: каталог боевого сервера Paper"
PROD_DIR=$(canon "$PROD_DIR")
if [ -z "$PROD_PORT" ] && [ -f "$PROD_DIR/server.properties" ]; then
  PROD_PORT=$(sed -n 's/^server-port=\([0-9]*\)\s*$/\1/p' "$PROD_DIR/server.properties" | tail -n 1)
fi
[ -n "$PROD_PORT" ] || PROD_PORT=25565

IS_ROOT=0
if [ "$(id -u)" = 0 ]; then IS_ROOT=1; fi

# --- процесс сервера и цепочка
proc_secret_state() { # proc_secret_state PID — с каким секретом моста запущен процесс: same | other | none | unknown
  local env_secret ours
  [ -r "/proc/$1/environ" ] || { echo unknown; return 0; }
  env_secret=$(tr '\0' '\n' < "/proc/$1/environ" 2>/dev/null | sed -n 's/^MAINCRAFT_BRIDGE_SECRET=//p' | head -n 1) || { echo unknown; return 0; }
  ours=$(sed -n 's/^MAINCRAFT_BRIDGE_SECRET=//p' "$PREFIX/bridge.env" 2>/dev/null | head -n 1)
  if [ -z "$env_secret" ]; then echo none; elif [ -n "$ours" ] && [ "$env_secret" = "$ours" ]; then echo same; else echo other; fi
}
# jar — наш плагин, как бы файл ни назывался: имена записей zip хранятся несжатыми, класс плагина виден в байтах
PLUGIN_CLASS=maincraft/bridge/MaincraftBridgePlugin.class
our_jar() { grep -q -a -F "$PLUGIN_CLASS" "$1" 2> /dev/null; }
# jar_held PID FILE — с каким jar плагина работает процесс сервера. Paper держит jar загруженного плагина открытым, а
# подмена переименованием оставляет процессу прежний файл (в /proc — «(deleted)»), поэтому ответ точный и не зависит от
# часов: same — с этим jar (то же содержимое), old — с другим или прежним, none — ни с каким (плагин не загружен),
# unknown — открытые файлы процесса не прочитать (сервер другого пользователя: нужен root).
jar_held() {
  local fd t want held=none
  want=$(sha256sum < "$2" 2> /dev/null | cut -d' ' -f1)
  if [ -z "$want" ] || ! ls "/proc/$1/fd" > /dev/null 2>&1; then
    echo unknown
    return 0
  fi
  for fd in "/proc/$1/fd"/*; do
    t=$(readlink "$fd" 2> /dev/null) || continue
    case "$t" in "$PROD_DIR"/plugins/*.jar | "$PROD_DIR"/plugins/*".jar (deleted)") ;; *) continue ;; esac
    our_jar "$fd" || continue
    if [ "$(sha256sum < "$fd" 2> /dev/null | cut -d' ' -f1)" = "$want" ]; then
      echo same
      return 0
    fi
    held=old
  done
  echo "$held"
}
unit_of() { # unit_of PID — юнит systemd процесса (system.slice/<имя>.service), пусто — не служба
  if [ -r "/proc/$1/cgroup" ]; then sed -n 's|^0::/system.slice/\([^/]*\)\.service$|\1|p' "/proc/$1/cgroup" | head -n 1; fi
  return 0
}
health() { # health — JSON /api/v1/health show-сервиса или пусто
  node -e 'fetch(process.argv[1], { signal: AbortSignal.timeout(3000) }).then((r) => r.text()).then((t) => process.stdout.write(t)).catch(() => {})' "http://127.0.0.1:$HTTP_PORT/api/v1/health" 2>/dev/null || true
}
upstream_of() { node -e 'try { process.stdout.write(String(JSON.parse(process.argv[1]).upstream ?? "?")); } catch { process.stdout.write("?"); }' "$1"; }
show_active() { # show-сервис этой установки работает
  if [ "$SYSTEMD" = 1 ]; then
    command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$UNIT_SHOW"
    return
  fi
  [ -f "$PREFIX/run/show.pid" ] && kill -0 "$(cat "$PREFIX/run/show.pid")" 2>/dev/null
}
restart_show() {
  if [ "$SYSTEMD" = 1 ]; then
    run systemctl restart "$UNIT_SHOW"
  else
    if [ -x "$PREFIX/stop.sh" ]; then run "$PREFIX/stop.sh"; fi
    run "$PREFIX/start.sh"
  fi
  [ "$DRY" = 1 ] && return 0
  wait_for 30 "show-сервис слушает порт $HTTP_PORT" port_open "$HTTP_PORT" || die "show-сервис не открыл порт $HTTP_PORT за 30 с: лог $([ "$SYSTEMD" = 1 ] && echo "journalctl -u $UNIT_SHOW" || echo "$PREFIX/logs/show.log")"
}
# chain_upstream — upstream show-сервиса. Порт моста открыт, а связи ещё нет — ждёт до 12 с: между попытками
# переподключения show-сервис выжидает до 8 с (backoffMaxMs в modules/bridge/src/protocol.js). Порт моста закрыт —
# сервер ещё без плагина или секрета: ждать нечего.
chain_upstream() {
  local up i
  up=$(upstream_of "$(health)")
  if [ "$up" != open ] && port_open "$BRIDGE_PORT" && show_active; then
    for ((i = 0; i < 12; i++)); do
      sleep 1
      up=$(upstream_of "$(health)")
      [ "$up" = open ] && break
    done
  fi
  printf '%s' "$up"
}
# состояние цепочки после запуска сервиса: мост открыт — сервер уже с плагином и этим секретом
report_chain() {
  local up
  [ "$DRY" = 1 ] && return 0
  up=$(chain_upstream)
  if [ "$up" = open ]; then
    ok "цепочка работает: show-сервис связан с мостом плагина (upstream=open)"
  else
    note "show-сервис ждёт мост плагина (upstream=$up, порт моста $BRIDGE_PORT $(port_open "$BRIDGE_PORT" && echo открыт || echo закрыт)): сервер подхватит плагин и секрет при перезапуске — перезапустите его, когда удобно, затем --check"
  fi
}
PROD_BEFORE=""
prod_after() {
  local after
  after=$(port_info "$PROD_PORT")
  if [ "$(cut -d' ' -f1 <<< "$PROD_BEFORE")" = listening ]; then
    if [ "$after" = "$PROD_BEFORE" ]; then
      ok "боевой сервер не тронут: порт $PROD_PORT слушает тот же процесс (PID $(cut -d' ' -f2 <<< "$after"))"
    else
      say "ВНИМАНИЕ: на порту $PROD_PORT было «$PROD_BEFORE», стало «$after». Скрипт этот процесс не трогал — проверьте сервер."
      exit 3
    fi
  else
    note "порт $PROD_PORT по-прежнему: $(cut -d' ' -f1 <<< "$after")"
  fi
}
# activate ВЫПУСК ДЕЙСТВИЕ JAR — jar плагина из выпуска в plugins/ сервера (прежние — в backup/), current → выпуск
activate() {
  local id=$1 action=$2 jar=$3 pl="$PROD_DIR/plugins" f stamp new_sha owner same
  if [ "$DRY" = 1 ]; then
    printf '  [dry-run] jar %s из выпуска %s → %s (прежние jar плагина — копией в %s); %s → releases/%s\n' \
      "$jar" "$id" "$pl" "$PREFIX/backup" "$CURRENT" "$id"
    return 0
  fi
  [ -f "$REL_DIR/$id/plugin/$jar" ] || die "выпуск $id неполон: нет plugin/$jar"
  mkdir -p "$PREFIX/backup"
  new_sha=$(sha256sum "$REL_DIR/$id/plugin/$jar" | cut -d' ' -f1)
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  same=0
  if [ -f "$pl/$jar" ] && [ "$(sha256sum "$pl/$jar" | cut -d' ' -f1)" = "$new_sha" ]; then same=1; fi
  shopt -s nullglob
  # прежние копии плагина — по содержимому, под любым именем (MaincraftBridge.jar, переименованные руками)
  for f in "$pl"/*.jar; do
    our_jar "$f" || continue
    if [ "$f" = "$pl/$jar" ] && [ "$same" = 1 ]; then continue; fi
    cp -p "$f" "$PREFIX/backup/$stamp-$(basename "$f")"
    note "прежний $(basename "$f") — копия в $PREFIX/backup/$stamp-$(basename "$f")"
  done
  if [ "$same" = 0 ]; then
    owner=$(stat -c %u:%g "$pl")
    cp -f "$REL_DIR/$id/plugin/$jar" "$pl/.$jar.new"
    chmod 644 "$pl/.$jar.new"
    chown "$owner" "$pl/.$jar.new" 2> /dev/null || true
    # сервер может работать: jar подменяется переименованием, а работающий процесс держит прежний файл до перезапуска
    mv -f "$pl/.$jar.new" "$pl/$jar"
  fi
  for f in "$pl"/*.jar; do
    if [ "$f" != "$pl/$jar" ] && our_jar "$f"; then rm -f -- "$f"; fi
  done
  # копий прежних jar — не больше 10 последних. Имя копии начинается с времени UTC, глоб сортирует по имени — значит,
  # по времени. Только массив из глоба: пустой каталог даёт пустой массив (nullglob), а не «ls» текущего каталога
  local backups=("$PREFIX"/backup/*.jar)
  if [ "${#backups[@]}" -gt 10 ]; then
    for f in "${backups[@]:0:${#backups[@]}-10}"; do rm -f -- "$f"; done
  fi
  shopt -u nullglob
  ln -sfn "releases/$id" "$PREFIX/.current.new"
  mv -Tf "$PREFIX/.current.new" "$CURRENT"
  printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$action" "$id" >> "$HISTORY"
  ok "текущий выпуск: $id ($action); в $pl — $jar"
}

# --- проверки
say "== шоу-стек на боевой сервер: $([ "$ACTION" = install ] && echo "проверки (ничего не меняется)" || echo "$ACTION") =="
[ "$DRY" = 1 ] && note "режим --dry-run: только проверки и план"
[ "$(uname -s)" = Linux ] || fail "нужен Linux, сейчас $(uname -s)"
if command -v node >/dev/null 2>&1; then
  NODE_BIN=$(command -v node)
  NODE_MAJOR=$(node -e 'console.log(process.versions.node.split(".")[0])')
  if [ "$NODE_MAJOR" -ge 22 ]; then ok "Node.js $(node -v)"; else fail "нужен Node.js 22+, сейчас $(node -v)"; fi
else
  NODE_BIN=node
  fail "нет Node.js 22+ (https://nodejs.org или пакет nodejs)"
fi
if [ "$SYSTEMD" = 1 ] && [ "$ACTION" != check ]; then
  if [ "$IS_ROOT" != 1 ]; then fail "службе systemd нужен root: sudo, или --no-systemd (start.sh и stop.sh)"; fi
  if [ ! -d /run/systemd/system ] || ! command -v systemctl >/dev/null 2>&1; then fail "systemd не найден: запустите с --no-systemd (start.sh и stop.sh)"; fi
fi
if [ "$SYSTEMD" = 1 ] && [ "$ACTION" = install ]; then
  systemd_visible node "$NODE_BIN" "поставьте Node.js 22 в систему (пакет nodejs, например из NodeSource)"
  systemd_visible "каталог шоу-стека" "$PREFIX" "возьмите --prefix вне /home и /root"
fi
if [ ! -d "$PROD_DIR" ] && [ "$ACTION" = uninstall ]; then
  warn "каталога сервера $PROD_DIR нет: убирается только шоу-стек"
elif [ ! -d "$PROD_DIR" ]; then
  fail "--prod-dir: нет каталога $PROD_DIR"
elif [ ! -d "$PROD_DIR/plugins" ] && [ ! -f "$PROD_DIR/server.properties" ]; then
  fail "$PROD_DIR не похож на каталог сервера Paper: нет ни plugins/, ни server.properties"
else
  ok "каталог сервера: $PROD_DIR (владелец $(stat -c %U "$PROD_DIR"))"
  if [ ! -d "$PROD_DIR/plugins" ] && [ "$ACTION" = install ]; then note "plugins/ ещё нет: будет создан"; fi
fi
if inside "$PREFIX" "$PROD_DIR" || inside "$PROD_DIR" "$PREFIX"; then fail "--prefix $PREFIX и каталог сервера $PROD_DIR не должны быть один внутри другого"; fi
PROD_BEFORE=$(port_info "$PROD_PORT")
read -r PROD_STATE PROD_PID _ PROD_CWD <<< "$PROD_BEFORE"
if [ "$PROD_STATE" = listening ]; then
  if [ "$PROD_CWD" = "?" ]; then
    warn "порт $PROD_PORT слушает процесс, но чей — не видно (нужен root): не проверить, что это сервер из $PROD_DIR"
  elif [ "$(canon "$PROD_CWD")" != "$PROD_DIR" ]; then
    if [ "$ACTION" = uninstall ]; then warn "порт $PROD_PORT слушает процесс из $PROD_CWD, а не из $PROD_DIR"; else fail "порт $PROD_PORT слушает процесс из $PROD_CWD (PID $PROD_PID), а не из $PROD_DIR: --prod-dir или --prod-port не те"; fi
  else
    ok "сервер работает: порт $PROD_PORT, PID $PROD_PID — его скрипт не останавливает и не перезапускает"
    DETECTED_UNIT=$(unit_of "$PROD_PID")
    if [ -n "$DETECTED_UNIT" ] && [ -z "$PROD_UNIT" ] && [ "$ACTION" = install ]; then
      note "сервер запущен службой $DETECTED_UNIT.service: --prod-unit $DETECTED_UNIT передаст ему секрет моста через EnvironmentFile"
    fi
  fi
else
  note "сервер сейчас не запущен (порт $PROD_PORT свободен): плагин и секрет он подхватит при запуске"
fi
if [ -n "$PROD_UNIT" ] && [ "$ACTION" = install ]; then
  if ! command -v systemctl >/dev/null 2>&1 || ! systemctl cat "$PROD_UNIT.service" >/dev/null 2>&1; then
    fail "--prod-unit: нет юнита $PROD_UNIT.service"
  else
    WD=$(systemctl show "$PROD_UNIT.service" -p WorkingDirectory --value 2>/dev/null || true)
    if [ -n "$WD" ] && [ "$(canon "$WD")" != "$PROD_DIR" ]; then
      fail "--prod-unit: у $PROD_UNIT.service WorkingDirectory=$WD, а сервер — $PROD_DIR"
    else
      ok "юнит сервера: $PROD_UNIT.service — дополнение EnvironmentFile, без перезапуска"
    fi
  fi
fi
# мост плагина: порт из конфига плагина на сервере (есть после первого запуска с плагином), иначе по умолчанию
PLUGIN_CONF="$PROD_DIR/plugins/MaincraftBridge/config.yml"
BRIDGE_PORT=""
BRIDGE_HOST=""
if [ -f "$PLUGIN_CONF" ]; then
  BRIDGE_PORT=$(sed -n 's/^  port: \([0-9]*\)\s*$/\1/p' "$PLUGIN_CONF" | head -n 1)
  BRIDGE_HOST=$(sed -n 's/^  host: \(.*\)$/\1/p' "$PLUGIN_CONF" | head -n 1 | tr -d "\"' ")
fi
[ -n "$BRIDGE_PORT" ] || BRIDGE_PORT=8765
case "${BRIDGE_HOST:-127.0.0.1}" in
  127.0.0.1 | localhost | 0.0.0.0 | ::) ;;
  *) warn "мост плагина слушает $BRIDGE_HOST (plugins/MaincraftBridge/config.yml), а show-сервис подключается к 127.0.0.1" ;;
esac
read -r BSTATE BPID _ BCWD <<< "$(port_info "$BRIDGE_PORT")"
if [ "$ACTION" = uninstall ] || [ "$ACTION" = rollback ]; then
  : # мост — дело сервера: откат и удаление его не касаются
elif [ "$BSTATE" != listening ]; then
  ok "порт моста $BRIDGE_PORT свободен: мост откроется, когда сервер запустится с плагином и секретом"
elif [ "$BPID" = "${PROD_PID:-}" ]; then
  ok "мост плагина уже работает: порт $BRIDGE_PORT, PID сервера $BPID"
else
  fail "порт моста $BRIDGE_PORT занят другим процессом (PID $BPID, $BCWD): освободите его или задайте bridge.port в $PLUGIN_CONF"
fi
if [ "$ACTION" = install ]; then
  read -r HSTATE HPID _ HCWD <<< "$(port_info "$HTTP_PORT")"
  if [ "$HSTATE" != listening ]; then
    ok "порт show-сервиса $HTTP_PORT свободен"
  elif [ "$HCWD" != "?" ] && inside "$(canon "$HCWD")" "$PREFIX"; then
    ok "порт $HTTP_PORT — у show-сервиса этой установки (PID $HPID): обновление его перезапустит"
  else
    fail "порт $HTTP_PORT занят (PID $HPID, $HCWD): --http-port N"
  fi
  # плагин: --plugin-jar, свежий jar из build/libs или сборка из исходников
  if [ -n "$PLUGIN_JAR" ]; then
    if [ -f "$PLUGIN_JAR" ]; then PLUGIN_JAR=$(canon "$PLUGIN_JAR"); else fail "--plugin-jar: нет файла $PLUGIN_JAR"; fi
    case "$(basename "$PLUGIN_JAR")" in MaincraftBridge-*.jar) ;; *) fail "--plugin-jar: ожидался MaincraftBridge-<версия>.jar, получено $(basename "$PLUGIN_JAR")" ;; esac
    if [ -f "$PLUGIN_JAR" ] && ! our_jar "$PLUGIN_JAR"; then fail "--plugin-jar: в $(basename "$PLUGIN_JAR") нет плагина MaincraftBridge ($PLUGIN_CLASS)"; fi
  elif PLUGIN_STATE=$("$ROOT/scripts/build-plugin.sh" --check); then
    PLUGIN_JAR=$PLUGIN_STATE
  elif [ "$BUILD" = 0 ]; then
    fail "$PLUGIN_STATE: соберите плагин (scripts/build-plugin.sh) или передайте --plugin-jar"
  else
    BUILD_PLUGIN=1
    BUILD_AS=$(stat -c %U "$ROOT/server-pack/paper-plugin")
    # тот же выбор JDK, что у сборки: JAVA_HOME, если там JDK 21+, иначе javac из PATH (под sudo JAVA_HOME бывает старым)
    if ! BUILD_JDK=$("$ROOT/scripts/build-plugin.sh" --jdk); then
      fail "$PLUGIN_STATE, а для сборки $BUILD_JDK — или --plugin-jar"
    elif [ "$(id -un)" != "$BUILD_AS" ] && { [ "$IS_ROOT" != 1 ] || ! command -v runuser >/dev/null 2>&1; }; then
      fail "$PLUGIN_STATE, а рабочая копия принадлежит $BUILD_AS: соберите плагин от него (scripts/build-plugin.sh) или --plugin-jar"
    else
      note "$PLUGIN_STATE — плагин будет собран: scripts/build-plugin.sh от $BUILD_AS (тесты JUnit, Paper — из той же сборки)"
      note "сборка: $BUILD_JDK"
    fi
  fi
  if [ -n "$PLUGIN_JAR" ] && [ -f "$PLUGIN_JAR" ]; then ok "плагин: $(basename "$PLUGIN_JAR")"; fi
  PARENT=$(dirname "$PREFIX")
  while [ ! -d "$PARENT" ]; do PARENT=$(dirname "$PARENT"); done
  FREE_KB=$(df -Pk "$PARENT" | awk 'NR==2 {print $4}')
  if [ "${FREE_KB:-0}" -ge $((200 * 1024)) ]; then ok "свободно $((FREE_KB / 1024)) МБ под $PARENT"; else fail "нужно ≥ 200 МБ свободного места под $PARENT, есть $((${FREE_KB:-0} / 1024)) МБ"; fi
  if [ "$SYSTEMD" = 1 ] && [ "$IS_ROOT" = 1 ] && ! id "$SVC_USER" >/dev/null 2>&1 && ! command -v useradd >/dev/null 2>&1; then fail "нет useradd для пользователя службы $SVC_USER"; fi
elif [ "$INSTALLED" != 1 ]; then
  case "$ACTION" in check) WHAT=проверять ;; rollback) WHAT=откатывать ;; *) WHAT=убирать ;; esac
  fail "в $PREFIX нет шоу-стека (нет $MARKER или он удалён): $WHAT нечего"
fi
if [ "$FAILS" -gt 0 ]; then
  say "проверки не пройдены: $FAILS — ничего не изменено"
  exit 1
fi

# --- проверка цепочки: сервис, jar в plugins/, процесс сервера с этим jar и секретом
if [ "$ACTION" = check ]; then
  PROBLEMS=0
  problem() {
    printf '  ✗ %s\n' "$*"
    PROBLEMS=$((PROBLEMS + 1))
  }
  CUR=$(current_release)
  JAR=$(release_get "$CUR" plugin)
  if [ -z "$CUR" ] || [ -z "$JAR" ]; then
    problem "нет текущего выпуска в $REL_DIR"
  elif [ ! -f "$PROD_DIR/plugins/$JAR" ]; then
    problem "в $PROD_DIR/plugins нет $JAR из выпуска $CUR"
  elif [ "$(sha256sum "$PROD_DIR/plugins/$JAR" | cut -d' ' -f1)" != "$(release_get "$CUR" plugin_sha256)" ]; then
    problem "$PROD_DIR/plugins/$JAR не совпадает с выпуском $CUR (SHA-256): поставьте заново или --rollback"
  else
    ok "в plugins/ — $JAR из выпуска $CUR (SHA-256 сверен)"
  fi
  EXTRA=""
  for f in "$PROD_DIR"/plugins/*.jar; do
    if [ -f "$f" ] && [ "$f" != "$PROD_DIR/plugins/$JAR" ] && our_jar "$f"; then EXTRA="$EXTRA $(basename "$f")"; fi
  done
  if [ -n "$EXTRA" ]; then problem "в plugins/ есть ещё копии плагина:$EXTRA — Paper загрузит только одну: установка заново уберёт их (с копией в backup/)"; fi
  if [ "$PROD_STATE" = listening ] && [ "$PROD_CWD" != "?" ]; then
    case "$(proc_secret_state "$PROD_PID")" in
      same) ok "сервер (PID $PROD_PID) запущен с секретом моста этой установки" ;;
      none) problem "сервер (PID $PROD_PID) запущен без MAINCRAFT_BRIDGE_SECRET: передайте ему $PREFIX/bridge.env и перезапустите" ;;
      other) problem "сервер (PID $PROD_PID) запущен с другим MAINCRAFT_BRIDGE_SECRET, чем в $PREFIX/bridge.env: перезапустите его с bridge.env" ;;
      *) warn "окружение сервера не прочитать (нужен root): секрет моста не сверить" ;;
    esac
    if [ -n "$JAR" ] && [ -f "$PROD_DIR/plugins/$JAR" ]; then
      case "$(jar_held "$PROD_PID" "$PROD_DIR/plugins/$JAR")" in
        same) ok "сервер работает с этим jar плагина (открыт процессом $PROD_PID)" ;;
        old) problem "сервер работает с прежним jar плагина: новый он подхватит при перезапуске" ;;
        none) problem "сервер не держит открытым ни один jar плагина — плагин не загружен: смотрите $PROD_DIR/logs/latest.log" ;;
        *) warn "открытые файлы сервера не прочитать (нужен root): с каким jar он работает, не сверить" ;;
      esac
    fi
  else
    problem "сервер не запущен (порт $PROD_PORT свободен) или не виден без root"
  fi
  if show_active; then ok "show-сервис работает"; else problem "show-сервис не запущен: $([ "$SYSTEMD" = 1 ] && echo "systemctl start $UNIT_SHOW" || echo "$PREFIX/start.sh")"; fi
  UP=$(chain_upstream)
  if [ "$UP" = open ]; then ok "цепочка: show-сервис связан с мостом плагина (upstream=open)"; else problem "show-сервис не связан с мостом плагина: upstream=${UP:-нет ответа} на 127.0.0.1:$HTTP_PORT"; fi
  if [ "$PROBLEMS" = 0 ]; then
    say "== цепочка работает: сервер ↔ плагин ↔ show-сервис =="
    exit 0
  fi
  say "== цепочка не работает: $PROBLEMS — см. выше =="
  exit 1
fi

# --- откат: jar прежнего выпуска в plugins/ и его код show-сервиса; сервер подхватит jar при перезапуске
if [ "$ACTION" = rollback ]; then
  PREV=$(previous_release)
  CUR=$(current_release)
  [ -n "$PREV" ] || die "вернуть некуда: в $REL_DIR нет прежнего выпуска (--releases — список)"
  say "== откат: $CUR → $PREV =="
  activate "$PREV" rollback "$(release_get "$PREV" plugin)"
  restart_show
  report_chain
  prod_after
  say "== откат готов$([ "$DRY" = 1 ] && echo " (dry-run: ничего не изменено)"): текущий выпуск $PREV; jar плагина сервер подхватит при перезапуске; повторный --rollback вернёт $CUR =="
  exit 0
fi

# --- удаление: служба, выпуски, jar из plugins/ (в копию); секреты, state/, копии jar — без --purge остаются
if [ "$ACTION" = uninstall ]; then
  say "== удаление шоу-стека из $PREFIX$([ "$PURGE" = 1 ] && echo " целиком (--purge)") =="
  if [ "$SYSTEMD" = 1 ]; then
    f="/etc/systemd/system/$UNIT_SHOW.service"
    if [ -f "$f" ] && grep -qF "WorkingDirectory=$PREFIX/" "$f"; then
      run systemctl disable --now "$UNIT_SHOW.service" || warn "$UNIT_SHOW: systemctl disable --now вернул ошибку"
      run rm -f "$f"
    elif [ -f "$f" ]; then
      warn "$f — от другого каталога, не трогаем"
    fi
    DROPIN="/etc/systemd/system/${PROD_UNIT:-?}.service.d/maincraft-bridge.conf"
    if [ -n "$PROD_UNIT" ] && [ -f "$DROPIN" ] && grep -qF "$PREFIX/bridge.env" "$DROPIN"; then
      run rm -f "$DROPIN"
      note "дополнение $DROPIN убрано: при следующем перезапуске сервер запустится без секрета моста — мост не откроется, сервер работает как обычно"
    fi
    run systemctl daemon-reload
  elif [ -x "$PREFIX/stop.sh" ]; then
    run "$PREFIX/stop.sh"
  fi
  if [ "$DRY" = 1 ]; then
    note "[dry-run] jar плагина из $PROD_DIR/plugins (по содержимому, под любым именем) — копией в $PREFIX/backup и из plugins/ убрать"
  else
    STAMP=$(date -u +%Y%m%dT%H%M%SZ)
    mkdir -p "$PREFIX/backup"
    shopt -s nullglob
    for f in "$PROD_DIR"/plugins/*.jar; do
      our_jar "$f" || continue
      cp -p "$f" "$PREFIX/backup/$STAMP-$(basename "$f")"
      rm -f -- "$f"
      note "$(basename "$f") убран из plugins/ (копия — $PREFIX/backup/$STAMP-$(basename "$f")); сервер работает с ним до перезапуска"
    done
    shopt -u nullglob
  fi
  if [ "$PURGE" = 1 ]; then
    if [ -z "$PROD_UNIT" ]; then warn "если скрипт запуска сервера читает $PREFIX/bridge.env, уберите эту строку до перезапуска: файла больше не будет"; fi
    # метка установки — в самом каталоге: кто создал пользователя службы, узнаём до того, как каталог удалён
    USER_CREATED=$(marker_get user_created)
    run rm -rf --one-file-system -- "${PREFIX:?}"
    if [ "$SYSTEMD" = 1 ] && id "$SVC_USER" >/dev/null 2>&1; then
      if [ "$USER_CREATED" != 1 ]; then
        note "пользователь службы $SVC_USER остался: его создал не этот скрипт"
      elif run userdel "$SVC_USER"; then
        [ "$DRY" = 1 ] || note "пользователь службы $SVC_USER удалён (его создал этот скрипт)"
      else
        warn "userdel $SVC_USER не удался: уберите пользователя службы вручную"
      fi
    fi
  else
    for x in "$REL_DIR" "$CURRENT" "$PREFIX/start.sh" "$PREFIX/stop.sh" "$PREFIX/run"; do
      if [ -e "$x" ] || [ -L "$x" ]; then run rm -rf --one-file-system -- "${x:?}"; fi
    done
    if [ "$DRY" != 1 ]; then printf 'uninstalled=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$PREFIX/$MARKER"; fi
  fi
  prod_after
  say "== шоу-стек убран$([ "$DRY" = 1 ] && echo " (dry-run: ничего не изменено)") =="
  if [ "$PURGE" = 1 ]; then
    say "  каталог $PREFIX удалён целиком; конфиг плагина $PROD_DIR/plugins/MaincraftBridge/ сервер оставил себе"
  else
    say "  в $PREFIX остались секреты (show.env, bridge.env), отзыв токенов, state/, логи и копии jar (backup/):"
    say "  повторная установка их подхватит; удалить и их — --uninstall --purge"
  fi
  exit 0
fi

# --- установка
if [ "$BUILD_PLUGIN" = 1 ]; then
  say "== сборка плагина из исходников =="
  if [ "$DRY" = 1 ]; then
    note "[dry-run] scripts/build-plugin.sh от $BUILD_AS"
    PLUGIN_JAR="$ROOT/server-pack/paper-plugin/build/libs/MaincraftBridge-$(sed -n 's/^version = "\(.*\)"$/\1/p' "$ROOT/server-pack/paper-plugin/build.gradle.kts" | head -n 1).jar"
  else
    if [ "$(id -un)" = "$BUILD_AS" ]; then
      "$ROOT/scripts/build-plugin.sh"
    else
      runuser -u "$BUILD_AS" -- env "PATH=$PATH" "$ROOT/scripts/build-plugin.sh"
    fi
    PLUGIN_JAR=$("$ROOT/scripts/build-plugin.sh" --check) || die "после сборки плагин не свежий: $PLUGIN_JAR"
    ok "плагин собран: $(basename "$PLUGIN_JAR")"
  fi
fi
say "== установка в $PREFIX =="
OLD_INSTALLED=$(marker_get installed)
USER_CREATED=$(marker_get user_created)
run mkdir -p "$REL_DIR" "$PREFIX/state" "$PREFIX/logs" "$PREFIX/backup"
if [ "$SYSTEMD" = 0 ]; then run mkdir -p "$PREFIX/run"; fi
if [ "$SYSTEMD" = 1 ] && ! id "$SVC_USER" >/dev/null 2>&1; then
  run useradd --system --home-dir "$PREFIX" --no-create-home --shell /usr/sbin/nologin "$SVC_USER"
  USER_CREATED=1
fi
PLUGIN_BASE=$(basename "$PLUGIN_JAR")
SHOW_SHA=$(tree_sha "$ROOT")
if [ "$BUILD_PLUGIN" = 1 ] && [ "$DRY" = 1 ]; then
  PLUGIN_SHA=planned # jar соберётся заново: каким будет выпуск, до сборки не известно
else
  PLUGIN_SHA=$(sha256sum "$PLUGIN_JAR" | cut -d' ' -f1)
fi
PLUGIN_CFG="" # конфиг плагина принадлежит серверу: в выпуск не входит
CONTENT=$(printf '%s %s %s\n' "$SHOW_SHA" "$PLUGIN_BASE" "$PLUGIN_SHA" | sha256sum | cut -c1-12)
CUR_ID=$(current_release)
REL_ID=$(release_by_content "$CONTENT")
if [ -n "$REL_ID" ] && [ "$REL_ID" = "$CUR_ID" ]; then
  REL_ACTION=reinstall
  note "код тот же, что в текущем выпуске $REL_ID: новый выпуск не нужен"
elif [ -n "$REL_ID" ]; then
  REL_ACTION=update
  note "код тот же, что в выпуске $REL_ID: он и станет текущим"
else
  REL_T=$(date -u +%Y%m%dT%H%M%SZ)
  while [ "$DRY" != 1 ] && compgen -G "$REL_DIR/$REL_T-*" > /dev/null; do
    sleep 1
    REL_T=$(date -u +%Y%m%dT%H%M%SZ)
  done
  REL_ID="$REL_T-$CONTENT"
  REL_ACTION=$([ "$INSTALLED" = 1 ] && echo update || echo install)
  if [ "$DRY" = 1 ]; then
    note "[dry-run] выпуск $REL_ID → $REL_DIR/$REL_ID: plugin/$PLUGIN_BASE, show/ — modules/ (без test/ и node_modules/), $(show_scripts); RELEASE"
  else
    rm -rf -- "${REL_DIR:?}"/.new.*
    make_release "$REL_ID"
    ok "выпуск $REL_ID собран: плагин $PLUGIN_BASE, код show-сервиса $(cut -c1-12 <<< "$SHOW_SHA") (копии сверены по SHA-256)"
  fi
fi

# секреты: новые при первой установке, прежние при обновлении; в вывод не попадают
old_in() { [ -f "$PREFIX/$1" ] && sed -n "s/^$2=//p" "$PREFIX/$1" | head -n 1 || true; }
BRIDGE_SECRET=$(old_in bridge.env MAINCRAFT_BRIDGE_SECRET)
[ -n "$BRIDGE_SECRET" ] || BRIDGE_SECRET=$(old_secret MAINCRAFT_BRIDGE_SECRET)
API_SECRET=$(old_secret SHOW_API_SECRET)
[ -n "$BRIDGE_SECRET" ] || BRIDGE_SECRET=$(node "$ROOT/scripts/bridge-token.mjs" --gen-secret)
[ -n "$API_SECRET" ] || API_SECRET=$(node "$ROOT/scripts/bridge-token.mjs" --gen-secret)
[ -n "$STREAMER" ] || STREAMER=$(old_in bridge.env MAINCRAFT_STREAMER)
LEDGER_FILE=$(old_or SHOW_DONATIONS_LEDGER_FILE "$PREFIX/state/donations-ledger.jsonl")
BLOCKLIST_FILE=$(old_or SHOW_MODERATION_BLOCKLIST_FILE "$PREFIX/state/moderation-blocklist.json")
MOD_JOURNAL_FILE=$(old_or SHOW_MODERATION_JOURNAL_FILE "$PREFIX/state/moderation-journal.jsonl")
BRIDGE_KEEP=$(keep_lines "$PREFIX/bridge.env" 'MAINCRAFT_BRIDGE_SECRET|MAINCRAFT_STREAMER')
SHOW_KEEP=$(keep_lines "$PREFIX/show.env" 'SHOW_API_SECRET|MAINCRAFT_BRIDGE_SECRET|SHOW_BRIDGE_URL|SHOW_HTTP_HOST|SHOW_HTTP_PORT|SHOW_REVOKED_TOKENS_FILE|SHOW_DONATIONS_LEDGER_FILE|SHOW_MODERATION_BLOCKLIST_FILE|SHOW_MODERATION_JOURNAL_FILE')
kept bridge.env "$BRIDGE_KEEP"
kept show.env "$SHOW_KEEP"
put_secret "$PREFIX/bridge.env" <<EOF
# секрет моста для боевого сервера: окружение процесса Paper (EnvironmentFile или set -a; . этот файл; set +a)
MAINCRAFT_BRIDGE_SECRET=$BRIDGE_SECRET
${STREAMER:+MAINCRAFT_STREAMER=$STREAMER}
# — свои настройки (MAINCRAFT_DONATIONS_TRIGGER_GAMEPLAY, MAINCRAFT_DONATIONS_SHOW_TEXT_IN_WORLD, MAINCRAFT_MODE…) ниже: обновление их не трогает
$BRIDGE_KEEP
EOF
put_secret "$PREFIX/show.env" <<EOF
# show-сервис боевого сервера (docs/WEB_API.md); секреты — только здесь, права 600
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
unset BRIDGE_SECRET API_SECRET SHOW_KEEP BRIDGE_KEEP
# bridge.env читает процесс сервера: группа — владельца каталога сервера, права 640
PROD_GROUP=$(stat -c %G "$PROD_DIR")
run chgrp "$PROD_GROUP" "$PREFIX/bridge.env"
run chmod 640 "$PREFIX/bridge.env"
if [ ! -f "$PREFIX/revoked-tokens" ]; then
  put "$PREFIX/revoked-tokens" 644 <<EOF
# Отозванные токены show-сервиса: номер токена (jti) по одному в строке, после # — комментарий.
# Сервис перечитывает файл сам и сразу закрывает соединения с этими токенами. Номер печатает bridge-token.mjs.
EOF
fi

if [ "$SYSTEMD" = 1 ]; then
  put "/etc/systemd/system/$UNIT_SHOW.service" 644 <<EOF
# шоу-стек боевого сервера (scripts/deploy-show-linux.sh): show-сервис — оверлей OBS, REST и WS на $HTTP_HOST:$HTTP_PORT
[Unit]
Description=maincraft: show-сервис боевого сервера (порт $HTTP_PORT)
After=network-online.target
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
# сервис уступает серверу Minecraft: потолки памяти и CPU, половинный вес CPU и диска
MemoryMax=512M
MemorySwapMax=0
CPUQuota=50%
CPUWeight=50
IOWeight=50
Nice=5
OOMScoreAdjust=300
TasksMax=256
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$PREFIX/state $PREFIX/logs

[Install]
WantedBy=multi-user.target
EOF
  if [ -n "$PROD_UNIT" ]; then
    run mkdir -p "/etc/systemd/system/$PROD_UNIT.service.d"
    put "/etc/systemd/system/$PROD_UNIT.service.d/maincraft-bridge.conf" 644 <<EOF
# scripts/deploy-show-linux.sh: секрет моста MaincraftBridge — в окружение сервера (подхватится при перезапуске);
# «-»: без файла (шоу-стек убран) сервер запускается как обычно, мост плагина просто не откроется
[Service]
EnvironmentFile=-$PREFIX/bridge.env
EOF
  fi
else
  put "$PREFIX/start.sh" 755 <<EOF
#!/usr/bin/env bash
# show-сервис боевого сервера без systemd (scripts/deploy-show-linux.sh): порт $HTTP_PORT
set -euo pipefail
P="\$(cd "\$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
if [ -f "\$P/run/show.pid" ] && kill -0 "\$(cat "\$P/run/show.pid")" 2>/dev/null; then echo "show уже запущен (PID \$(cat "\$P/run/show.pid"))"; exit 0; fi
(cd "\$P/current/show" && exec nice -n 5 nohup $NODE_BIN "\$P/current/show/scripts/show-service.mjs" --env "\$P/show.env" >> "\$P/logs/show.log" 2>&1 < /dev/null) &
echo \$! > "\$P/run/show.pid"
echo "show: PID \$(cat "\$P/run/show.pid"), лог \$P/logs/show.log"
EOF
  put "$PREFIX/stop.sh" 755 <<'EOF'
#!/usr/bin/env bash
# show-сервис боевого сервера без systemd: остановка своего PID из run/ (сервер Minecraft не трогается)
set -uo pipefail
P="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
f="$P/run/show.pid"
[ -f "$f" ] || exit 0
pid=$(cat "$f")
if kill -0 "$pid" 2>/dev/null && case "$(readlink -f "/proc/$pid/cwd")/" in "$P"/*) true ;; *) false ;; esac; then
  kill -TERM "$pid"
  for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  kill -0 "$pid" 2>/dev/null && echo "show: PID $pid не остановился за 30 с" || echo "show: остановлен"
fi
rm -f "$f"
EOF
fi
activate "$REL_ID" "$REL_ACTION" "$PLUGIN_BASE"
if [ "$DRY" != 1 ]; then prune_releases; fi
put "$PREFIX/$MARKER" 644 <<EOF
installed=${OLD_INSTALLED:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}
updated=$(date -u +%Y-%m-%dT%H:%M:%SZ)
prod_dir=$PROD_DIR
prod_port=$PROD_PORT
prod_unit=$PROD_UNIT
http_host=$HTTP_HOST
http_port=$HTTP_PORT
bridge_port=$BRIDGE_PORT
systemd=$SYSTEMD
user=$SVC_USER
user_created=${USER_CREATED:-0}
EOF
if [ "$SYSTEMD" = 1 ]; then
  run chown "$SVC_USER:$SVC_USER" "$PREFIX/show.env" "$PREFIX/state" "$PREFIX/logs"
  run systemctl daemon-reload
  run systemctl enable "$UNIT_SHOW"
fi
restart_show
report_chain
prod_after

say "== готово$([ "$DRY" = 1 ] && echo " (dry-run: ничего не изменено)") =="
say "  сервер:       $PROD_DIR (порт $PROD_PORT); плагин $PLUGIN_BASE в plugins/ — подхватится при перезапуске сервера"
if [ -n "$PROD_UNIT" ]; then
  say "  секрет моста: юнит $PROD_UNIT.service читает $PREFIX/bridge.env (EnvironmentFile); перезапуск — когда удобно: systemctl restart $PROD_UNIT"
else
  say "  секрет моста: в скрипте запуска сервера перед java — set -a; . $PREFIX/bridge.env; set +a (или --prod-unit ИМЯ для службы)"
fi
say "  после перезапуска сервера: sudo $ROOT/scripts/deploy-show-linux.sh --check --prefix $PREFIX"
say "  мост плагина: ws://127.0.0.1:$BRIDGE_PORT/bridge (режим clean по умолчанию: /bridge mode show в консоли)"
say "  show-сервис:  http://$HTTP_HOST:$HTTP_PORT (оверлей /overlay, REST /api/v1, WS /api/v1/bridge; docs/WEB_API.md)"
say "  токен OBS:    sudo sh -c 'set -a; . $PREFIX/show.env; $NODE_BIN $PREFIX/current/show/scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 90d --overlay-url http://127.0.0.1:$HTTP_PORT'"
say "  отзыв токена: номер (jti) строкой в $PREFIX/revoked-tokens — сервис закроет такие соединения сам"
say "  управление:   $([ "$SYSTEMD" = 1 ] && echo "systemctl start|stop|status $UNIT_SHOW" || echo "$PREFIX/start.sh, $PREFIX/stop.sh")"
say "  выпуск:       $REL_ID ($REL_ACTION); список — --releases, вернуть прежний — --rollback, убрать — --uninstall"
