#!/usr/bin/env bash
# Parallel split5 batch harness. Each slot gets a throwaway Paper server and a
# throwaway copy of the bot source under /tmp, so shared logs/ledgers/reports
# cannot cross-contaminate lanes and the repository checkpoints stay read-only.
set -euo pipefail

ROOT=/workspace/maincraft
SERVER="$ROOT/server"
CHECKPOINT="$ROOT/checkpoints/split5_fortress_found"
PLAYER_UUID=53f927d4-9c5d-3cf4-a8de-133fd1b7468e
EXPECTED_MD5=db0cb69281ac9a1be6c4451de3c817a6
EXPECTED_CHECKPOINT_POS=184,72,-148
EXPECTED_CHECKPOINT_WORLD=speedrun1_nether
BASE_PORT=${BASE_PORT:-25565}
BASE_RCON_PORT=${BASE_RCON_PORT:-35575}
BASE_QUERY_PORT=${BASE_QUERY_PORT:-35675}
SERIAL_BOOT=${SERIAL_BOOT:-1}
POST_BOOT_SLEEP=${POST_BOOT_SLEEP:-5}
STAGGER_SEC=${STAGGER_SEC:-25}
READY_TIMEOUT_SEC=${READY_TIMEOUT_SEC:-240}
STOP_TIMEOUT_SEC=${STOP_TIMEOUT_SEC:-20}
RUN_SPLIT5_MS=${RUN_SPLIT5_MS:-1200000}
RUN_MAX_DEATHS=${RUN_MAX_DEATHS:-1}
PAPER_XMX=${PAPER_XMX:-2G}
PAPER_XMS=${PAPER_XMS:-$PAPER_XMX}
KEEP_TMP=${KEEP_TMP:-0}
USE_TASKSET=${USE_TASKSET:-0}
SEED_BOT_STATE=${SEED_BOT_STATE:-1}
DRY_RUN=0
N=3
N_SET=0

