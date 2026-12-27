#!/usr/bin/env bash
# Pack a finished run: world, player, the bot's memory, journal and where it came from.
# usage: SAVES=<dir> save.sh <run dir> <seed> <stage> [hardcore] [tick rate]     continue it with resume.sh
set -eu
DIR=$1; SEED=$2; STAGE=$3; MODE=${4:-}; RATE=${5:-20}
NAME=$STAGE-$SEED-${MODE:-normal}
COMMIT=${BOT_COMMIT:-$(git -C "$(dirname "$0")" rev-parse --short HEAD 2>/dev/null || echo unknown)}
T=$(mktemp -d)/$NAME; mkdir -p "$T" "$SAVES"
cp -r "$DIR"/server/world* "$T/"; cp "$DIR/server/server.properties" "$DIR/journal.jsonl" "$T/"
[ -f "$DIR/memory.json" ] && cp "$DIR/memory.json" "$T/" || echo '{}' > "$T/memory.json"
rm -f "$T"/world*/session.lock
grep '"type":"run.end"' "$DIR/journal.jsonl" | tail -1 > "$T/result.json"
cat > "$T/save.json" <<J
{ "seed": $SEED, "stage": "$STAGE", "mode": "${MODE:-normal}", "commit": "$COMMIT", "version": "1.21.1", "player": "Mole", "tickRate": $RATE,
  "deaths": $(grep -c '"type":"death"' "$DIR/journal.jsonl" || true), "date": "$(date -u +%FT%TZ)",
  "server": { "monsters": $(sed -n 's/^  monsters: //p' "$DIR/server/bukkit.yml"), "view": $(sed -n 's/^view-distance=//p' "$DIR/server/server.properties"), "simulation": $(sed -n 's/^simulation-distance=//p' "$DIR/server/server.properties") },
  "continuedFrom": "${CONTINUED:-}",
  "how": "from empty hands on a fresh world${CONTINUED:+, in steps from save to save}; nothing given, no teleports, no op" }
J
tar -C "$(dirname "$T")" -czf "$SAVES/$NAME.tgz.part" "$NAME" && mv "$SAVES/$NAME.tgz.part" "$SAVES/$NAME.tgz"
rm -rf "$(dirname "$T")"
echo "saved $SAVES/$NAME.tgz"
