#!/usr/bin/env bash
# Start a throwaway Paper world outside the repository.
# usage: server.sh <dir> <port> <seed> [tick-rate]
# Console: write to <dir>/console (fifo). Base server files: $PAPER_BASE.
set -u
DIR=$1; PORT=$2; SEED=$3; RATE=${4:-20}
BASE=${PAPER_BASE:-/home/claude/srv/base}
mkdir -p "$DIR"; cd "$DIR" || exit 1
for f in paper.jar cache libraries versions; do [ -e "$f" ] || ln -s "$BASE/$f" "$f"; done
cp -n "$BASE/eula.txt" .
[ -f server.properties ] || cat > server.properties <<P
server-ip=127.0.0.1
server-port=$PORT
level-seed=$SEED
level-name=world
online-mode=false
enforce-secure-profile=false
difficulty=normal
gamemode=survival
force-gamemode=true
hardcore=false
spawn-protection=0
view-distance=${VIEW:-10}
simulation-distance=${SIM:-8}
max-tick-time=-1
sync-chunk-writes=false
network-compression-threshold=-1
allow-flight=true
max-players=3
motd=mole bench
P
[ -p console ] || mkfifo console
[ "$RATE" = 20 ] || (sleep 1; echo "tick rate $RATE" > console) &
# hold the fifo open so the server never sees EOF
exec 3<>console
exec java -Xms${HEAP:-1800M} -Xmx${HEAP:-1800M} -XX:+UseG1GC -XX:MaxGCPauseMillis=100 \
  -Dpaper.playerconnection.keepalive=300 -Dbstats.relocatecheck=false \
  -jar paper.jar --nogui <&3 > server.log 2>&1