usage() {
  cat <<'USAGE'
Usage: bash agent/scripts/run-split5-batch.sh [--dry-run] [N]

Runs N isolated split5 slots (default 3). Slot i listens on BASE_PORT+i-1
(BASE_PORT default 25565). --dry-run prepares and validates the isolated slot
layout plus the BATCH_DUMP template without starting Paper or Node.
USEFUL_ENV: SERIAL_BOOT=1 POST_BOOT_SLEEP=5 STAGGER_SEC=25
            READY_TIMEOUT_SEC=240 RUN_SPLIT5_MS=1200000 PAPER_XMX=2G
            RUN_MAX_DEATHS=1 KEEP_TMP=0 USE_TASKSET=0 BASE_PORT=25565
            SEED_BOT_STATE=1 (copy current small logs/*.json + clear-run.log
            into each isolated slot as identical initial memory)
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run|--dry)
      DRY_RUN=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    ''|*[!0-9]*)
      echo "unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [ "$N_SET" = 1 ]; then
        echo "N given more than once" >&2
        exit 2
      fi
      N="$1"
      N_SET=1
      ;;
  esac
  shift
done

if [ "$N" -lt 1 ] || [ "$N" -gt 16 ]; then
  echo "N must be 1..16" >&2
  exit 2
fi
if ! [[ "$BASE_PORT" =~ ^[0-9]+$ ]] || [ "$BASE_PORT" -lt 1024 ] || [ $((BASE_PORT + N - 1)) -gt 65535 ]; then
  echo "BASE_PORT/N port range is invalid" >&2
  exit 2
fi
if ! [[ "$BASE_RCON_PORT" =~ ^[0-9]+$ ]] || [ $((BASE_RCON_PORT + N - 1)) -gt 65535 ]; then
  echo "BASE_RCON_PORT/N port range is invalid" >&2
  exit 2
fi
if ! [[ "$BASE_QUERY_PORT" =~ ^[0-9]+$ ]] || [ $((BASE_QUERY_PORT + N - 1)) -gt 65535 ]; then
  echo "BASE_QUERY_PORT/N port range is invalid" >&2
  exit 2
fi
if ! [[ "$STAGGER_SEC" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  echo "STAGGER_SEC must be a non-negative number" >&2
  exit 2
fi
if [ "$SERIAL_BOOT" != 0 ] && [ "$SERIAL_BOOT" != 1 ]; then
  echo "SERIAL_BOOT must be 0 or 1" >&2
  exit 2
fi
if ! [[ "$POST_BOOT_SLEEP" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  echo "POST_BOOT_SLEEP must be a non-negative number" >&2
  exit 2
fi
if ! [[ "$PAPER_XMS" =~ ^[0-9]+[mMgG]$ ]] || ! [[ "$PAPER_XMX" =~ ^[0-9]+[mMgG]$ ]]; then
  echo "PAPER_XMS/PAPER_XMX must use a JVM size like 2048M or 2G" >&2
  exit 2
fi
mem_size_mb() {
  local size=$1 num unit
  num=${size%[mMgG]}
  unit=${size: -1}
  if [[ "$unit" =~ [gG] ]]; then
    printf '%s\n' $((num * 1024))
  else
    printf '%s\n' "$num"
  fi
}
if [ "$(mem_size_mb "$PAPER_XMS")" -gt "$(mem_size_mb "$PAPER_XMX")" ]; then
  echo "PAPER_XMS must not exceed PAPER_XMX" >&2
  exit 2
fi
if ! [[ "$READY_TIMEOUT_SEC" =~ ^[0-9]+$ ]] || ! [[ "$STOP_TIMEOUT_SEC" =~ ^[0-9]+$ ]]; then
  echo "READY_TIMEOUT_SEC/STOP_TIMEOUT_SEC must be integers" >&2
  exit 2
fi

cd "$ROOT"
[ "$PWD" = "$ROOT" ] || { echo "bad root: $PWD" >&2; exit 2; }
[ -d "$SERVER" ] || { echo "missing server dir" >&2; exit 2; }
[ -d "$CHECKPOINT/speedrun1" ] && [ -d "$CHECKPOINT/$EXPECTED_CHECKPOINT_WORLD" ] && [ -d "$CHECKPOINT/speedrun1_the_end" ] || { echo "missing checkpoint worlds: $CHECKPOINT" >&2; exit 2; }
[ -d "$ROOT/agent/src" ] || { echo "missing agent/src" >&2; exit 2; }
[ -d "$ROOT/agent/node_modules" ] || { echo "missing agent/node_modules" >&2; exit 2; }
[ -f "$SERVER/paper.jar" ] || { echo "missing server/paper.jar" >&2; exit 2; }

DEFAULT_JAVA=/home/box/tools/jdk21/jdk-21.0.12.1+1/bin/java
if [ -x "$DEFAULT_JAVA" ]; then
  JAVA_BIN=${JAVA_BIN:-$DEFAULT_JAVA}
else
  JAVA_BIN=${JAVA_BIN:-$(command -v java 2>/dev/null || true)}
fi
NODE_BIN=${NODE_BIN:-$(command -v node 2>/dev/null || true)}
[ -x "$JAVA_BIN" ] || { echo "java not found (set JAVA_BIN)" >&2; exit 2; }
[ -x "$NODE_BIN" ] || { echo "node not found (set NODE_BIN)" >&2; exit 2; }

GIT_HEAD=$(git log -1 --oneline 2>/dev/null || echo unavailable)
SHORTSHA=$(git rev-parse --short HEAD 2>/dev/null || echo nogit)
GIT_STATUS_AGENT=$(git status -s agent/ 2>/dev/null || true)
# The harness script itself is necessarily uncommitted during its first
# validation. Any other agent/ mutation still makes the batch non-reproducible.
BLOCKING_AGENT_STATUS=$(printf '%s\n' "$GIT_STATUS_AGENT" | grep -v '^.. agent/scripts/run-split5-batch\.sh$' | grep -v '^$' || true)
if [ -n "$BLOCKING_AGENT_STATUS" ]; then
  echo "agent/ is not clean; refusing run" >&2
  printf '%s\n' "$BLOCKING_AGENT_STATUS" >&2
  exit 3
fi

PLAYERDATA_SRC="$CHECKPOINT/speedrun1/playerdata/$PLAYER_UUID.dat"
[ -f "$PLAYERDATA_SRC" ] || { echo "missing checkpoint playerdata" >&2; exit 2; }
CHECKPOINT_PLAYER_MD5=$(md5sum "$PLAYERDATA_SRC" | awk '{print $1}')
if [ "$CHECKPOINT_PLAYER_MD5" != "$EXPECTED_MD5" ]; then
  echo "checkpoint playerdata md5 mismatch: $CHECKPOINT_PLAYER_MD5 != $EXPECTED_MD5" >&2
  exit 5
fi
MD5_CLEAN="ok:$CHECKPOINT_PLAYER_MD5"
CHECKPOINT_META="$CHECKPOINT/checkpoint.json"
[ -f "$CHECKPOINT_META" ] || { echo "missing checkpoint metadata: $CHECKPOINT_META" >&2; exit 2; }
CHECKPOINT_POS=$(python3 - "$CHECKPOINT_META" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as f:
    print(json.load(f).get("pos", ""))
PY
)
if [ "$CHECKPOINT_POS" != "$EXPECTED_CHECKPOINT_POS" ]; then
  echo "checkpoint start mismatch: @$CHECKPOINT_POS != @$EXPECTED_CHECKPOINT_POS in $EXPECTED_CHECKPOINT_WORLD" >&2
  exit 5
fi
CHECKPOINT_TREE_MD5=$(python3 - "$CHECKPOINT" <<'PY'
import hashlib
import pathlib
import sys
root = pathlib.Path(sys.argv[1])
h = hashlib.md5()
for p in sorted(root.rglob("*"), key=lambda x: x.as_posix()):
    rel = p.relative_to(root).as_posix()
    if p.is_symlink():
        h.update(rel.encode() + b"\0symlink\0" + str(p.readlink()).encode() + b"\0")
    elif p.is_file():
        h.update(rel.encode() + b"\0file\0")
        with p.open("rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
print(h.hexdigest())
PY
)
SCRIPT_SHA256=$(sha256sum "$ROOT/agent/scripts/run-split5-batch.sh" 2>/dev/null | awk '{print $1}' || echo unknown)
NPROC_COUNT=$(nproc 2>/dev/null || echo unknown)
UPTIME_BEFORE=$(cat /proc/uptime 2>/dev/null || echo unknown)
LOADAVG_BEFORE=$(cat /proc/loadavg 2>/dev/null || echo unknown)

TS=$(date -u +%Y%m%d_%H%M%S)
if [ "$DRY_RUN" = 1 ]; then
  BATCH_ID="batch_dryrun_${TS}_${SHORTSHA}"
else
  BATCH_ID="batch_${TS}_${SHORTSHA}"
fi
BATCH_DIR="$ROOT/reports/$BATCH_ID"
if [ -e "$BATCH_DIR" ]; then
  BATCH_ID="${BATCH_ID}_$$"
  BATCH_DIR="$ROOT/reports/$BATCH_ID"
fi
TMPROOT=$(mktemp -d "/tmp/maincraft-batch-${TS}.XXXXXX")
chmod 700 "$TMPROOT"
mkdir -p "$ROOT/reports" "$BATCH_DIR"

FINALIZED=0
BATCH_INTERRUPTED=
SERVER_TEMPLATE="$TMPROOT/server-launch-template.sh"
BOT_TEMPLATE="$TMPROOT/run-bot-template.sh"
declare -A SERVER_PIDS=()
declare -A SERVER_PGIDS=()
declare -A SERVER_LAUNCH_EPOCH=()
declare -A DONE_LINES=()
declare -A BOT_PIDS=()
declare -A BOT_PGIDS=()
declare -A BOT_STARTED=()
declare -A BOT_RCS=()
declare -A SLOT_FAILED=()

port_in_use() {
  local port=$1
  (echo > "/dev/tcp/127.0.0.1/$port") 2>/dev/null
}

group_alive() {
  local pgid=${1:-}
  [ -n "$pgid" ] || return 1
  ps -eo pgid=,stat= 2>/dev/null | awk -v pg="$pgid" '$1 == pg && $2 !~ /^Z/ { found=1 } END { exit(found ? 0 : 1) }'
}

capture_pgid() {
  local pid=$1 pgid n
  for n in $(seq 1 20); do
    pgid=$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d '[:space:]' || true)
    if [ "$pgid" = "$pid" ]; then
      printf '%s\n' "$pgid"
      return 0
    fi
    sleep 0.05
  done
  return 1
}

stop_group() {
  local pgid=${1:-} pid=${2:-} n loops
  [ -n "$pgid" ] || return 0
  if group_alive "$pgid"; then
    kill -TERM -- "-$pgid" 2>/dev/null || true
    loops=$((STOP_TIMEOUT_SEC * 4))
    for n in $(seq 1 "$loops"); do
      group_alive "$pgid" || break
      sleep 0.25
    done
    if group_alive "$pgid"; then
      kill -KILL -- "-$pgid" 2>/dev/null || true
    fi
  fi
  if [ -n "$pid" ]; then
    wait "$pid" 2>/dev/null || true
  fi
}

stop_all() {
  local slot
  for slot in $(seq 1 "$N"); do
    stop_group "${BOT_PGIDS[$slot]:-}" "${BOT_PIDS[$slot]:-}"
  done
  for slot in $(seq 1 "$N"); do
    stop_group "${SERVER_PGIDS[$slot]:-}" "${SERVER_PIDS[$slot]:-}"
  done
}

cleanup_tmp() {
  if [ "$KEEP_TMP" = 1 ]; then
    [ -z "$TMPROOT" ] || echo "TMP_CLEANUP kept $TMPROOT"
    return 0
  fi
  case "$TMPROOT" in
    /tmp/maincraft-batch-*)
      if [ -d "$TMPROOT" ]; then
        rm -rf -- "$TMPROOT"
        echo "TMP_CLEANUP removed $TMPROOT"
      fi
      ;;
  esac
}

on_exit() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  stop_all
  if [ "$FINALIZED" != 1 ] && [ -n "$BATCH_DIR" ]; then
    finalize_batch
  fi
  cleanup_tmp
  exit "$rc"
}

on_int() {
  BATCH_INTERRUPTED=SIGINT
  exit 130
}

on_term() {
  BATCH_INTERRUPTED=SIGTERM
  exit 143
}

write_server_properties() {
  local props=$1 port=$2 slot=$3
  python3 - "$props" "$port" "$slot" "$BASE_RCON_PORT" "$BASE_QUERY_PORT" <<'PY'
import pathlib
import sys
props = pathlib.Path(sys.argv[1])
port = int(sys.argv[2])
slot = int(sys.argv[3])
rcon = int(sys.argv[4]) + slot - 1
query = int(sys.argv[5]) + slot - 1
wanted = {
    "server-ip": "127.0.0.1",
    "server-port": str(port),
    "enable-rcon": "false",
    "enable-query": "false",
    "rcon.port": str(rcon),
    "query.port": str(query),
}
lines = props.read_text().splitlines()
out = []
seen = set()
for line in lines:
    if not line.lstrip().startswith("#") and "=" in line:
        key = line.split("=", 1)[0].strip()
        if key in wanted:
            out.append(f"{key}={wanted[key]}")
            seen.add(key)
            continue
    out.append(line)
for key, value in wanted.items():
    if key not in seen:
        out.append(f"{key}={value}")
props.write_text("\n".join(out) + "\n")
PY
}

write_process_templates() {
  cat > "$SERVER_TEMPLATE" <<'EOF_SERVER_TEMPLATE'
#!/usr/bin/env bash
set -u
cd "$SLOT_SERVER_DIR" || exit 1
FIFO="$SLOT_FIFO"
if [ -e "$FIFO" ] && [ ! -p "$FIFO" ]; then rm -f "$FIFO"; fi
[ -p "$FIFO" ] || mkfifo "$FIFO"
if [ -n "${TASKSET_CPUS:-}" ] && command -v taskset >/dev/null 2>&1; then
  tail -f "$FIFO" | exec taskset -c "$TASKSET_CPUS" "$JAVA_BIN" \
    -Xms"$PAPER_XMS" -Xmx"$PAPER_XMX" \
    -XX:+UseG1GC -XX:MaxGCPauseMillis=100 \
    -Dpaper.playerconnection.keepalive=300 \
    -Dmc.lane.id="$LANE_ID" \
    -jar paper.jar --nogui
else
  tail -f "$FIFO" | exec "$JAVA_BIN" \
    -Xms"$PAPER_XMS" -Xmx"$PAPER_XMX" \
    -XX:+UseG1GC -XX:MaxGCPauseMillis=100 \
    -Dpaper.playerconnection.keepalive=300 \
    -Dmc.lane.id="$LANE_ID" \
    -jar paper.jar --nogui
fi
EOF_SERVER_TEMPLATE
  chmod +x "$SERVER_TEMPLATE"

  cat > "$BOT_TEMPLATE" <<'EOF_BOT_TEMPLATE'
#!/usr/bin/env bash
set -u
cd "$SLOT_AGENT_DIR" || exit 1
mkdir -p "$SLOT_LOG_DIR" "$SLOT_REPORT_DIR" "$SLOT_CHECKPOINTS_DIR"
META="$SLOT_META"
START_EPOCH=$(date +%s)
START_UTC=$(date -u +%Y-%m-%dT%H:%M:%SZ)
write_meta() {
  local rc="$1" end_epoch end_utc done_s
  end_epoch=$(date +%s)
  end_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  done_s=$((end_epoch - START_EPOCH))
  {
    printf 'bot_rc=%s\n' "$rc"
    printf 'bot_started_epoch=%s\n' "$START_EPOCH"
    printf 'bot_started_utc=%s\n' "$START_UTC"
    printf 'bot_finished_epoch=%s\n' "$end_epoch"
    printf 'bot_finished_utc=%s\n' "$end_utc"
    printf 'done_s=%s\n' "$done_s"
    printf 'skip_reason=\n'
  } > "$META"
}
trap 'write_meta 143; exit 143' TERM
trap 'write_meta 130; exit 130' INT
env \
  NODE_OPTIONS="--max-old-space-size=2048" \
  RUN_MAX_DEATHS="$RUN_MAX_DEATHS_VALUE" \
  RUN_SPLIT5_MS="$RUN_SPLIT5_MS_VALUE" \
  MC_HOST="127.0.0.1" \
  MC_PORT="$SLOT_PORT" \
  MAINCRAFT_CONFIG="$SLOT_AGENT_DIR/config.json" \
  RUN_REPORTS_DIR="$SLOT_REPORT_DIR" \
  RUN_CHECKPOINTS_DIR="$SLOT_CHECKPOINTS_DIR" \
  MC_SERVER_DIR="$SLOT_SERVER_DIR" \
  MC_WORLD_NAME="speedrun1" \
  MC_CONSOLE_FIFO="$SLOT_FIFO" \
  MC_SERVER_START="$SLOT_NO_RESPAWN" \
  "$NODE_BIN" \
  --max-old-space-size=3072 \
  --report-on-signal \
  --report-signal=SIGUSR2 \
  --report-filename="$SLOT_LOG_DIR/node-report.json" \
  src/clear-run.js \
  >> "$SLOT_LOG_DIR/clear-run.log" \
  2>> "$SLOT_LOG_DIR/clear-run.err"
rc=$?
write_meta "$rc"
exit "$rc"
EOF_BOT_TEMPLATE
  chmod +x "$BOT_TEMPLATE"
  bash -n "$SERVER_TEMPLATE"
  bash -n "$BOT_TEMPLATE"
}

copy_agent_tree() {
  local dest=$1
  mkdir -p "$dest"
  cp -a "$ROOT/agent/src" "$dest/src"
  cp -a "$ROOT/agent/scripts" "$dest/scripts"
  cp -a "$ROOT/agent/package.json" "$dest/package.json"
  [ ! -f "$ROOT/agent/package-lock.json" ] || cp -a "$ROOT/agent/package-lock.json" "$dest/package-lock.json"
  cp -a "$ROOT/agent/config.json" "$dest/config.json"
  if [ -f "$ROOT/agent/.env" ]; then
    cp -a "$ROOT/agent/.env" "$dest/.env"
    chmod 600 "$dest/.env" 2>/dev/null || true
  fi
  ln -s "$ROOT/agent/node_modules" "$dest/node_modules"
}

seed_checkpoint_metadata() {
  local slotdir=$1 ck ckmeta tag
  mkdir -p "$slotdir/checkpoints"
  shopt -s nullglob
  for ckmeta in "$ROOT/checkpoints"/*/checkpoint.json; do
    ck=${ckmeta%/checkpoint.json}
    tag=${ck##*/}
    mkdir -p "$slotdir/checkpoints/$tag"
    cp -a "$ckmeta" "$slotdir/checkpoints/$tag/checkpoint.json" 2>/dev/null || true
  done
  shopt -u nullglob
}

seed_slot_state() {
  local slotdir=$1 state_file
  [ "$SEED_BOT_STATE" = 1 ] || return 0
  mkdir -p "$slotdir/logs"
  shopt -s nullglob
  for state_file in "$ROOT/logs"/*.json; do
    cp -a "$state_file" "$slotdir/logs/" 2>/dev/null || true
  done
  shopt -u nullglob
  # seedStrategyFromLog() reads the previous log before truncating it. Each
  # slot receives the same snapshot, then truncates and evolves its own copy.
  [ ! -f "$ROOT/logs/clear-run.log" ] || cp -a "$ROOT/logs/clear-run.log" "$slotdir/logs/clear-run.log" 2>/dev/null || true
}

copy_server_tree() {
  local dest=$1
  mkdir -p "$dest"
  local item base
  shopt -s nullglob
  for item in "$SERVER"/*; do
    base=${item##*/}
    case "$base" in
      paper.jar|cache|libraries|versions|plugins|config|logs|crash-reports|speedrun1|speedrun1_nether|speedrun1_the_end|world*|*.out|.pre*)
        continue
        ;;
    esac
    if [ -f "$item" ]; then cp -a "$item" "$dest/$base"; fi
  done
  shopt -u nullglob
  [ ! -d "$SERVER/plugins" ] || cp -a "$SERVER/plugins" "$dest/plugins"
  [ ! -d "$SERVER/config" ] || cp -a "$SERVER/config" "$dest/config"
  local heavy
  for heavy in paper.jar cache libraries versions; do
    if [ -e "$SERVER/$heavy" ]; then ln -s "$SERVER/$heavy" "$dest/$heavy"; fi
  done
}

