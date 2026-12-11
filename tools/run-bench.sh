#!/bin/bash
# Timeboxed benchmark run for the clear-run bot.
#
#   tools/run-bench.sh [minutes] [--keep-world|--reset-player|--restore NAME] [--active]
#
#   minutes          hard timebox, default 30 (passed as RUN_MAX_MS)
#   --reset-player   move OpusBot playerdata aside → fresh spawn+inventory (DEFAULT)
#   --keep-world     do NOT touch playerdata (bot resumes where it logged out)
#   --restore NAME   copy checkpoints/NAME/* world dirs back over the live
#                    world BEFORE starting (server is stopped for the swap)
#   --active         active clock: split/timebox measure bot-active time, not wall
#
#   Every run is a legit clear from phase=wood — no /give kit injection.
#   (--stage split2/split3 removed: injected items confused the phase tracker
#   and the bot re-crafted the same stone tools it already held.)
#
# Pipeline: ensure Paper is up (tmux session "mc") → prep player state →
# run agent/src/clear-run.js in tmux "bench" → the harness inside the bot
# enforces splits/stall/death limits and writes reports/runs/run_*.md +
# reports/LATEST_RUN.md. This script waits for the bot to exit and prints
# the report path.
set -u
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
SERVER="$ROOT/server"
AGENT="$ROOT/agent"
LOGS="$ROOT/logs"
REPORTS="$ROOT/reports"
BOT_UUID="53f927d4-9c5d-3cf4-a8de-133fd1b7468e"
WORLD="$(grep -E '^level-name=' "$SERVER/server.properties" | cut -d= -f2-)"

MINUTES=30
MODE="reset"
CK=""
while [ $# -gt 0 ]; do
  case "$1" in
    --keep-world) MODE="keep" ;;
    --reset-player) MODE="reset" ;;
    --restore) MODE="restore"; CK="${2:?--restore needs a checkpoint name}"; shift ;;
    --active) export RUN_ACTIVE_CLOCK=1 ;;
    --stage) echo "[bench] --stage removed — runs are legit from phase=wood, no /give" >&2; exit 2 ;;
    *) MINUTES="$1" ;;
  esac
  shift
done

mkdir -p "$LOGS" "$REPORTS/runs"

server_running() { pgrep -f "paper.jar" >/dev/null 2>&1; }

start_server() {
  echo "[bench] starting Paper in tmux mc..."
  tmux kill-session -t mc 2>/dev/null
  tmux new-session -d -s mc -c "$SERVER" "./start.sh"
  # Paper truncates logs/latest.log on every boot, so a "Done (" line in a
  # file touched within the last minute always belongs to this start.
  for i in $(seq 1 150); do
    sleep 2
    if [ -n "$(find "$SERVER/logs/latest.log" -mmin -1 2>/dev/null)" ] && \
       grep -qa "Done (" "$SERVER/logs/latest.log" 2>/dev/null; then
      echo "[bench] server up"; return 0
    fi
  done
  echo "[bench] server did not report Done in time"; return 1
}

if [ "$MODE" = "restore" ]; then
  SRC="$ROOT/checkpoints/$CK"
  [ -d "$SRC" ] || { echo "[bench] no checkpoint $SRC"; exit 1; }
  if server_running; then
    echo "[bench] stopping server for world swap"
    tmux send-keys -t mc "stop" Enter 2>/dev/null
    for i in $(seq 1 60); do server_running || break; sleep 2; done
    pkill -f "paper.jar" 2>/dev/null; sleep 3
  fi
  for d in "$WORLD" "${WORLD}_nether" "${WORLD}_the_end"; do
    [ -d "$SRC/$d" ] || continue
    rm -rf "$SERVER/$d"
    cp -a "$SRC/$d" "$SERVER/$d"
    echo "[bench] restored $d <- $CK"
  done
fi

if [ "$MODE" = "reset" ]; then
  # Fresh world every run — a real speedrun always starts on an untouched
  # seed. Reusing the world left spawn logged-out and hunted-out (run 025842:
  # 110m to the first log, every animal dead, stale chest coordinates pulling
  # stashRecover to gone chests). The snapshot is a one-time clean template:
  # server/world_clean_template (see tools/gen-world-template.sh).
  TPL="$SERVER/world_clean_template"
  if [ -d "$TPL" ]; then
    if server_running; then
      echo "[bench] stopping server for world swap"
      tmux send-keys -t mc "stop" Enter 2>/dev/null
      for i in $(seq 1 60); do server_running || break; sleep 2; done
      pkill -f "paper.jar" 2>/dev/null; sleep 3
    fi
    for d in "$WORLD" "${WORLD}_nether" "${WORLD}_the_end"; do
      rm -rf "$SERVER/$d"
    done
    cp -a "$TPL" "$SERVER/$WORLD"
    echo "[bench] world <- clean template ($TPL)"
  else
    echo "[bench] WARN: $TPL missing — reusing the mined-out world"
  fi
