#!/usr/bin/env bash
# Go on from a world that the bot reached on its own (save.sh), with the same player, inventory and memory.
# With SAVES=<dir> a good end is packed again (save.sh).
# FROM=<stage> starts the route there: one stage on its own, checked from a place that was honestly reached.
# usage: resume.sh <save.tgz> <port> <until-stage> [minutes of game time] [tick rate]
set -u
SAVE=$(readlink -f "$1"); PORT=$2; UNTIL=$3; MIN=${4:-60}; RATE=${5:-20}
HERE=$(cd "$(dirname "$0")/.." && pwd)
NAME=$(basename "$SAVE" .tgz)
DIR=${RUNS:-/home/claude/srv/runs}/$UNTIL-from-$NAME
rm -rf "$DIR"; mkdir -p "$DIR/server"
T=$(mktemp -d); tar -C "$T" -xzf "$SAVE"
mv "$T/$NAME"/world* "$DIR/server/"; cp "$T/$NAME"/{memory.json,save.json} "$DIR/"; cp "$T/$NAME/journal.jsonl" "$DIR/before.jsonl"
grep -q '^hardcore=true' "$T/$NAME/server.properties" && export HARDCORE=1
SEED=$(node -p "JSON.parse(require('fs').readFileSync('$DIR/save.json')).seed")
rm -rf "$T"
"$HERE/bench/server.sh" "$DIR/server" "$PORT" "$SEED" "$RATE" &
SRV=$!
for i in $(seq 150); do sleep 0.5; grep -q 'Done (' "$DIR/server/server.log" 2>/dev/null && break; done
sleep 1.5
DIG_CLOCK=$([ "$RATE" = 20 ] && echo auto || echo ticks) node "$HERE/src/main.js" --port "$PORT" ${FROM:+--from "$FROM"} --until "$UNTIL" --minutes "$MIN" --out "$DIR" --seed "$SEED" ${HARDCORE:+--hardcore} > "$DIR/bot.log" 2>&1
echo stop > "$DIR/server/console"
for i in $(seq 20); do sleep 0.5; kill -0 $SRV 2>/dev/null || break; done
kill $SRV 2>/dev/null
# the place it got to is worth keeping too; save.json then names the save it was continued from
if [ -n "${SAVES:-}" ] && grep -q '^RESULT {"ok":true' "$DIR/bot.log"; then CONTINUED="$NAME" "$HERE/bench/save.sh" "$DIR" "$SEED" "$UNTIL" "${HARDCORE:+hardcore}" "$RATE"; fi
tail -1 "$DIR/bot.log"
