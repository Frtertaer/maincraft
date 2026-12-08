#!/usr/bin/env bash
# Запуск Paper с мостом MaincraftBridge в контейнере (docs/SERVER_PACK.md). Подкоманды:
#   run (по умолчанию)   подготовить /data и запустить сервер
#   prepare              только подготовить /data: eula.txt, server.properties по умолчанию, плагин из образа
#   health               ответ моста на /health (для HEALTHCHECK)
#   console <команда>    передать команду в консоль сервера
#   backup               save-off → save-all flush → архив мира → save-on
#
# Переменные:
#   EULA=TRUE                     согласие с Minecraft EULA (https://aka.ms/MinecraftEULA); без него сервер не стартует
#   MAINCRAFT_BRIDGE_SECRET       секрет моста, не меньше 32 байт (scripts/bridge-token.mjs --gen-secret)
#   MEMORY=4G                     куча JVM (-Xms = -Xmx)
#   JVM_FLAGS                     заменить флаги JVM по умолчанию (флаги Aikar для G1, их рекомендует PaperMC)
#   BRIDGE_PORT=8765              порт моста для health (должен совпадать с bridge.port в config.yml плагина)
#   BACKUP_KEEP=7                 сколько архивов хранить в /data/backups
#   STOP_TIMEOUT=80               сколько секунд ждать выхода после stop, прежде чем послать Java SIGTERM
#   PAPER_HOME, PAPER_JAR, PLUGIN_JAR, DATA   пути (в образе заданы; меняются для проверки вне Docker)
set -euo pipefail
# docker exec запускает подкоманды с umask 0000: без этого backups/ и архивы мира были бы доступны всем на запись
umask 027

PAPER_HOME="${PAPER_HOME:-/opt/paper}"
PAPER_JAR="${PAPER_JAR:-$PAPER_HOME/paper.jar}"
if [[ -z "${PLUGIN_JAR:-}" ]]; then
  for f in /opt/maincraft/MaincraftBridge-*.jar; do
    [[ -f "$f" ]] && PLUGIN_JAR="$f" && break
  done
fi
PLUGIN_JAR="${PLUGIN_JAR:-}"
DATA="${DATA:-/data}"
CONSOLE="$DATA/.console"
BRIDGE_PORT="${BRIDGE_PORT:-8765}"

log() { printf '[entrypoint] %s\n' "$*" >&2; }

health() {
  # bash /dev/tcp: в образе JRE нет curl
  exec 3<>"/dev/tcp/127.0.0.1/$BRIDGE_PORT" || exit 1
  printf 'GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n' >&3
  local reply
  reply="$(timeout 5 cat <&3 || true)"
  exec 3<&-
  [[ "$reply" == "HTTP/1.1 200"* && "$reply" == *'"ok":true'* ]]
}