prepare_slot() {
  local slot=$1 port slotdir srv ag fifo
  port=$((BASE_PORT + slot - 1))
  slotdir="$TMPROOT/slot_$slot"
  srv="$slotdir/server"
  ag="$slotdir/agent"
  fifo="$slotdir/console-in"
  mkdir -p "$slotdir" "$srv" "$ag" "$slotdir/logs" "$slotdir/reports" "$slotdir/checkpoints"
  seed_checkpoint_metadata "$slotdir"
  seed_slot_state "$slotdir"

  copy_server_tree "$srv"
  local w
  for w in speedrun1 speedrun1_nether speedrun1_the_end; do
    cp -a "$CHECKPOINT/$w" "$srv/$w"
  done
  write_server_properties "$srv/server.properties" "$port" "$slot"
  copy_agent_tree "$ag"

  local copied_md5
  copied_md5=$(md5sum "$srv/speedrun1/playerdata/$PLAYER_UUID.dat" | awk '{print $1}')
  if [ "$copied_md5" != "$EXPECTED_MD5" ]; then
    echo "slot $slot copied playerdata md5 mismatch: $copied_md5" >&2
    exit 5
  fi

  {
    printf 'slot=%s\n' "$slot"
    printf 'port=%s\n' "$port"
    printf 'slot_dir=%s\n' "$slotdir"
    printf 'server_dir=%s\n' "$srv"
    printf 'agent_dir=%s\n' "$ag"
    printf 'fifo=%s\n' "$fifo"
    printf 'checkpoint_md5=%s\n' "$copied_md5"
  } > "$slotdir/slot.meta"
}

