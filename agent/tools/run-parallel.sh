#!/usr/bin/env bash
# run-parallel.sh — run N lanes of (Paper server + clear-run bot) on one host.
#
#   tools/run-parallel.sh start [--restore-lane1 <checkpoint>]
#   tools/run-parallel.sh stop
#   tools/run-parallel.sh status
#   tools/run-parallel.sh restart [--restore-lane1 <checkpoint>]
#
# Env knobs (all optional):
#   LANES=2                 number of lanes (default 2; lane 1 is the existing
#                           live server dir, lanes >=2 are cloned from it)
#   BASE_PORT=25565         lane N gets BASE_PORT+N-1 (lane1=25565, lane2=25566)
#   MC_HOST=127.0.0.1       host the bots dial (passed through to the agent)
#   MC_HEAP=2500M           per-Paper heap, -Xms/-Xmx (2 x 2500M fits 24GB box)
#   BOT_HEAP_MB=8192        node --max-old-space-size for each bot
#   RUN_MAX_MS=2700000      bot timebox (45 min)
#   MC_WORLD_NAME=speedrun1 world / level-name for every lane
#   MC_JAVA=<path>          java binary (default: the host's jdk21 path)
#   MC_SVR_CPUS=0-3         taskset mask for each lane's Paper JVM — G1GC and
#                         chunk-gen stay off the bot cores so a GC burst can
#                         never starve the keepalive/event loop
#   MC_BOT_CPUS=4-7         taskset mask for each lane's node bot
#                         (set either empty to run unpinned)
#   MAINCRAFT_ROOT=<path>   project root (default /workspace/maincraft)
#   FIFO_BASE=/tmp/mc-console-lane   per-lane console FIFO prefix
#
# IMPORTANT — shared source tree: every lane's bot runs the SAME
# $MAINCRAFT_ROOT/agent/src code and the same config.json. Lanes are isolated
# purely by per-lane environment:
#     MC_PORT            -> config.js env override -> cfg.minecraft.port
#     MC_HOST            -> config.js env override -> cfg.minecraft.host
#     MC_SERVER_DIR      -> runharness world-checkpoint target dir
#     MC_WORLD_NAME      -> world name inside that dir
#     clear-run-laneN.log-> per-lane stdout log in $ROOT/logs
# Reports go to the shared $ROOT/reports (fine — filenames are timestamped).
# NOTE: logs/strategy.json, logs/ledger.json, logs/death-zones.json under the
# agent tree are also shared across lanes (paths are hardcoded in src). A
# death/ledger entry written by lane 1 can bias lane 2's site scoring. For
# clean A/B comparisons reset those files between starts; for parallel
# split-checkpoint resume work the sharing is usually harmless.
#
# What each lane gets:
#   lane 1: $ROOT/server             (existing live dir, port 25565, as-is)
#   lane N: $ROOT/server-laneN       (cloned from server/ on first start:
#                                     paper.jar, *.yml, config/, plugins/,
#                                     libraries/ versions/ cache/, jsons,
#                                     eula.txt, ops.json; server.properties
#                                     rewritten to the lane port; world dirs
#                                     are NOT copied — fresh generation)
#   FIFO:   ${FIFO_BASE}N            Paper console input (echo "stop" > it)
#   log:    $LOGS/clear-run-laneN.log
#   pids:   /tmp/mc-parallel/laneN.{server,bot}.pid
#
# Safety: this script never runs rm -rf on anything. World restores move the
# old world aside to <world>.bak-<ts> instead of deleting. Fallback kills are
# scoped per lane: java is tagged with -Dmc.lane.id=laneN and matched on the
# process cwd == lane dir, so one lane's pkill can never hit another lane's
# server (or an unrelated paper.jar elsewhere).
set -u
set -o pipefail

