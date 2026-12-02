#!/usr/bin/env bash
set -euo pipefail

ROOT=/workspace/maincraft
SERVER="$ROOT/server"
CHECKPOINT="$ROOT/checkpoints/split5_fortress_found"
PLAYER_UUID=53f927d4-9c5d-3cf4-a8de-133fd1b7468e
EXPECTED_MD5=db0cb69281ac9a1be6c4451de3c817a6
TS=$(date -u +%Y%m%d_%H%M%S)

cd "$ROOT"
[ "$PWD" = "$ROOT" ] || { echo "bad root: $PWD" >&2; exit 2; }
[ -d "$SERVER" ] || { echo "missing server dir" >&2; exit 2; }
[ -d "$CHECKPOINT/speedrun1" ] || { echo "missing checkpoint worlds" >&2; exit 2; }
mkdir -p "$ROOT/backups" "$ROOT/reports" "$ROOT/logs"

project_pids() {
  local proc pid cmd cwd
  for proc in /proc/[0-9]*; do
    [ -d "$proc" ] || continue
    pid=${proc#/proc/}
    cmd=$(tr '\0' ' ' < "$proc/cmdline" 2>/dev/null || true)
    cwd=$(readlink "$proc/cwd" 2>/dev/null || true)
    [ "$cwd" = "$SERVER" ] || continue
    if [[ "$cmd" == *paper.jar* || "$cmd" == *start-parallel.sh* ]]; then
      printf '%s\n' "$pid"
    fi
  done
}

paper_pids() {
  local proc pid cmd cwd
  for proc in /proc/[0-9]*; do
    [ -d "$proc" ] || continue
    pid=${proc#/proc/}
    cmd=$(tr '\0' ' ' < "$proc/cmdline" 2>/dev/null || true)
    cwd=$(readlink "$proc/cwd" 2>/dev/null || true)
    if [ "$cwd" = "$SERVER" ] && [[ "$cmd" == *paper.jar* ]]; then
      printf '%s\n' "$pid"
    fi
  done
}

stop_project_paper() {
  local pids=() pid n alive
  while IFS= read -r pid; do pids+=("$pid"); done < <(project_pids)
  [ "${#pids[@]}" -eq 0 ] && return 0
  for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
  for n in $(seq 1 40); do
    alive=0
    for pid in "${pids[@]}"; do kill -0 "$pid" 2>/dev/null && alive=1 || true; done
    [ "$alive" = 0 ] && return 0
    sleep 0.5
  done
  for pid in "${pids[@]}"; do
    if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
  done
}

if [ -n "$(git status --porcelain -- agent/)" ]; then
  echo "agent/ is not clean; refusing run" >&2
  exit 3
fi

stop_project_paper
for n in $(seq 1 20); do
  [ -z "$(paper_pids)" ] && break
  sleep 0.5
done
[ -z "$(paper_pids)" ] || { echo "project paper.jar still alive" >&2; exit 4; }

BACKUP_DIR="$ROOT/backups/pre-run-$TS"
mkdir -p "$BACKUP_DIR"
for w in speedrun1 speedrun1_nether speedrun1_the_end; do
  if [ -e "$SERVER/$w" ]; then mv "$SERVER/$w" "$BACKUP_DIR/$w"; fi
  cp -a "$CHECKPOINT/$w" "$SERVER/$w"
done

RESTORE_MD5=$(md5sum "$SERVER/speedrun1/playerdata/$PLAYER_UUID.dat" | awk '{print $1}')
if [ "$RESTORE_MD5" != "$EXPECTED_MD5" ]; then
  echo "playerdata md5 mismatch: $RESTORE_MD5 != $EXPECTED_MD5" >&2
  exit 5
fi
MD5_CLEAN="ok:$RESTORE_MD5"

mkdir -p "$SERVER/logs"
CONSOLE_OUT="$SERVER/logs/console-split5.out"
LAUNCH_EPOCH=$(date +%s)
nohup bash "$SERVER/start-parallel.sh" >> "$CONSOLE_OUT" 2>&1 &

PAPER_PID=""
DONE_LINE=""
PORT_OPEN=no
for n in $(seq 1 180); do
  mapfile -t pp < <(paper_pids)
  if [ "${#pp[@]}" -eq 1 ]; then PAPER_PID="${pp[0]}"; else PAPER_PID=""; fi
  if [ -f "$SERVER/logs/latest.log" ] && [ "$(stat -c %Y "$SERVER/logs/latest.log" 2>/dev/null || echo 0)" -ge "$LAUNCH_EPOCH" ]; then
    DONE_LINE=$(awk '/Done \(/ {line=$0} END {print line}' "$SERVER/logs/latest.log" 2>/dev/null || true)
  fi
  if (echo > /dev/tcp/127.0.0.1/25565) 2>/dev/null; then PORT_OPEN=yes; else PORT_OPEN=no; fi
  if [ -n "$PAPER_PID" ] && [ -n "$DONE_LINE" ] && [ "$PORT_OPEN" = yes ]; then break; fi
  sleep 1
done
if [ -z "$PAPER_PID" ] || [ -z "$DONE_LINE" ] || [ "$PORT_OPEN" != yes ]; then
  echo "paper did not become ready" >&2
  exit 6
fi

HEAD=$(git log -1 --oneline)
set +e
NODE_OPTIONS="--max-old-space-size=2048" RUN_MAX_DEATHS=1 RUN_SPLIT5_MS="${RUN_SPLIT5_MS:-1200000}" bash "$ROOT/agent/start-bot.sh"
BOT_RC=$?
set -e

HEAD="$HEAD" MD5_CLEAN="$MD5_CLEAN" BACKUP_DIR="$BACKUP_DIR" PAPER_PID="$PAPER_PID" DONE_LINE="$DONE_LINE" BOT_RC="$BOT_RC" \
  node "$ROOT/agent/scripts/dump-run.mjs"
printf 'RUN_DUMP=%s\n' "$ROOT/reports/RUN_DUMP.txt"
exit "$BOT_RC"