validate_dry_layout() {
  local out="$BATCH_DIR/dry-run-checks.txt"
  : > "$out"
  local slot port rport qport props srv ag line_count seen_ports seen_rports seen_qports
  seen_ports=""; seen_rports=""; seen_qports=""
  for slot in $(seq 1 "$N"); do
    port=$((BASE_PORT + slot - 1))
    rport=$((BASE_RCON_PORT + slot - 1))
    qport=$((BASE_QUERY_PORT + slot - 1))
    case " $seen_ports " in *" $port "*) echo "dry validation duplicate game port $port" >&2; return 1;; esac
    case " $seen_rports " in *" $rport "*) echo "dry validation duplicate rcon port $rport" >&2; return 1;; esac
    case " $seen_qports " in *" $qport "*) echo "dry validation duplicate query port $qport" >&2; return 1;; esac
    seen_ports="$seen_ports $port"; seen_rports="$seen_rports $rport"; seen_qports="$seen_qports $qport"
    props="$TMPROOT/slot_$slot/server/server.properties"
    srv="$TMPROOT/slot_$slot/server"
    ag="$TMPROOT/slot_$slot/agent"
    grep -q "^server-port=$port$" "$props" || { echo "dry slot $slot: bad server-port" >&2; return 1; }
    grep -q '^enable-rcon=false$' "$props" || { echo "dry slot $slot: rcon not disabled" >&2; return 1; }
    grep -q '^enable-query=false$' "$props" || { echo "dry slot $slot: query not disabled" >&2; return 1; }
    [ -L "$srv/paper.jar" ] || { echo "dry slot $slot: paper.jar is not a symlink" >&2; return 1; }
    [ -L "$srv/cache" ] && [ -L "$srv/libraries" ] && [ -L "$srv/versions" ] || { echo "dry slot $slot: heavy artifacts are not symlinks" >&2; return 1; }
    [ -f "$srv/eula.txt" ] && [ -f "$srv/bukkit.yml" ] && [ -f "$srv/spigot.yml" ] && [ -f "$srv/ops.json" ] || { echo "dry slot $slot: missing server config copy" >&2; return 1; }
    [ -d "$srv/speedrun1" ] && [ -d "$srv/speedrun1_nether" ] && [ -d "$srv/speedrun1_the_end" ] || { echo "dry slot $slot: missing worlds" >&2; return 1; }
    [ -d "$srv/plugins" ] || { echo "dry slot $slot: missing plugins copy" >&2; return 1; }
    [ -d "$ag/src" ] && [ -L "$ag/node_modules" ] || { echo "dry slot $slot: bad isolated agent" >&2; return 1; }
    printf 'slot_%s ok port=%s rcon_port=%s query_port=%s server=%s agent=%s\n' \
      "$slot" "$port" "$((BASE_RCON_PORT + slot - 1))" "$((BASE_QUERY_PORT + slot - 1))" "$srv" "$ag" >> "$out"
  done
  line_count=$(wc -l < "$out" | tr -d ' ')
  [ "$line_count" = "$N" ] || { echo "dry validation line count mismatch" >&2; return 1; }
  echo "DRY_LAYOUT_OK slots=$N"
}

make_dry_placeholders() {
  local slot slotdir srv
  for slot in $(seq 1 "$N"); do
    slotdir="$TMPROOT/slot_$slot"
    srv="$slotdir/server"
    mkdir -p "$slotdir/reports" "$slotdir/logs" "$srv/logs"
    cat > "$slotdir/reports/LATEST_RUN.md" <<'EOF_DRY_REPORT'
# Benchmark Run — dry-run template

## Summary
| field | value |
|---|---|
| duration | 0s (0.0 min) |
| stop_reason | **DRY_RUN** |
| deaths | 0 (limit 1) |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_5 blaze rods | blaze_rod >= 7 | 20:00 | — | dry-run |

## Diagnostic Counters
| counter | value |
|---|---|
| server_lag_spikes | 0 |
EOF_DRY_REPORT
    printf '[dry-run] no Paper process was started\n' > "$srv/logs/latest.log"
    printf '[dry-run] no bot process was started\n' > "$slotdir/logs/clear-run.log"
    {
      printf 'bot_rc=dry-run\n'
      printf 'done_s=0\n'
      printf 'skip_reason=DRY_RUN\n'
    } > "$slotdir/bot.meta"
  done
}

write_skip_bot_meta() {
  local slot=$1 reason=$2 now
  now=$(date +%s)
  {
    printf 'bot_rc=127\n'
    printf 'bot_started_epoch=%s\n' "$now"
    printf 'bot_finished_epoch=%s\n' "$now"
    printf 'done_s=0\n'
    printf 'skip_reason=%s\n' "$reason"
  } > "$TMPROOT/slot_$slot/bot.meta"
}

taskset_cpus_for() {
  local slot=$1 total per start end
  [ "$USE_TASKSET" = 1 ] || return 0
  command -v taskset >/dev/null 2>&1 || return 0
  total=$(nproc 2>/dev/null || echo 0)
  [[ "$total" =~ ^[0-9]+$ ]] || return 0
  [ "$total" -ge "$N" ] || return 0
  per=$((total / N))
  [ "$per" -ge 1 ] || return 0
  start=$(( (slot - 1) * per ))
  if [ "$slot" = "$N" ]; then
    end=$((total - 1))
  else
    end=$((start + per - 1))
  fi
  printf '%s-%s\n' "$start" "$end"
}

launch_server() {
  local slot=$1 port slotdir srv fifo console pid pgid now cpus
  port=$((BASE_PORT + slot - 1))
  slotdir="$TMPROOT/slot_$slot"
  srv="$slotdir/server"
  fifo="$slotdir/console-in"
  console="$srv/logs/console-batch.out"
  mkdir -p "$srv/logs"
  cpus=$(taskset_cpus_for "$slot" || true)
  setsid env \
    SLOT_SERVER_DIR="$srv" \
    SLOT_FIFO="$fifo" \
    JAVA_BIN="$JAVA_BIN" \
    PAPER_XMS="$PAPER_XMS" \
    PAPER_XMX="$PAPER_XMX" \
    LANE_ID="lane$slot" \
    TASKSET_CPUS="$cpus" \
    bash "$SERVER_TEMPLATE" >> "$console" 2>&1 &
  pid=$!
  if ! pgid=$(capture_pgid "$pid"); then
    echo "slot $slot: setsid did not create an isolated server process group" >&2
    kill -KILL "$pid" 2>/dev/null || true
    return 1
  fi
  now=$(date +%s)
  SERVER_PIDS[$slot]=$pid
  SERVER_PGIDS[$slot]=$pgid
  SERVER_LAUNCH_EPOCH[$slot]=$now
  {
    printf 'slot=%s\n' "$slot"
    printf 'port=%s\n' "$port"
    printf 'server_pid=%s\n' "$pid"
    printf 'server_pgid=%s\n' "$pgid"
    printf 'server_started_epoch=%s\n' "$now"
    printf 'server_started_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'taskset_cpus=%s\n' "$cpus"
    printf 'paper_xms=%s\n' "$PAPER_XMS"
    printf 'paper_xmx=%s\n' "$PAPER_XMX"
  } > "$slotdir/server.meta"
  echo "slot $slot: server launching pid=$pid pgid=$pgid port=$port"
}