ROOT="${MAINCRAFT_ROOT:-/workspace/maincraft}"
AGENT="$ROOT/agent"
LOGS="$ROOT/logs"
REPORTS="$ROOT/reports"
CKROOT="$ROOT/checkpoints"
JAVA="${MC_JAVA:-/home/box/tools/jdk21/jdk-21.0.12.1+1/bin/java}"
LANES="${LANES:-2}"
BASE_PORT="${BASE_PORT:-25565}"
WORLD="${MC_WORLD_NAME:-speedrun1}"
RUN_MAX_MS="${RUN_MAX_MS:-2700000}"
MC_HEAP="${MC_HEAP:-2500M}"
BOT_HEAP_MB="${BOT_HEAP_MB:-8192}"
FIFO_BASE="${FIFO_BASE:-/tmp/mc-console-lane}"
STATE="${MC_PARALLEL_STATE:-/tmp/mc-parallel}"
SERVER_MARKER="-Dmc.lane.id=lane"   # + N -> unique per-lane pkill tag

# CPU pinning (8-thread host): Paper's GC/chunk-gen workers hold cores 0-3,
# the bot's event loop + keepalive hold 4-7 — one can never starve the other.
# Empty mask = unpinned; no taskset on the host = unpinned.
SVR_CPUS="${MC_SVR_CPUS:-0-3}"
BOT_CPUS="${MC_BOT_CPUS:-4-7}"
SVR_PIN=""
BOT_PIN=""
if command -v taskset >/dev/null 2>&1; then
  [ -n "$SVR_CPUS" ] && SVR_PIN="taskset -c $SVR_CPUS"
  [ -n "$BOT_CPUS" ] && BOT_PIN="taskset -c $BOT_CPUS"
fi

CMD=""
RESTORE_LANE1=""
while [ $# -gt 0 ]; do
  case "$1" in
    start|stop|status|restart) CMD="$1" ;;
    --restore-lane1) RESTORE_LANE1="${2:?--restore-lane1 needs a checkpoint name}"; shift ;;
    *) echo "[parallel] unknown arg: $1" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$CMD" ] || { sed -n '2,20p' "$0"; exit 2; }

lane_dir()  { if [ "$1" -eq 1 ]; then echo "$ROOT/server"; else echo "$ROOT/server-lane$1"; fi; }
lane_port() { echo $(( BASE_PORT + $1 - 1 )); }
lane_fifo() { echo "${FIFO_BASE}$1"; }
lane_svr_pidfile() { echo "$STATE/lane$1.server.pid"; }
lane_bot_pidfile() { echo "$STATE/lane$1.bot.pid"; }

say() { echo "[parallel] $*"; }

# --- process probes ---------------------------------------------------------

# java pids whose cwd is exactly the lane dir (lane-scoped, marker-free).
java_pids_in_dir() {
  local dir="$1" p cwd
  for p in $(pgrep -f "paper\.jar" 2>/dev/null); do
    cwd="$(readlink "/proc/$p/cwd" 2>/dev/null || true)"
    [ "$cwd" = "$dir" ] && echo "$p"
  done
}

server_running()  { [ -n "$(java_pids_in_dir "$1")" ]; }
bot_running()     { # $1 = lane
  local f; f="$(lane_bot_pidfile "$1")"
  [ -f "$f" ] || return 1
  local pid; pid="$(cat "$f")"
  [ -n "$pid" ] && ps -p "$pid" -o args= 2>/dev/null | grep -q "clear-run\.js"
}

# --- lane-2+ clone ------------------------------------------------------------