fi

server_running || start_server || exit 1

if [ "$MODE" = "reset" ]; then
  # fresh benchmark: bot spawns at world spawn with empty pockets.
  # The ledgers must die with the world too — the death ledger relocates the
  # wood site ~100m and stashRecover walks to chests from runs long gone.
  # Isolate all three ledgers per run for a clean start.
  BK="$LOGS/playerdata-backup-$(date +%Y%m%d_%H%M%S)"
  mkdir -p "$BK"
  for f in "$SERVER/$WORLD/playerdata/$BOT_UUID".dat*; do
    [ -e "$f" ] && mv "$f" "$BK/" && echo "[bench] playerdata -> $BK"
  done
  for f in ledger.json strategy.json sites.json; do
    [ -e "$LOGS/$f" ] && mv "$LOGS/$f" "$BK/" && echo "[bench] $f -> $BK"
  done
  # forget the logout bed/spawn too (respawn anchors live in playerdata already)
fi

# daylight start: three consecutive benchmarks spent their whole budget sealed
# in a first-night burrow because the world clock was at tod~17000
if server_running; then
  tmux send-keys -t mc "time set day" Enter 2>/dev/null
  sleep 2
fi

export PATH="$HOME/.local/bin:$PATH"
RUN_MAX_MS=$(( MINUTES * 60 * 1000 ))

echo "[bench] run: RUN_MAX_MS=$RUN_MAX_MS mode=$MODE world=$WORLD active=${RUN_ACTIVE_CLOCK:-0} stage=wood"
CLRLOG="$LOGS/clear-run.log"
tmux kill-session -t bench 2>/dev/null
# tmux new-session inherits the SERVER's env, not ours — pass vars inline.
tmux new-session -d -s bench -c "$AGENT" \
  "RUN_MAX_MS=$RUN_MAX_MS RUN_ACTIVE_CLOCK=${RUN_ACTIVE_CLOCK:-0} RUN_WALL_CAP_MS=${RUN_WALL_CAP_MS:-0} CLEAR_PLANNER='${CLEAR_PLANNER:-}' RUN_TARGET='${RUN_TARGET:-full}' MC_SERVER_DIR='$SERVER' MC_WORLD_NAME='$WORLD' RUN_REPORTS_DIR='$REPORTS' RUN_CHECKPOINTS_DIR='$ROOT/checkpoints' node --max-old-space-size=8192 src/clear-run.js 2>&1 | tee $LOGS/bench-lastrun.log"
echo "[bench] bot running (tmux: bench) — waiting for split/timebox stop..."

# Liveness watchdog on the run log, not a wall deadline: host parks freeze
# every clock, so "been quiet >6min, 90s grace, then SIGINT" is the only
# honest hang signal. Absolute wall cap 150min is just a leak backstop.
CLRLOG="$LOGS/clear-run.log"
started=$(date +%s)
while tmux has-session -t bench 2>/dev/null; do
  sleep 10
  # heartbeat: an idle-quiet terminal is a park candidate on this host —
  # one short line every ~10s keeps the orchestrator visibly alive
  echo "[bench] pulse t+$(( $(date +%s) - started ))s $(grep -ao 'phase=[a-z]*' "$CLRLOG" 2>/dev/null | tail -1)"
  if [ -f "$CLRLOG" ]; then
    last=$(stat -c %Y "$CLRLOG" 2>/dev/null || echo 0)
    now=$(date +%s)
    if [ $((now - last)) -gt 360 ]; then
      echo "[bench] run log quiet >6min — 90s grace before kill"
      sleep 90
      last2=$(stat -c %Y "$CLRLOG" 2>/dev/null || echo 0)
      now=$(date +%s)
      if [ $((now - last2)) -gt 360 ]; then
        echo "[bench] watchdog: still quiet — SIGINT (report still lands)"
        tmux send-keys -t bench C-c
        sleep 30
        tmux kill-session -t bench 2>/dev/null
        break
      fi
      echo "[bench] log resumed — false alarm, keep running"
    fi
  fi
  if [ $(( $(date +%s) - started )) -gt 9000 ]; then
    echo "[bench] watchdog: 150min wall cap — SIGINT"
    tmux send-keys -t bench C-c
    sleep 30
    tmux kill-session -t bench 2>/dev/null
    break
  fi
done

latest="$REPORTS/LATEST_RUN.md"
# a stale LATEST_RUN.md from a previous run must not count — compare mtimes
prev_latest=$(stat -c %Y "$latest" 2>/dev/null || echo 0)
if [ -f "$latest" ] && [ "$prev_latest" -ge "$started" ]; then
  echo "[bench] report: $latest"
  ls -1 "$REPORTS/runs/" | tail -3
  grep -m1 "stop_reason" "$latest" || true
else
  echo "[bench] NO FRESH REPORT — check $LOGS/bench-lastrun.log"
  exit 2
fi
