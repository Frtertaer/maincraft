#!/usr/bin/env bash
# A long-lived server for checking single actions with items from the console: lab.sh <seed> <port> [tick rate]
# Never used for run statistics.
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
DIR=/home/claude/srv/lab-$2
rm -rf "$DIR"; mkdir -p "$DIR"
CACHE=${WORLDS:-/home/claude/srv/worlds}/$1
[ -d "$CACHE" ] && cp -r "$CACHE"/. "$DIR/"
exec "$HERE/bench/server.sh" "$DIR" "$2" "$1" "${3:-100}"