launch_bot() {
  local slot=$1 port slotdir srv ag fifo pid pgid now
  port=$((BASE_PORT + slot - 1))
  slotdir="$TMPROOT/slot_$slot"
  srv="$slotdir/server"
  ag="$slotdir/agent"
  fifo="$slotdir/console-in"
  mkdir -p "$slotdir/logs"
  setsid env \
    SLOT_AGENT_DIR="$ag" \
    SLOT_LOG_DIR="$slotdir/logs" \
    SLOT_REPORT_DIR="$slotdir/reports" \
    SLOT_CHECKPOINTS_DIR="$slotdir/checkpoints" \
    SLOT_META="$slotdir/bot.meta" \
    SLOT_PORT="$port" \
    SLOT_SERVER_DIR="$srv" \
    SLOT_FIFO="$fifo" \
    SLOT_NO_RESPAWN="$slotdir/no-server-respawn.sh" \
    NODE_BIN="$NODE_BIN" \
    RUN_MAX_DEATHS_VALUE="$RUN_MAX_DEATHS" \
    RUN_SPLIT5_MS_VALUE="$RUN_SPLIT5_MS" \
    bash "$BOT_TEMPLATE" >> "$slotdir/logs/bot-runner.out" 2>&1 &
  pid=$!
  if ! pgid=$(capture_pgid "$pid"); then
    echo "slot $slot: setsid did not create an isolated bot process group" >&2
    kill -KILL "$pid" 2>/dev/null || true
    return 1
  fi
  now=$(date +%s)
  BOT_PIDS[$slot]=$pid
  BOT_PGIDS[$slot]=$pgid
  BOT_STARTED[$slot]=1
  {
    printf 'slot=%s\n' "$slot"
    printf 'bot_runner_pid=%s\n' "$pid"
    printf 'bot_runner_pgid=%s\n' "$pgid"
    printf 'bot_launched_epoch=%s\n' "$now"
    printf 'bot_launched_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } > "$slotdir/bot-launch.meta"
  echo "slot $slot: bot launched pid=$pid pgid=$pgid port=$port"
}

server_ready() {
  local slot=$1 port latest done_line
  port=$((BASE_PORT + slot - 1))
  latest="$TMPROOT/slot_$slot/server/logs/latest.log"
  [ -f "$latest" ] || return 1
  done_line=$(awk '/Done \(/ {line=$0} END {print line}' "$latest" 2>/dev/null || true)
  [ -n "$done_line" ] || return 1
  port_in_use "$port" || return 1
  DONE_LINES[$slot]=$done_line
  return 0
}

mark_server_failed() {
  local slot=$1 reason=$2
  [ -n "${SLOT_FAILED[$slot]:-}" ] || return 0
  SLOT_FAILED[$slot]=$reason
  write_skip_bot_meta "$slot" "$reason"
  BOT_RCS[$slot]=127
  echo "slot $slot: $reason" >&2
  stop_group "${SERVER_PGIDS[$slot]:-}" "${SERVER_PIDS[$slot]:-}"
}

wait_server_boot() {
  local slot=$1 now
  while :; do
    if server_ready "$slot"; then
      return 0
    fi
    if ! group_alive "${SERVER_PGIDS[$slot]:-}"; then
      mark_server_failed "$slot" "SERVER_EXITED_BEFORE_READY"
      return 1
    fi
    now=$(date +%s)
    if [ $((now - ${SERVER_LAUNCH_EPOCH[$slot]:-now})) -gt "$READY_TIMEOUT_SEC" ]; then
      mark_server_failed "$slot" "SERVER_READY_TIMEOUT"
      return 1
    fi
    sleep 1
  done
}

meta_value() {
  local file=$1 key=$2
  awk -F= -v k="$key" '$1 == k { print substr($0, index($0, "=") + 1) }' "$file" 2>/dev/null | tail -1
}

copy_slot_artifacts() {
  local slot=$1 slotdir srv out artifact
  slotdir="$TMPROOT/slot_$slot"
  srv="$slotdir/server"
  out="$BATCH_DIR/slot_$slot"
  mkdir -p "$out"
  for artifact in clear-run.log clear-run.err bot-runner.out CLEAR_RUN_RESULT.md node-report.json ledger.json strategy.json death-zones.json home.json sites.json stash.json portal-sites.json corpse.json log-sites.json my-beds.json nether-portal-pos.json; do
    if [ -f "$slotdir/logs/$artifact" ]; then cp -a "$slotdir/logs/$artifact" "$out/$artifact" 2>/dev/null || true; fi
  done
  for artifact in latest.log console-batch.out; do
    if [ -f "$srv/logs/$artifact" ]; then cp -a "$srv/logs/$artifact" "$out/$artifact" 2>/dev/null || true; fi
  done
  [ ! -f "$srv/server.properties" ] || cp -a "$srv/server.properties" "$out/server.properties" 2>/dev/null || true
  [ ! -f "$slotdir/reports/LATEST_RUN.md" ] || cp -a "$slotdir/reports/LATEST_RUN.md" "$out/LATEST_RUN.md" 2>/dev/null || true
  if [ -d "$slotdir/reports/runs" ]; then
    mkdir -p "$out/runs"
    cp -a "$slotdir/reports/runs/." "$out/runs/" 2>/dev/null || true
  fi
  for artifact in slot.meta server.meta bot.meta bot-launch.meta; do
    if [ -f "$slotdir/$artifact" ]; then cp -a "$slotdir/$artifact" "$out/$artifact" 2>/dev/null || true; fi
  done
}

generate_slot_dump() {
  local slot=$1 slotdir out brc done_line paper_id dry_args=()
  slotdir="$TMPROOT/slot_$slot"
  out="$BATCH_DIR/slot_$slot"
  mkdir -p "$out" "$slotdir/reports"
  brc=${BOT_RCS[$slot]:-}
  [ -n "$brc" ] || brc=$(meta_value "$slotdir/bot.meta" bot_rc)
  if [ -z "$brc" ]; then
    if [ "$DRY_RUN" = 1 ]; then brc=dry-run; elif [ -n "$BATCH_INTERRUPTED" ]; then brc=interrupted; else brc=unknown; fi
  fi
  done_line=${DONE_LINES[$slot]:-}
  [ -n "$done_line" ] || done_line=$(awk '/Done \(/ {line=$0} END {print line}' "$slotdir/server/logs/latest.log" 2>/dev/null || true)
  [ -n "$done_line" ] || done_line=unavailable
  paper_id=${SERVER_PGIDS[$slot]:-unknown}
  if [ "$DRY_RUN" = 1 ]; then dry_args+=(--dry); fi
  if [ -f "$slotdir/agent/scripts/dump-run.mjs" ]; then
    if ! HEAD="$GIT_HEAD" \
      GIT_STATUS="$GIT_STATUS_AGENT" \
      MD5_CLEAN="$MD5_CLEAN" \
      BACKUP_DIR="isolated:$slotdir" \
      PAPER_PID="$paper_id" \
      DONE_LINE="$done_line" \
      BOT_RC="$brc" \
      "$NODE_BIN" "$slotdir/agent/scripts/dump-run.mjs" "${dry_args[@]}" > "$out/dump-run-generator.log" 2>&1; then
      printf 'RUN_DUMP generation failed; see dump-run-generator.log\n' > "$slotdir/reports/RUN_DUMP.txt"
    fi
  else
    printf 'RUN_DUMP generation unavailable: copied dump-run.mjs missing\n' > "$slotdir/reports/RUN_DUMP.txt"
  fi
  if [ -f "$slotdir/reports/RUN_DUMP.txt" ]; then
    cp -a "$slotdir/reports/RUN_DUMP.txt" "$out/RUN_DUMP.txt" 2>/dev/null || true
  fi
  if [ ! -f "$out/RUN_DUMP.txt" ]; then
    printf 'RUN_DUMP missing for slot %s\n' "$slot" > "$out/RUN_DUMP.txt"
  fi
}

write_batch_dump() {
  UPTIME_AFTER=$(cat /proc/uptime 2>/dev/null || echo unknown)
  LOADAVG_AFTER=$(cat /proc/loadavg 2>/dev/null || echo unknown)
  export BATCH_DIR BATCH_ID TMPROOT ROOT CHECKPOINT EXPECTED_MD5 CHECKPOINT_PLAYER_MD5 CHECKPOINT_TREE_MD5 MD5_CLEAN
  export EXPECTED_CHECKPOINT_POS EXPECTED_CHECKPOINT_WORLD CHECKPOINT_POS
  export GIT_HEAD GIT_STATUS_AGENT N SERIAL_BOOT POST_BOOT_SLEEP STAGGER_SEC NPROC_COUNT UPTIME_BEFORE UPTIME_AFTER LOADAVG_BEFORE LOADAVG_AFTER
  export DRY_RUN BATCH_INTERRUPTED BASE_PORT RUN_SPLIT5_MS RUN_MAX_DEATHS READY_TIMEOUT_SEC SCRIPT_SHA256 JAVA_BIN NODE_BIN SEED_BOT_STATE PAPER_XMS PAPER_XMX
  python3 <<'PY'
import datetime as dt
import json
import os
import re
import statistics
import subprocess
from pathlib import Path

batch = Path(os.environ["BATCH_DIR"])
n = int(os.environ["N"])
base_port = int(os.environ["BASE_PORT"])
dry = os.environ.get("DRY_RUN") == "1"

def read_text(path):
    try:
        return Path(path).read_text(errors="ignore")
    except Exception:
        return ""

def read_meta(path):
    out = {}
    for line in read_text(path).splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            out[k] = v
    return out

def dedup(lines):
    out = []
    for line in lines:
        if not out or out[-1] != line:
            out.append(line)
    return out

def clip(s, width=170):
    s = str(s)
    return s if len(s) <= width else s[: width - 1] + "…"

def table_value(text, field):
    m = re.search(r"^\|\s*" + re.escape(field) + r"\s*\|\s*(.*?)\s*\|\s*$", text, re.M)
    return m.group(1).strip() if m else None

def first_int(value):
    if value is None:
        return None
    m = re.search(r"-?\d+", str(value))
    return int(m.group(0)) if m else None

def final_clear_json(text):
    idx = text.rfind("=== CLEAR_RUN_JSON ===")
    if idx < 0:
        return {}
    sub = text[idx:]
    start = sub.find("{")
    if start < 0:
        return {}
    try:
        obj, _ = json.JSONDecoder().raw_decode(sub[start:])
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}

def extract_named_json(text, name):
    idx = text.rfind(f'"{name}"')
    if idx < 0:
        return {}
    start = text.find("{", idx)
    if start < 0:
        return {}
    depth = 0
    in_str = False
    esc = False
    began = False
    for pos in range(start, len(text)):
        ch = text[pos]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
            began = True
        elif ch == "}":
            depth -= 1
            if began and depth == 0:
                try:
                    obj = json.loads(text[start:pos + 1])
                    return obj if isinstance(obj, dict) else {}
                except Exception:
                    return {}
    return {}

def compact_middle(lines, limit, first=None, last=None):
    if len(lines) <= limit:
        return lines
    first = first if first is not None else limit // 2
    last = last if last is not None else limit - first
    return lines[:first] + [f"… {len(lines) - first - last} middle lines elided …"] + lines[-last:]

def split5_metrics(outdir, deaths, slot):
    copied_script = Path(os.environ.get("TMPROOT", "")) / f"slot_{slot}" / "agent" / "scripts" / "dump-split5-metrics.js"
    root_script = Path(os.environ.get("ROOT", "")) / "agent" / "scripts" / "dump-split5-metrics.js"
    script = copied_script if copied_script.is_file() else root_script
    node = os.environ.get("NODE_BIN") or "node"
    if not script.is_file():
        return [f"split5 metrics unavailable: missing {script}"]
    try:
        cp = subprocess.run(
            [node, str(script), str(outdir), str(deaths or 0)],
            text=True,
            capture_output=True,
            timeout=30,
            check=False,
        )
        lines = cp.stdout.splitlines()
        if cp.returncode != 0:
            detail = (cp.stderr or "").strip().splitlines()
            suffix = f": {clip(detail[-1], 120)}" if detail else ""
            lines.append(f"split5 metrics rc={cp.returncode}{suffix}")
        return lines or ["split5 metrics produced no output"]
    except Exception as exc:
        return [f"split5 metrics unavailable: {type(exc).__name__}: {clip(exc, 120)}"]

step_re = re.compile(r"^\[(.*?)\] step=(\d+) phase=(\S+) ok=(\S+) msg=(.*?) hp=(\S+) food=(\S+) @([^ ]+) stuck=(\d+) deaths=(\d+)")
harness_stop_re = re.compile(r"\[harness\] STOP")
clear_json_stop_re = re.compile(r"^=== CLEAR_RUN_JSON ===")
opus_key_re = re.compile(r"advancement|warn|death|died|killed|slain|fell|burn|shot|joined|left|lost connection|logged in", re.I)

def parse_ts(s):
    try:
        return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None

def mc_log_seconds(line):
    m = re.match(r"^\[(\d{2}):(\d{2}):(\d{2})\]", line)
    if not m:
        return None
    h, minute, sec = (int(x) for x in m.groups())
    return h * 3600 + minute * 60 + sec

def top_statuses(lines, limit=10):
    entries = dedup(lines)
    steps = []
    for line in entries:
        m = step_re.match(line)
        if not m:
            continue
        steps.append({"ts": parse_ts(m.group(1)), "msg": m.group(5), "line": line})
    for cur, nxt in zip(steps, steps[1:]):
        cur["sec"] = max(0.0, nxt["ts"] - cur["ts"]) if cur["ts"] is not None and nxt["ts"] is not None else 0.0
    if steps:
        steps[-1]["sec"] = 0.0
    agg = {}
    for s in steps:
        a = agg.setdefault(s["msg"], [0, 0.0])
        a[0] += 1
        a[1] += s.get("sec", 0.0)
    rows = sorted(agg.items(), key=lambda kv: (-kv[1][1], -kv[1][0], kv[0]))[:limit]
    return [f"{a[0]:5d} {a[1]:9.1f}s  {clip(msg)}" for msg, a in rows]

def split5_passed(report):
    for line in report.splitlines():
        if not line.startswith("| SPLIT_5"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if cells and cells[-1] == "PASS":
            return True
    return False

def fmt_num(v, suffix=""):
    if v is None:
        return "—"
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return f"{v}{suffix}"

slots = []
for i in range(1, n + 1):
    outdir = batch / f"slot_{i}"
    report = read_text(outdir / "LATEST_RUN.md")
    clear = read_text(outdir / "clear-run.log")
    latest = read_text(outdir / "latest.log")
    botmeta = read_meta(outdir / "bot.meta")
    servermeta = read_meta(outdir / "server.meta")
    slotmeta = read_meta(outdir / "slot.meta")
    props = read_text(outdir / "server.properties")
    port = servermeta.get("port") or slotmeta.get("port")
    if not port:
        m = re.search(r"^server-port=(\d+)$", props, re.M)
        port = m.group(1) if m else str(base_port + i - 1)

    duration = first_int(table_value(report, "duration"))
    stop_reason = table_value(report, "stop_reason") or botmeta.get("skip_reason") or "NO_REPORT"
    stop_reason = stop_reason.replace("*", "") or "NO_REPORT"
    deaths = first_int(table_value(report, "deaths"))
    lag_spikes = first_int(table_value(report, "server_lag_spikes"))

    clear_lines = clear.splitlines()
    clear_dedup = dedup(clear_lines)
    clear_json = final_clear_json(clear)
    combat = clear_json.get("combat") if isinstance(clear_json.get("combat"), dict) else {}
    if not combat:
        combat = extract_named_json(clear, "combat")
    if stop_reason in ("", "NO_REPORT") and clear_json.get("stopReason"):
        stop_reason = str(clear_json["stopReason"])
    if deaths is None:
        deaths = first_int(clear_json.get("deaths"))
    if deaths is None:
        deaths = 0

    rods_vals = [int(x) for line in clear_dedup for x in re.findall(r"rods=(\d+)", line)]
    rods_vals += [int(x) for line in clear_dedup for x in re.findall(r'"blaze_rod"\s*:\s*(\d+)', line)]
    rods_vals += [int(x) for x in re.findall(r"^-\s+blaze_rod\s+x(\d+)\s*$", report, re.M)]
    inv = clear_json.get("inventory") if isinstance(clear_json.get("inventory"), dict) else {}
    if isinstance(inv.get("blaze_rod"), int):
        rods_vals.append(inv["blaze_rod"])
    max_rods = max(rods_vals) if rods_vals else 0

    kills = first_int(combat.get("kills")) or 0
    blocks = first_int(combat.get("blocks")) or 0
    demote_lines = [line for line in clear_dedup if "[spawner-demote]" in line]

    latest_lines = latest.splitlines()
    joined_s = None
    for line in latest_lines:
        if "joined the game" in line:
            joined_s = mc_log_seconds(line)
            break

    cant_lines = [line for line in latest_lines if "Can't keep up!" in line]
    behind_vals = []
    boot_cant_lines = []
    steady_cant_lines = []
    boot_behind_vals = []
    steady_behind_vals = []
    for line in cant_lines:
        vals = [int(x) for x in re.findall(r"running\s+(\d+)ms", line, re.I)]
        behind_vals += vals
        line_s = mc_log_seconds(line)
        if joined_s is not None and line_s is not None:
            if line_s < joined_s - 43200:
                line_s += 86400
            elif line_s > joined_s + 43200:
                line_s -= 86400
        is_steady = joined_s is not None and line_s is not None and line_s > joined_s + 10
        if is_steady:
            steady_cant_lines.append(line)
            steady_behind_vals += vals
        else:
            boot_cant_lines.append(line)
            boot_behind_vals += vals
    cant = len(cant_lines)
    max_behind = max(behind_vals) if behind_vals else 0
    boot_cant = len(boot_cant_lines)
    steady_cant = len(steady_cant_lines)
    boot_max_behind = max(boot_behind_vals) if boot_behind_vals else 0
    steady_max_behind = max(steady_behind_vals) if steady_behind_vals else 0

    tps_reasons = []
    if lag_spikes is None:
        tps_reasons.append("lag?")
    elif lag_spikes != 0:
        tps_reasons.append(f"spikes={lag_spikes}")
    steady_noisy = steady_cant >= 5 or steady_max_behind >= 5000
    if not latest.strip():
        tps_reasons.append("no-latest")
    tps_status = "NOISY_TPS" if steady_noisy or tps_reasons else "VALID"
    tps_details = []
    if boot_cant:
        tps_details.append(f"boot_cantu={boot_cant}/boot_max_ms={boot_max_behind}ms")
    if steady_cant:
        tps_details.append(f"steady_cantu={steady_cant}/steady_max_ms={steady_max_behind}ms")
    tps_details = tps_reasons + tps_details
    if tps_details:
        tps_status += ":" + ",".join(tps_details)

    done_matches = re.findall(r"Done \((\d+(?:\.\d+)?)s\)!", latest)
    done_s = done_matches[-1] if done_matches else None
    bot_rc = botmeta.get("bot_rc") or "unknown"

    opus_all = [line for line in latest_lines if "OpusBot" in line]
    opus_key = [line for line in opus_all if opus_key_re.search(line)]
    opus = compact_middle([clip(x) for x in (opus_key or opus_all)], 12, 5, 5)

    stop_i = -1
    for idx in range(len(clear_dedup) - 1, -1, -1):
        if harness_stop_re.search(clear_dedup[idx]):
            stop_i = idx
            break
    if stop_i < 0:
        for idx in range(len(clear_dedup) - 1, -1, -1):
            if clear_json_stop_re.search(clear_dedup[idx]):
                stop_i = idx
                break
    tail_count = 40 if int(deaths or 0) > 0 else 25
    if stop_i >= 0:
        last_tail_raw = clear_dedup[max(0, stop_i - tail_count): stop_i]
    else:
        last_tail_raw = clear_dedup[-tail_count:]
    last_tail = [clip(x) for x in last_tail_raw] if clear_dedup else []

    slots.append({
        "slot": i,
        "port": port,
        "done_s": done_s,
        "stop_reason": stop_reason,
        "duration": duration,
        "deaths": deaths,
        "kills": kills,
        "max_rods": max_rods,
        "blocks": blocks,
        "demotes": len(demote_lines),
        "demote_lines": demote_lines,
        "lag_spikes": lag_spikes,
        "cant": cant,
        "max_behind": max_behind,
        "tps_status": tps_status,
        "pass5": split5_passed(report),
        "bot_rc": bot_rc,
        "top": top_statuses(clear_lines, 10),
        "combat": combat,
        "opus": opus,
        "last_tail": last_tail,
        "tail_count": tail_count,
        "outdir": outdir,
    })

valid_slots = sum(1 for s in slots if s["tps_status"].startswith("VALID"))
pass5 = sum(1 for s in slots if s["pass5"])
deaths_total = sum(int(s["deaths"] or 0) for s in slots)
total_kills = sum(int(s["kills"] or 0) for s in slots)
max_rods_best = max([int(s["max_rods"] or 0) for s in slots] or [0])
durations = [s["duration"] for s in slots if s["duration"] is not None]
median_duration = statistics.median(durations) if durations else None

out = []
add = out.append
add("BATCH_DUMP.TXT — parallel split5 batch summary")
add(f"generated_utc: {dt.datetime.utcnow().replace(microsecond=0).isoformat()}Z")
add("")
add("## integrity header")
add(f"git log -1: {os.environ.get('GIT_HEAD', '')}")
git_status = os.environ.get("GIT_STATUS_AGENT", "").strip()
if git_status:
    add("git status -s agent/:")
    for line in git_status.splitlines():
        add(f"  {line}")
else:
    add("git status -s agent/: (clean)")
add(f"batch_script_sha256: {os.environ.get('SCRIPT_SHA256', 'unknown')}")
add(f"N: {n}")
add(f"SERIAL_BOOT: {os.environ.get('SERIAL_BOOT', '')}")
add(f"POST_BOOT_SLEEP: {os.environ.get('POST_BOOT_SLEEP', '')}")
add(f"STAGGER_SEC: {os.environ.get('STAGGER_SEC', '')}")
add(f"BASE_PORT: {base_port}")
add(f"RUN_SPLIT5_MS: {os.environ.get('RUN_SPLIT5_MS', '')}")
add(f"RUN_MAX_DEATHS: {os.environ.get('RUN_MAX_DEATHS', '')}")
add(f"PAPER_XMS: {os.environ.get('PAPER_XMS', '')}")
add(f"PAPER_XMX: {os.environ.get('PAPER_XMX', '')}")
add(f"SEED_BOT_STATE: {os.environ.get('SEED_BOT_STATE', '')}")
add(f"READY_TIMEOUT_SEC: {os.environ.get('READY_TIMEOUT_SEC', '')}")
add(f"nproc: {os.environ.get('NPROC_COUNT', 'unknown')}")
add(f"uptime_before: {os.environ.get('UPTIME_BEFORE', 'unknown')}")
add(f"uptime_after: {os.environ.get('UPTIME_AFTER', 'unknown')}")
add(f"loadavg_before: {os.environ.get('LOADAVG_BEFORE', 'unknown')}")
add(f"loadavg_after: {os.environ.get('LOADAVG_AFTER', 'unknown')}")
add(f"checkpoint: {os.environ.get('CHECKPOINT', '')}")
add(f"checkpoint_start: @{os.environ.get('CHECKPOINT_POS', '')} in {os.environ.get('EXPECTED_CHECKPOINT_WORLD', '')} expected=@{os.environ.get('EXPECTED_CHECKPOINT_POS', '')}")
add(f"MD5-CLEAN: {os.environ.get('MD5_CLEAN', '')} expected=ok:{os.environ.get('EXPECTED_MD5', '')} match={str(os.environ.get('MD5_CLEAN', '') == 'ok:' + os.environ.get('EXPECTED_MD5', '')).lower()}")
add(f"checkpoint_playerdata_md5: {os.environ.get('CHECKPOINT_PLAYER_MD5', '')} expected={os.environ.get('EXPECTED_MD5', '')}")
add(f"checkpoint_tree_md5: {os.environ.get('CHECKPOINT_TREE_MD5', '')}")
add(f"dry_run: {str(dry).lower()}")
add(f"interrupted: {os.environ.get('BATCH_INTERRUPTED') or 'no'}")
add(f"java: {os.environ.get('JAVA_BIN', '')}")
add(f"node: {os.environ.get('NODE_BIN', '')}")
add(f"batch_tmp: {os.environ.get('TMPROOT', '')}")
add("")
add("## summary table")
add("slot | port | done_s | stop_reason | duration | deaths | kills | max_rods | blocks | demotes | lag_spikes | cant_keep_up | tps_status")
add("--- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---")
for s in slots:
    cant_field = f"{s['cant']}/max{s['max_behind']}ms"
    add(
        f"{s['slot']} | {s['port']} | {fmt_num(s['done_s'])} | {clip(s['stop_reason'], 32)} | "
        f"{fmt_num(s['duration'], 's')} | {s['deaths']} | {s['kills']} | {s['max_rods']} | {s['blocks']} | "
        f"{s['demotes']} | {fmt_num(s['lag_spikes'])} | {cant_field} | {s['tps_status']}"
    )
add("")
add("## aggregate")
add(f"valid_slots: {valid_slots}/{n}")
add(f"pass_split5: {pass5}/{n}")
add(f"deaths_total: {deaths_total}")
add(f"median_duration: {fmt_num(median_duration, 's')}")
add(f"total_kills: {total_kills}")
add(f"max_rods_best: {max_rods_best}")
add("")

for s in slots:
    add(f"## Slot {s['slot']} port={s['port']} stop={s['stop_reason']} tps={s['tps_status']}")
    add(f"bot_rc: {s['bot_rc']} done_s={fmt_num(s['done_s'])} artifacts={s['outdir']}")
    add("")
    add("### top-10 step statuses: count + summed seconds")
    out.extend(s["top"] or ["no step lines found"])
    add("")
    out.extend(split5_metrics(s["outdir"], s["deaths"], s["slot"]))
    add("")
    add("### Spawner demotes")
    demotes = [clip(x) for x in compact_middle(s["demote_lines"], 12, 6, 6)]
    out.extend(demotes or ["no [spawner-demote] lines found"])
    add("")
    add("### CombatReflex summary")
    if s["combat"]:
        keys = ["engages", "hits", "blocks", "kills", "eats", "flees", "kites", "lastTarget", "blocking", "lockedId"]
        add(" ".join(f"{k}={json.dumps(s['combat'].get(k), ensure_ascii=False)}" for k in keys))
    else:
        add("no final combat JSON block found")
    add("")
    add("### server latest.log OpusBot lines (advancements/warns/death)")
    out.extend(s["opus"] or ["no OpusBot lines found"])
    add("")
    add(f"### last {s['tail_count']} clear-run lines before stop")
    out.extend(s["last_tail"] or ["no clear-run.log lines"])
    add("")

dest = batch / "BATCH_DUMP.txt"
dest.write_text("\n".join(out) + "\n")
print(dest)
PY
}

finalize_batch() {
  [ "$FINALIZED" != 1 ] || return 0
  FINALIZED=1
  local slot
  for slot in $(seq 1 "$N"); do
    copy_slot_artifacts "$slot"
    generate_slot_dump "$slot"
  done
  if write_batch_dump; then
    if [ "$DRY_RUN" != 1 ] && [ -f "$BATCH_DIR/BATCH_DUMP.txt" ]; then
      cp -a "$BATCH_DIR/BATCH_DUMP.txt" "$ROOT/reports/BATCH_DUMP.txt" 2>/dev/null || true
    fi
    echo "BATCH_DUMP=$BATCH_DIR/BATCH_DUMP.txt"
    if [ "$DRY_RUN" != 1 ]; then
      echo "BATCH_DUMP_ROOT=$ROOT/reports/BATCH_DUMP.txt"
    fi
  else
    echo "BATCH_DUMP generation failed" >&2
  fi
}

trap on_exit EXIT
trap on_int INT
trap on_term TERM

write_process_templates

# Dry-run validates the complete isolated layout without opening the game port
# or starting either Paper or Node. It still exercises every copy/symlink and
# the same server.properties rewriting used by a real batch.
if [ "$DRY_RUN" = 1 ]; then
  for slot in $(seq 1 "$N"); do
    prepare_slot "$slot"
  done
  validate_dry_layout
  make_dry_placeholders
  finalize_batch
  echo "DRY_RUN_OK batch_dir=$BATCH_DIR"
  exit 0
fi

# Fail before touching the world copies if any requested game port is already
# occupied. The harness never kills foreign servers to make room for itself.
for slot in $(seq 1 "$N"); do
  port=$((BASE_PORT + slot - 1))
  if port_in_use "$port"; then
    echo "port $port is already in use; refusing batch" >&2
    exit 4
  fi
done

for slot in $(seq 1 "$N"); do
  prepare_slot "$slot"
done

if [ "$SERIAL_BOOT" = 1 ]; then
  launch_server 1
  for slot in $(seq 1 "$N"); do
    if wait_server_boot "$slot"; then
      launch_bot "$slot"
    fi
    if [ "$slot" -lt "$N" ]; then
      [ "$POST_BOOT_SLEEP" = "0" ] || sleep "$POST_BOOT_SLEEP"
      launch_server $((slot + 1))
    fi
  done
else
  for slot in $(seq 1 "$N"); do
    launch_server "$slot"
    if [ "$slot" -lt "$N" ] && [ "$STAGGER_SEC" != "0" ]; then
      sleep "$STAGGER_SEC"
    fi
  done
fi

# Poll each lane independently: as soon as its own Paper prints Done and opens
# its own port, start that lane's bot. A bad lane is marked failed without
# blocking the healthy lanes.
while :; do
  all_settled=1
  now=$(date +%s)
  for slot in $(seq 1 "$N"); do
    if [ -n "${BOT_STARTED[$slot]:-}" ] || [ -n "${SLOT_FAILED[$slot]:-}" ]; then
      continue
    fi
    if server_ready "$slot"; then
      launch_bot "$slot"
      continue
    fi
    if ! group_alive "${SERVER_PGIDS[$slot]:-}"; then
      mark_server_failed "$slot" "SERVER_EXITED_BEFORE_READY"
      continue
    fi
    if [ $((now - ${SERVER_LAUNCH_EPOCH[$slot]:-now})) -gt "$READY_TIMEOUT_SEC" ]; then
      mark_server_failed "$slot" "SERVER_READY_TIMEOUT"
      continue
    fi
    all_settled=0
  done
  [ "$all_settled" = 1 ] && break
  sleep 1
done

# Wait every bot wrapper. The wrapper writes bot.meta at the real instant the
# Node process exits, so slot durations do not depend on wait order here.
for slot in $(seq 1 "$N"); do
  pid=${BOT_PIDS[$slot]:-}
  [ -n "$pid" ] || continue
  if wait "$pid"; then
    rc=0
  else
    rc=$?
  fi
  BOT_RCS[$slot]=$rc
  if [ ! -s "$TMPROOT/slot_$slot/bot.meta" ]; then
    now=$(date +%s)
    {
      printf 'bot_rc=%s\n' "$rc"
      printf 'bot_started_epoch=%s\n' "$now"
      printf 'bot_finished_epoch=%s\n' "$now"
      printf 'done_s=0\n'
      printf 'skip_reason=BOT_META_MISSING\n'
    } > "$TMPROOT/slot_$slot/bot.meta"
  fi
  echo "slot $slot: bot exited rc=$rc"
done

# Bots are done. Stop only the process groups this batch created, then harvest
# the slot-local logs/reports into reports/batch_<ts>_<sha>/.
stop_all
finalize_batch
exit 0