# Clone the template (lane 1) into a fresh lane dir. Copies the runtime and
# config but no worlds — the new lane generates its own seed on first boot.
clone_lane() {
  local n="$1" dst="$2" src="$3" port="$4"
  say "lane$n: cloning $src -> $dst (port $port)"
  mkdir -p "$dst"
  cp -a "$src/paper.jar" "$dst/"
  local f d
  for f in eula.txt ops.json whitelist.json banned-ips.json banned-players.json \
           usercache.json version_history.json; do
    [ -e "$src/$f" ] && cp -a "$src/$f" "$dst/"
  done
  for f in "$src"/*.yml; do [ -e "$f" ] && cp -a "$f" "$dst/"; done
  # libraries/versions/cache hold the unpacked Paper/Mojang jars — copying
  # them lets the lane boot without a re-download.
  for d in config plugins libraries versions cache; do
    [ -d "$src/$d" ] && cp -a "$src/$d" "$dst/"
  done
  cp "$src/server.properties" "$dst/server.properties"
  sed -i \
    -e "s/^server-port=.*/server-port=$port/" \
    -e "s/^query\.port=.*/query.port=$port/" \
    -e "s/^rcon\.port=.*/rcon.port=$(( port + 10 ))/" \
    -e "s/^sync-chunk-writes=.*/sync-chunk-writes=false/" \
    -e "s/^motd=.*/motd=OpusBot lane$n/" \
    "$dst/server.properties"
  # paper-world-defaults.yml: keep the template's sync-chunk-writes: false
  # (async chunk I/O — a 2500M heap cannot afford sync writes). Fix it if the
  # template ever drifts.
  local pw="$dst/config/paper-world-defaults.yml"
  if [ -f "$pw" ]; then
    if grep -q '^  sync-chunk-writes:' "$pw"; then
      sed -i 's/^  sync-chunk-writes:.*/  sync-chunk-writes: false/' "$pw"
    elif grep -q '^chunks:' "$pw"; then
      sed -i '/^chunks:/a\  sync-chunk-writes: false' "$pw"
    else
      printf 'chunks:\n  sync-chunk-writes: false\n' >> "$pw"
    fi
  fi
  touch "$dst/.parallel-managed"
  say "lane$n: clone done (worlds will generate fresh on first boot)"
}

ensure_lane_dir() {
  local n="$1" dir port
  dir="$(lane_dir "$n")"; port="$(lane_port "$n")"
  if [ "$n" -eq 1 ]; then
    [ -d "$dir" ] || { say "lane1 dir missing: $dir"; return 1; }
  elif [ ! -d "$dir" ]; then
    clone_lane "$n" "$dir" "$ROOT/server" "$port" || return 1
  elif [ ! -e "$dir/.parallel-managed" ]; then
    say "lane$n: $dir exists but was not cloned by this script — using as-is"
  fi
  mkdir -p "$dir/logs"
  write_lane_start "$n" "$dir" "$port"
}

# Per-lane start script living inside the lane dir: keeps a FIFO-fed stdin so
# `echo cmd > $FIFO` reaches the Paper console (same pattern as the host's
# restore-and-run.sh).
write_lane_start() {
  local n="$1" dir="$2" port="$3" fifo
  fifo="$(lane_fifo "$n")"
  cat > "$dir/start-parallel.sh" <<EOF
#!/usr/bin/env bash
# generated by tools/run-parallel.sh — lane $n launcher (port $port)
set -u
cd "\$(dirname "\$0")"
FIFO="$fifo"
if [ -e "\$FIFO" ] && [ ! -p "\$FIFO" ]; then rm -f "\$FIFO"; fi
[ -p "\$FIFO" ] || mkfifo "\$FIFO"
tail -f "\$FIFO" | exec $SVR_PIN "$JAVA" \\
  -Xms$MC_HEAP -Xmx$MC_HEAP \\
  -XX:+UseG1GC -XX:MaxGCPauseMillis=100 \\
  -Dpaper.playerconnection.keepalive=300 \\
  ${SERVER_MARKER}$n \\
  -jar paper.jar --nogui
EOF
  chmod +x "$dir/start-parallel.sh"
}

# --- checkpoint restore --------------------------------------------------------

