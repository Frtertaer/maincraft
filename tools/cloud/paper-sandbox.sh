#!/usr/bin/env bash
# Тест-сервер Paper для облака (Linux): аналог setup-server.ps1 + start-server.ps1.
# Сервер работает в КОПИИ server/ вне репозитория, поэтому мир, логи и usercache
# в git не меняются. Нужны java 21, curl, node и сетевой доступ к fill.papermc.io,
# fill-data.papermc.io и piston-data.mojang.com.
#
#   tools/cloud/paper-sandbox.sh start    скачать Paper (с проверкой SHA-256), запустить, дождаться "Done"
#   tools/cloud/paper-sandbox.sh stop     корректно остановить (SIGTERM, мир сохраняется)
#   tools/cloud/paper-sandbox.sh status   запущен ли сервер
#   tools/cloud/paper-sandbox.sh log [N]  последние N строк лога (по умолчанию 40)
#   tools/cloud/paper-sandbox.sh reset    остановить и удалить песочницу (следующий start скопирует мир заново)
#
# Переменные: MC_VERSION (1.21.1), PAPER_BUILD (133), PAPER_XMX (3G),
#             PAPER_HOME (~/.cache/maincraft/paper): там кэш jar и песочница.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MC_VERSION="${MC_VERSION:-1.21.1}"
PAPER_BUILD="${PAPER_BUILD:-133}"
PAPER_XMX="${PAPER_XMX:-3G}"
PAPER_HOME="${PAPER_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/maincraft/paper}"
SANDBOX="$PAPER_HOME/sandbox"
JAR_CACHE="$PAPER_HOME/paper-$MC_VERSION-$PAPER_BUILD.jar"
LOG="$SANDBOX/server.log"
PIDF="$SANDBOX/server.pid"
UA="maincraft-cloud-sandbox/1.0"

alive() { [[ -f "$PIDF" ]] && kill -0 "$(cat "$PIDF")" 2>/dev/null; }

fetch_jar() {
  [[ -s "$JAR_CACHE" ]] && return 0
  mkdir -p "$PAPER_HOME"
  local meta url sha tmp
  meta="$(curl -fsS -m 30 -A "$UA" "https://fill.papermc.io/v3/projects/paper/versions/$MC_VERSION/builds/$PAPER_BUILD")"
  url="$(node -e 'const d=JSON.parse(process.argv[1]).downloads["server:default"]; console.log(d.url)' "$meta")"
  sha="$(node -e 'const d=JSON.parse(process.argv[1]).downloads["server:default"]; console.log(d.checksums.sha256)' "$meta")"
  [[ "$url" == https://* && "$sha" =~ ^[a-f0-9]{64}$ ]] || { echo "bad Paper API answer" >&2; return 1; }
  tmp="$JAR_CACHE.download"
  echo "Downloading Paper $MC_VERSION build $PAPER_BUILD..."
  curl -fsS -m 600 -A "$UA" -o "$tmp" "$url"
  echo "$sha  $tmp" | sha256sum -c --quiet - || { rm -f "$tmp"; echo "SHA-256 mismatch" >&2; return 1; }
  mv "$tmp" "$JAR_CACHE"
}

prepare_sandbox() {
  mkdir -p "$SANDBOX"
  # Конфиги копируются при каждом старте (берутся свежие из репозитория).
  local f
  for f in eula.txt server.properties bukkit.yml spigot.yml commands.yml help.yml permissions.yml \
           ops.json whitelist.json banned-ips.json banned-players.json; do
    [[ -f "$REPO/server/$f" ]] && cp "$REPO/server/$f" "$SANDBOX/$f"
  done
  [[ -d "$REPO/server/config" ]] && cp -r "$REPO/server/config" "$SANDBOX/"
  # Миры и плагины копируются только в пустую песочницу: прогресс между стартами сохраняется до reset.
  for f in world world_nether world_the_end plugins; do
    if [[ -d "$REPO/server/$f" && ! -e "$SANDBOX/$f" ]]; then cp -r "$REPO/server/$f" "$SANDBOX/"; fi
  done
  rm -f "$SANDBOX"/world*/session.lock
  cp "$JAR_CACHE" "$SANDBOX/paper.jar"
}

cmd_start() {
  if alive; then echo "already running (pid $(cat "$PIDF"))"; return 0; fi
  grep -q '^eula=true' "$REPO/server/eula.txt" || { echo "server/eula.txt: EULA не принят" >&2; return 1; }
  fetch_jar
  prepare_sandbox
  (cd "$SANDBOX" && exec setsid nohup java -Xms1G "-Xmx$PAPER_XMX" -jar "$SANDBOX/paper.jar" --nogui \
      >"$LOG" 2>&1 </dev/null) &
  echo $! >"$PIDF"
  local i
  for ((i = 0; i < 150; i++)); do
    if grep -q 'Done (' "$LOG" 2>/dev/null; then
      echo "Paper ready on 127.0.0.1:25565 (pid $(cat "$PIDF"), sandbox $SANDBOX)"
      return 0
    fi
    if ! alive; then echo "Paper exited during startup:" >&2; tail -30 "$LOG" >&2; return 1; fi
    sleep 2
  done
  echo "Paper not ready after 300s:" >&2; tail -30 "$LOG" >&2; return 1
}

cmd_stop() {
  if ! alive; then echo "not running"; rm -f "$PIDF"; return 0; fi
  local pid i; pid="$(cat "$PIDF")"
  kill -TERM "$pid"
  for ((i = 0; i < 60; i++)); do
    kill -0 "$pid" 2>/dev/null || { echo "stopped"; rm -f "$PIDF"; return 0; }
    sleep 1
  done
  echo "no clean shutdown in 60s, killing" >&2; kill -KILL "$pid" 2>/dev/null || true; rm -f "$PIDF"
}

case "${1:-}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  status) if alive; then echo "running (pid $(cat "$PIDF"))"; else echo "not running"; fi ;;
  log) tail -n "${2:-40}" "$LOG" ;;
  reset) cmd_stop; rm -rf "$SANDBOX"; echo "sandbox removed" ;;
  *) sed -n '2,14p' "$0"; exit 2 ;;
esac
