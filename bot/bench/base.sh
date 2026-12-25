#!/usr/bin/env bash
# Server files for the debug worlds, copied from server-lane2 of this repository: base.sh <target dir>
set -eu
SRC=$(cd "$(dirname "$0")/../../server-lane2" && pwd)
mkdir -p "$1"
cp -r "$SRC"/{paper.jar,cache,libraries,versions,eula.txt,config,spigot.yml,bukkit.yml} "$1/"
sed -i '/^spark:/,/^[a-z]/s/  enabled: true/  enabled: false/' "$1/config/paper-global.yml"
# the template is lighter than the game (20 monsters instead of 70): the bot must meet as many as any player does
sed -i -E '/^spawn-limits:/,/^[a-z]/s/^  monsters: .*/  monsters: 70/' "$1/bukkit.yml"
grep -q '^  monsters: 70$' "$1/bukkit.yml"