console() {
  [[ $# -gt 0 ]] || { log "нужна команда: console <команда>"; exit 2; }
  [[ -e "$CONSOLE" ]] || { log "сервер не запущен через entrypoint (нет $CONSOLE)"; exit 1; }
  printf '%s\n' "$*" >> "$CONSOLE"
}

# Ждать строку в logs/latest.log, появившуюся после позиции from (в байтах).
wait_log() {
  local from="$1" pattern="$2" secs="$3" i
  for ((i = 0; i < secs * 10; i++)); do
    if tail -c +"$((from + 1))" "$DATA/logs/latest.log" 2>/dev/null | grep -q -- "$pattern"; then return 0; fi
    sleep 0.1
  done
  return 1
}

backup() {
  local keep="${BACKUP_KEEP:-7}" stamp dir from rc=0
  stamp="$(date -u +%Y%m%d-%H%M%S)"
  dir="$DATA/backups"
  mkdir -p "$dir"
  from="$(stat -c %s "$DATA/logs/latest.log")"
  console "save-off"
  console "save-all flush"
  if ! wait_log "$from" "Saved the game" 120; then
    console "save-on"
    log "сервер не подтвердил сохранение за 120 с — архив не сделан"
    exit 1
  fi
  local items=()
  for f in world world_nether world_the_end server.properties ops.json whitelist.json banned-players.json banned-ips.json \
    bukkit.yml spigot.yml config plugins/MaincraftBridge/config.yml; do
    [[ -e "$DATA/$f" ]] && items+=("$f")
  done
  tar -C "$DATA" --exclude=session.lock -czf "$dir/maincraft-$stamp.tar.gz.part" "${items[@]}" || rc=$?
  console "save-on"
  if [[ $rc -ne 0 ]]; then
    rm -f "$dir/maincraft-$stamp.tar.gz.part"
    log "tar завершился с кодом $rc — архив не сделан"
    exit "$rc"
  fi
  mv "$dir/maincraft-$stamp.tar.gz.part" "$dir/maincraft-$stamp.tar.gz"
  # старые архивы сверх BACKUP_KEEP: имена с датой, порядок glob — по времени
  local all=("$dir"/maincraft-*.tar.gz)
  if ((${#all[@]} > keep)); then rm -f -- "${all[@]:0:${#all[@]}-keep}"; fi
  log "архив: backups/maincraft-$stamp.tar.gz ($(du -h "$dir/maincraft-$stamp.tar.gz" | cut -f1))"
}

prepare() {
  if [[ "${EULA:-}" != [Tt][Rr][Uu][Ee] ]]; then
    log "Сервер Minecraft запускается только с согласием с Minecraft EULA: https://aka.ms/MinecraftEULA"
    log "Прочитайте его и задайте EULA=TRUE (docker-compose: файл .env)."
    exit 1
  fi
  local secret="${MAINCRAFT_BRIDGE_SECRET:-}"
  if [[ "$(printf '%s' "$secret" | wc -c)" -lt 32 ]]; then
    log "нужен MAINCRAFT_BRIDGE_SECRET не короче 32 байт: node scripts/bridge-token.mjs --gen-secret"
    exit 1
  fi
  [[ -f "$PAPER_JAR" && -d "$PAPER_HOME/libraries" && -d "$PAPER_HOME/versions" ]] || { log "нет сборки Paper в $PAPER_HOME"; exit 1; }
  [[ -n "$PLUGIN_JAR" && -f "$PLUGIN_JAR" ]] || { log "нет плагина MaincraftBridge-*.jar (PLUGIN_JAR=$PLUGIN_JAR)"; exit 1; }
  mkdir -p "$DATA/plugins"
  cd "$DATA"
  printf '# согласие дано переменной EULA=TRUE (%s), https://aka.ms/MinecraftEULA\neula=true\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > eula.txt
  # первый запуск: настройки как на сервере владельца (server/server.properties), порт — только внутри контейнера
  if [[ ! -f server.properties ]]; then
    cat > server.properties <<'EOF'
server-port=25565
online-mode=false
enforce-secure-profile=false
difficulty=normal
max-players=10
view-distance=8
simulation-distance=6
motd=Maincraft
enable-rcon=false
enable-query=false
EOF
    log "создан server.properties по умолчанию"
  fi
  # плагин из образа: старые версии убираем, кладём текущую
  find plugins -maxdepth 1 -name 'MaincraftBridge-*.jar' -delete
  cp "$PLUGIN_JAR" "plugins/$(basename "$PLUGIN_JAR")"
}

run() {
  prepare
  local memory="${MEMORY:-4G}"
  local -a flags
  if [[ -n "${JVM_FLAGS:-}" ]]; then
    read -r -a flags <<< "$JVM_FLAGS"
  else
    # флаги Aikar для G1 (рекомендация PaperMC для куч до 12 ГБ)
    flags=(-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions
      -XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40
      -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -XX:G1HeapWastePercent=5 -XX:G1MixedGCCountTarget=4
      -XX:InitiatingHeapOccupancyPercent=15 -XX:G1MixedGCLiveThresholdPercent=90 -XX:G1RSetUpdatingPauseTimePercent=5
      -XX:SurvivorRatio=32 -XX:+PerfDisableSharedMem -XX:MaxTenuringThreshold=1
      -Dusing.aikars.flags=https://mcflags.emc.gs -Daikars.new.flags=true)
  fi
  # консоль: команды дописываются в файл (подкоманда console), tail -F передаёт их серверу через канал
  : > "$CONSOLE"
  local fifo="$DATA/.console.pipe"
  rm -f "$fifo"
  mkfifo -m 600 "$fifo"
  tail -n 0 -F "$CONSOLE" > "$fifo" 2>/dev/null &
  local tail_pid=$!
  log "Paper: $PAPER_JAR, куча $memory, данные $DATA"
  java "-Xms$memory" "-Xmx$memory" "${flags[@]}" "-DbundlerRepoDir=$PAPER_HOME" -jar "$PAPER_JAR" --nogui < "$fifo" &
  local pid=$!
  # docker stop шлёт SIGTERM: как администратор, пишем в консоль stop — Paper сохраняет миры и выходит с кодом 0;
  # во время загрузки мира команда ждёт её конца и выполняется сразу после «Done». SIGTERM самой Java — только
  # последнее средство (не вышел за STOP_TIMEOUT секунд или второй сигнал): пришедший во время загрузки, он
  # подвешивает Paper 1.21.1 до SIGKILL (проверено), поэтому ждём долго — stop_grace_period в compose 90 с.
  local stopping=0 watchdog=""
  # shellcheck disable=SC2329 # вызывается из trap ниже
  request_stop() {
    if ((stopping)); then
      kill -TERM "$pid" 2>/dev/null || true
      return
    fi
    stopping=1
    log "остановка: stop в консоль сервера"
    printf 'stop\n' >> "$CONSOLE"
    (sleep "${STOP_TIMEOUT:-80}" && kill -TERM "$pid" 2>/dev/null) &
    watchdog=$!
  }
  trap request_stop TERM INT
  local rc
  while :; do
    rc=0
    wait "$pid" || rc=$?
    kill -0 "$pid" 2>/dev/null || break # иначе wait прервал сигнал, а Java ещё работает
  done
  trap - TERM INT
  [[ -z "$watchdog" ]] || kill "$watchdog" 2>/dev/null || true
  kill "$tail_pid" 2>/dev/null || true
  rm -f "$fifo"
  log "Paper завершился с кодом $rc"
  exit "$rc"
}

case "${1:-run}" in
  run) run ;;
  prepare) prepare ;;
  health) health ;;
  console) shift; console "$@" ;;
  backup) backup ;;
  *) exec "$@" ;;
esac
