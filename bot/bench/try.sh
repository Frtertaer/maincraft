#!/usr/bin/env bash
# One quick debug run on a fresh accelerated world: try.sh <seed> <port> <until-stage> [minutes of game time] [tick rate]
# For the run table use tools/live/run.mjs, this is only for looking at one stage.
set -u
SEED=$1; PORT=$2; UNTIL=$3; MIN=${4:-20}; RATE=${5:-100}
HERE=$(cd "$(dirname "$0")/.." && pwd)
DIR=${RUNS:-/home/claude/srv/runs}/$UNTIL-$SEED
rm -rf "$DIR"; mkdir -p "$DIR/server"
# a freshly generated world is kept per seed: the next run on it starts in seconds and from the same state
CACHE=${WORLDS:-/home/claude/srv/worlds}/$SEED${HARDCORE:+-hc}
[ -d "$CACHE" ] && cp -r "$CACHE"/. "$DIR/server/"
"$HERE/bench/server.sh" "$DIR/server" "$PORT" "$SEED" "$RATE" &
SRV=$!
for i in $(seq 150); do sleep 0.5; grep -q 'Done (' "$DIR/server/server.log" 2>/dev/null && break; done
if [ ! -d "$CACHE" ]; then
  echo stop > "$DIR/server/console"; wait $SRV
  mkdir -p "$CACHE" && cp -r "$DIR/server"/world* "$CACHE/"
  "$HERE/bench/server.sh" "$DIR/server" "$PORT" "$SEED" "$RATE" &
  SRV=$!
  for i in $(seq 150); do sleep 0.5; grep -q 'Done (' "$DIR/server/server.log" 2>/dev/null && break; done
fi
sleep 1.5
DIG_CLOCK=ticks node ${NODE_ARGS:-} "$HERE/src/main.js" --port "$PORT" --until "$UNTIL" --minutes "$MIN" --out "$DIR" --seed "$SEED" ${HARDCORE:+--hardcore} > "$DIR/bot.log" 2>&1
echo stop > "$DIR/server/console"
for i in $(seq 20); do sleep 0.5; kill -0 $SRV 2>/dev/null || break; done
kill $SRV 2>/dev/null
# a world where the bot got this far on its own is worth keeping: the next stage is checked from it, with nothing handed out
if [ -n "${SAVES:-}" ] && grep -q '^RESULT {"ok":true' "$DIR/bot.log"; then "$HERE/bench/save.sh" "$DIR" "$SEED" "$UNTIL" "${HARDCORE:+hardcore}" "$RATE"; fi
tail -1 "$DIR/bot.log"