# Copy checkpoint world dirs over the lane's. Existing worlds are moved to
# <name>.bak-<ts> (never rm -rf). Sibling files (checkpoint.json, notes) are
# dropped at the lane root for reference.
restore_checkpoint() {
  local n="$1" tag="$2" dir ck item base dst ts
  dir="$(lane_dir "$n")"
  ck="$CKROOT/$tag"
  [ -d "$ck" ] || { say "restore: no checkpoint $ck"; return 1; }
  ts="$(date +%Y%m%d_%H%M%S)"
  for item in "$ck"/*; do
    [ -e "$item" ] || continue
    base="$(basename "$item")"
    dst="$dir/$base"
    if [ -d "$item" ]; then
      if [ -e "$dst" ]; then
        mv "$dst" "$dst.bak-$ts"
        say "lane$n: $base moved aside -> $base.bak-$ts"
      fi
      cp -a "$item" "$dst"
      rm -f "$dst/session.lock"
      say "lane$n: restored world $base <- $tag"
    else
      cp -a "$item" "$dst"
      say "lane$n: restored file $base <- $tag"
    fi
  done
}

# --- start / stop --------------------------------------------------------------

wait_for_done() { # $1=dir, waits for fresh "Done (" in logs/latest.log
  local dir="$1" i
  for i in $(seq 1 120); do
    sleep 2
    if [ -n "$(find "$dir/logs/latest.log" -mmin -2 2>/dev/null)" ] && \
       grep -qa "Done (" "$dir/logs/latest.log" 2>/dev/null; then
      return 0
    fi
    server_running "$dir" || return 1
  done
  return 1
}

start_lane_server() {
  local n="$1" dir fifo
  dir="$(lane_dir "$n")"; fifo="$(lane_fifo "$n")"
  if server_running "$dir"; then
    say "lane$n: server already running in $dir — skipping"
    return 0
  fi
  if [ -e "$fifo" ] && [ ! -p "$fifo" ]; then rm -f "$fifo"; fi
  [ -p "$fifo" ] || mkfifo "$fifo"
  mkdir -p "$dir/logs"
  say "lane$n: starting Paper port $(lane_port "$n") heap $MC_HEAP dir $dir"
  # exec keeps $! pointing at the launcher, whose children are tail|java.
  ( cd "$dir" && exec nohup ./start-parallel.sh >> logs/latest.log 2>&1 ) &
  echo $! > "$(lane_svr_pidfile "$n")"
  if wait_for_done "$dir"; then
    say "lane$n: server up (console fifo: $fifo)"
  else
    say "lane$n: server failed to boot — last log lines:"
    tail -5 "$dir/logs/latest.log" 2>/dev/null || true
    return 1
  fi
}

start_lane_bot() {
  local n="$1" dir port logf
  dir="$(lane_dir "$n")"; port="$(lane_port "$n")"
  logf="$LOGS/clear-run-lane$n.log"
  if bot_running "$n"; then
    say "lane$n: bot already running (pid $(cat "$(lane_bot_pidfile "$n")")) — skipping"
    return 0
  fi
  say "lane$n: starting bot -> ${MC_HOST:-127.0.0.1}:$port  log: $logf"
  # exec makes the subshell BECOME node, so the pidfile holds the real bot pid
  # (without it $! is a bash subshell and bot_running/pkill-by-pid break).
  ( cd "$AGENT" && \
    exec env MC_SERVER_DIR="$dir" MC_WORLD_NAME="$WORLD" MC_PORT="$port" \
        MC_HOST="${MC_HOST:-127.0.0.1}" \
        RUN_MAX_MS="$RUN_MAX_MS" \
        RUN_REPORTS_DIR="$REPORTS" RUN_CHECKPOINTS_DIR="$CKROOT" \
        $BOT_PIN node --max-old-space-size="$BOT_HEAP_MB" src/clear-run.js \
        >> "$logf" 2>&1 ) &
  echo $! > "$(lane_bot_pidfile "$n")"
  say "lane$n: bot pid $(cat "$(lane_bot_pidfile "$n")")"
}

stop_lane_bot() {
  local n="$1" f pid i
  f="$(lane_bot_pidfile "$n")"
  [ -f "$f" ] || return 0
  pid="$(cat "$f")"
  if bot_running "$n"; then
    say "lane$n: stopping bot pid $pid"
    kill "$pid" 2>/dev/null || true
    for i in $(seq 1 15); do bot_running "$n" || break; sleep 1; done
    bot_running "$n" && { kill -9 "$pid" 2>/dev/null || true; }
  fi
  rm -f "$f"
}

stop_lane_server() {
  local n="$1" dir fifo i pids p legacy
  dir="$(lane_dir "$n")"; fifo="$(lane_fifo "$n")"
  pids="$(java_pids_in_dir "$dir")"
  if [ -z "$pids" ]; then
    say "lane$n: no server in $dir"
  else
    say "lane$n: graceful stop via $fifo"
    [ -p "$fifo" ] && timeout 3 bash -c "echo stop > '$fifo'" 2>/dev/null || true
    # lane 1 may be running a foreign launcher that reads the legacy fifo
    legacy="/tmp/mc-console-in"
    if [ "$n" -eq 1 ] && [ -p "$legacy" ] && [ -n "$(java_pids_in_dir "$dir")" ]; then
      timeout 3 bash -c "echo stop > '$legacy'" 2>/dev/null || true
    fi
    for i in $(seq 1 45); do
      pids="$(java_pids_in_dir "$dir")"
      [ -z "$pids" ] && break
      sleep 1
    done
    pids="$(java_pids_in_dir "$dir")"
    if [ -n "$pids" ]; then
      say "lane$n: still up — marker pkill + cwd-scoped kill"
      # [^0-9] guard: lane1's marker must not match lane10/11/...
      pkill -f "mc\.lane\.id=lane$n([^0-9]|$)" 2>/dev/null || true
      sleep 3
      for p in $(java_pids_in_dir "$dir"); do kill "$p" 2>/dev/null || true; done
      sleep 3
      for p in $(java_pids_in_dir "$dir"); do kill -9 "$p" 2>/dev/null || true; done
    fi
  fi
  # the tail -f feeding the fifo outlives java; drop it (unique fifo = lane-safe)
  pkill -f "tail -f $fifo" 2>/dev/null || true
  rm -f "$(lane_svr_pidfile "$n")"
}

stop_lane() { stop_lane_bot "$1"; stop_lane_server "$1"; }

do_status() {
  local n dir port pids
  for n in $(seq 1 "$LANES"); do
    dir="$(lane_dir "$n")"; port="$(lane_port "$n")"
    printf '[parallel] lane%d  dir=%s  port=%s\n' "$n" "$dir" "$port"
    pids="$(java_pids_in_dir "$dir")"
    if [ -n "$pids" ]; then
      echo "           server: UP pids=$(echo "$pids" | tr '\n' ' ')"
    else
      echo "           server: down"
    fi
    if bot_running "$n"; then
      echo "           bot:    UP pid $(cat "$(lane_bot_pidfile "$n")")"
    else
      echo "           bot:    down"
    fi
    [ -p "$(lane_fifo "$n")" ] && echo "           fifo:   $(lane_fifo "$n")"
    [ -f "$LOGS/clear-run-lane$n.log" ] && \
      echo "           log:    $LOGS/clear-run-lane$n.log ($(stat -c %s "$LOGS/clear-run-lane$n.log" 2>/dev/null) bytes)"
  done
}

do_start() {
  mkdir -p "$LOGS" "$REPORTS" "$STATE"
  local n
  # 1. make sure lane dirs exist (clone lane >=2 before stopping anything)
  for n in $(seq 1 "$LANES"); do
    ensure_lane_dir "$n" || return 1
  done
  # 2. lane-1 restore happens on a stopped server
  if [ -n "$RESTORE_LANE1" ]; then
    say "restore-lane1: $RESTORE_LANE1"
    stop_lane 1
    restore_checkpoint 1 "$RESTORE_LANE1" || return 1
  fi
  # 3. servers, then bots, one lane at a time
  for n in $(seq 1 "$LANES"); do
    start_lane_server "$n" || return 1
  done
  for n in $(seq 1 "$LANES"); do
    start_lane_bot "$n" || return 1
  done
  say "all lanes started. consoles: echo '<cmd>' > ${FIFO_BASE}<N>"
  do_status
}

do_stop() {
  local n
  # bots first (they reconnect otherwise), then servers
  for n in $(seq 1 "$LANES"); do stop_lane_bot "$n"; done
  for n in $(seq 1 "$LANES"); do stop_lane_server "$n"; done
  say "stopped."
}

case "$CMD" in
  start)   do_start ;;
  stop)    do_stop ;;
  restart) do_stop; sleep 2; do_start ;;
  status)  do_status ;;
esac
