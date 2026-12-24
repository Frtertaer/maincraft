#!/usr/bin/env bash
# Server files for the debug worlds, copied from server-lane2 of this repository: base.sh <target dir>
set -eu
SRC=$(cd "$(dirname "$0")/../../server-lane2" && pwd)
mkdir -p "$1"
cp -r "$SRC"/{paper.jar,cache,libraries,versions,eula.txt,config,spigot.yml,bukkit.yml} "$1/"
sed -i '/^spark:/,/^[a-z]/s/  enabled: true/  enabled: false/' "$1/config/paper-global.yml"
