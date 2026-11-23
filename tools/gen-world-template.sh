#!/bin/bash
# Snapshot a freshly generated world as server/world_clean_template.
# run-bench.sh --reset copies it over the live world before every run, so
# each benchmark starts on an untouched seed (real speedrun conditions).
#
#   tools/gen-world-template.sh
#
# The OLD world is archived, not deleted: server/world_archive_<timestamp>/.
set -u
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
SERVER="$ROOT/server"
WORLD="$(grep -E '^level-name=' "$SERVER/server.properties" | cut -d= -f2-)"
ARCH="$SERVER/world_archive_$(date +%Y%m%d_%H%M%S)"

server_running() { pgrep -f "paper.jar" >/dev/null 2>&1; }

echo "[tpl] stopping Paper..."
tmux send-keys -t mc "stop" Enter 2>/dev/null
for i in $(seq 1 60); do server_running || break; sleep 2; done
pkill -f "paper.jar" 2>/dev/null; sleep 3

mkdir -p "$ARCH"
for d in "$WORLD" "${WORLD}_nether" "${WORLD}_the_end" world world_nether world_the_end; do
  [ -d "$SERVER/$d" ] || continue
  [ "$d" = "world_clean_template" ] && continue
  mv "$SERVER/$d" "$ARCH/" && echo "[tpl] archived $d -> $ARCH"
done

echo "[tpl] booting Paper to generate a fresh world..."
tmux kill-session -t mc 2>/dev/null
tmux new-session -d -s mc -c "$SERVER" "./start.sh"
for i in $(seq 1 150); do
  sleep 2
  if [ -n "$(find "$SERVER/logs/latest.log" -mmin -1 2>/dev/null)" ] && \
     grep -qa "Done (" "$SERVER/logs/latest.log" 2>/dev/null; then
    echo "[tpl] server up — world generated"
    break
  fi
done
# settle a few seconds so spawn chunks flush to disk
sleep 6
tmux send-keys -t mc "stop" Enter 2>/dev/null
for i in $(seq 1 60); do server_running || break; sleep 2; done
pkill -f "paper.jar" 2>/dev/null; sleep 3

rm -rf "$SERVER/world_clean_template"
cp -a "$SERVER/$WORLD" "$SERVER/world_clean_template"
echo "[tpl] template written: $SERVER/world_clean_template"
echo "[tpl] old world archived at $ARCH"
