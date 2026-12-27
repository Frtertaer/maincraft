#!/usr/bin/env bash
# Start a throwaway Paper world outside the repository.
# usage: server.sh <dir> <port> <seed> [tick-rate]
# HARDCORE=1 makes it a real hardcore world: hard, one life.
# Above 20 ticks per second the server runs with the class patched by fast-paper.py (see there why).
# Monsters, view and simulation distance are the ones of the plain game, a lighter world would not count.
# Console: write to <dir>/console (fifo). Base server files: $PAPER_BASE.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
DIR=$1; PORT=$2; SEED=$3; RATE=${4:-20}
BASE=${PAPER_BASE:-/home/claude/srv/base}
mkdir -p "$DIR"; cd "$DIR" || exit 1
for f in paper.jar cache libraries versions; do [ -e "$f" ] || ln -s "$BASE/$f" "$f"; done
for f in eula.txt config spigot.yml bukkit.yml; do [ -e "$f" ] || cp -r "$BASE/$f" . 2>/dev/null; done
grep -q "^  monsters: 70$" bukkit.yml || { echo "bukkit.yml: not the monster limit of the plain game" >&2; exit 1; }
mkdir -p plugins/bStats && printf 'enabled: false\nserverUuid: "00000000-0000-0000-0000-000000000000"\nlogFailedRequests: false\n' > plugins/bStats/config.yml
[ -f server.properties ] || cat > server.properties <<P
server-ip=127.0.0.1
server-port=$PORT
level-seed=$SEED
level-name=world
online-mode=false
enforce-secure-profile=false
difficulty=$([ -n "${HARDCORE:-}" ] && echo hard || echo normal)
gamemode=survival
force-gamemode=true
hardcore=$([ -n "${HARDCORE:-}" ] && echo true || echo false)
spawn-protection=0
view-distance=10
simulation-distance=10
max-tick-time=-1
sync-chunk-writes=false
network-compression-threshold=-1
allow-flight=false
max-players=3
motd=mole bench
P
[ -p console ] || mkfifo console
[ "$RATE" = 20 ] || (sleep 1; echo "tick rate $RATE" > console) &
# hold the fifo open so the server never sees EOF
exec 3<>console
JAVA=(java -Xms700M "-Xmx${HEAP:-1800M}" -XX:+UseG1GC -XX:MaxGCPauseMillis=100 -Dpaper.playerconnection.keepalive=300)
if [ "$RATE" = 20 ]; then exec "${JAVA[@]}" -jar paper.jar --nogui <&3 > server.log 2>&1; fi
[ -d "$BASE/fast-$RATE" ] || python3 -I "$HERE/fast-paper.py" "$BASE" "$RATE" > /dev/null
CP="$BASE/fast-$RATE:$(ls "$BASE"/versions/*/*.jar | head -1):$(find "$BASE/libraries" -name '*.jar' | tr '\n' ':')"
exec "${JAVA[@]}" -cp "$CP" org.bukkit.craftbukkit.Main --nogui <&3 > server.log 2>&1
