#!/usr/bin/env bash
# Show-сервис на Rust (rust/crates/show) одной командой → rust/target/release/maincraft-show.
#
# В бинарник вшит хеш исходников, из которых он собран (maincraft-show --version): по нему --check отличает свежий
# бинарник от оставшегося от прошлой сборки, а установка — собранный из этой рабочей копии от чужого. Скрипты
# установки (deploy-show-linux.sh, deploy-staging-linux.sh) зовут сборку сами, если бинарника нет или он устарел.
#
#   scripts/build-service.sh               # собрать для этой машины, напечатать путь и SHA-256
#   scripts/build-service.sh --static      # собрать для любого Linux x86-64: внешние библиотеки не нужны (musl)
#   scripts/build-service.sh --check       # бинарник собран из текущих исходников? да — путь и код 0, нет — причина, код 1
#   scripts/build-service.sh --toolchain   # чем пойдёт сборка: код 0; чего не хватает — код 1
#   scripts/build-service.sh --sources     # хеш текущих исходников
#
# --static складывается с --check и --toolchain; такой бинарник — rust/target/x86_64-unknown-linux-musl/release/.
#
# Нужны rustup (https://rustup.rs) — rustc версии из rust/rust-toolchain.toml он ставит сам — или свой rustc не старше
# этой версии, и компилятор C (apt install gcc): на C и ассемблере написана криптография TLS. Для --static — musl-gcc
# (apt install musl-tools). Сеть нужна один раз: static.rust-lang.org, index.crates.io, static.crates.io. Сборка с нуля —
# 1–3 минуты; заданий cargo столько, сколько помещается в свободную память, задать своё число — CARGO_BUILD_JOBS.
#
# Код выхода: 0 — готово; 1 — сборка не удалась, (--check) бинарника нет либо он не из текущих исходников,
# (--toolchain) собирать нечем; 2 — неверные параметры.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MUSL=x86_64-unknown-linux-musl
ACTION=build
STATIC=0

usage() { sed -n '2,/^set -euo pipefail/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() {
  printf 'build-service: %s\n' "$*" >&2
  exit 1
}
while [ $# -gt 0 ]; do
  case "$1" in
    --static) STATIC=1; shift ;;
    --check | --toolchain | --sources) ACTION=${1#--}; shift ;;
    -h | --help) usage; exit 0 ;;
    *) printf 'build-service: неизвестный параметр: %s (--help — список)\n' "$1" >&2; exit 2 ;;
  esac
done

cd "$ROOT/rust"
# под sudo и в службах ~/.cargo/bin в PATH обычно нет
PATH="$PATH:${CARGO_HOME:-${HOME:-/root}/.cargo}/bin"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/rust/target}"
OUT="$CARGO_TARGET_DIR/release"
if [ "$STATIC" = 1 ]; then OUT="$CARGO_TARGET_DIR/$MUSL/release"; fi
BIN="$OUT/maincraft-show"
WANT=$(sed -n 's/^channel = "\(.*\)"$/\1/p' rust-toolchain.toml)

# крейты сервиса: crates/show и всё, от чего он зависит внутри rust/ (path = "../…")
crates() {
  local queue=(show) seen=" " c
  while [ "${#queue[@]}" -gt 0 ]; do
    c=${queue[0]}
    queue=("${queue[@]:1}")
    case "$seen" in *" $c "*) continue ;; esac
    seen="$seen$c "
    printf 'crates/%s\n' "$c"
    mapfile -t -O "${#queue[@]}" queue < <(sed -n 's|.*path = "\.\./\([^"]*\)".*|\1|p' "crates/$c/Cargo.toml")
  done
}
# хеш исходников: имена и содержимое файлов крейтов сервиса, общих манифестов и версии компилятора
sources_sha() {
  {
    crates | xargs -d '\n' -I{} find {} -type f
    printf '%s\n' Cargo.toml Cargo.lock rust-toolchain.toml
  } | LC_ALL=C sort | xargs -d '\n' sha256sum | sha256sum | cut -c1-16
}

# бинарник собран из текущих исходников: путь — stdout, код 0; иначе причина — stdout, код 1
check_bin() {
  local version
  if [ ! -f "$BIN" ]; then
    echo "сервис на Rust не собран: нет ${BIN#"$ROOT/"}"
    return 1
  fi
  if ! version=$("$BIN" --version 2> /dev/null); then
    echo "${BIN#"$ROOT/"} не запускается на этой машине"
    return 1
  fi
  case "$version" in
    *"(исходники $(sources_sha))") echo "$BIN" ;;
    *)
      echo "${BIN#"$ROOT/"} собран не из этих исходников ($version)"
      return 1
      ;;
  esac
}

# чем собирать: описание — stdout, код 0; чего не хватает — stdout, код 1
toolchain() {
  local rustc have
  if command -v rustup > /dev/null; then
    rustc="rustc $WANT (rustup)"
  elif ! command -v cargo > /dev/null || ! command -v rustc > /dev/null; then
    echo "нет Rust: поставить rustup (https://rustup.rs)"
    return 1
  else
    have=$(rustc --version | cut -d' ' -f2)
    if [ "$(printf '%s\n%s\n' "$WANT" "$have" | sort -V | head -n 1)" != "$WANT" ]; then
      echo "rustc $have старый, нужен $WANT: поставить rustup (https://rustup.rs)"
      return 1
    fi
    rustc="rustc $have"
  fi
  if ! command -v cc > /dev/null; then
    echo "нет компилятора C: apt install gcc"
    return 1
  fi
  if [ "$STATIC" = 1 ] && ! command -v musl-gcc > /dev/null; then
    echo "нет musl-gcc: apt install musl-tools"
    return 1
  fi
  echo "$rustc"
}

case "$ACTION" in
  sources) sources_sha; exit 0 ;;
  check) if check_bin; then exit 0; else exit 1; fi ;;
  toolchain) if toolchain; then exit 0; else exit 1; fi ;;
esac

TOOL=$(toolchain) || die "$TOOL"
TARGET=()
if [ "$STATIC" = 1 ]; then TARGET=(--target "$MUSL"); fi
echo "== show-сервис на Rust: $TOOL${TARGET[*]:+, $MUSL}"
if command -v rustup > /dev/null; then
  # не всякий rustup доставляет нужную версию сам; стоит — сеть не нужна
  rustup run "$WANT" rustc --version > /dev/null 2>&1 || rustup toolchain install "$WANT" --profile minimal --no-self-update || die "rustc $WANT не поставился"
  if [ "$STATIC" = 1 ]; then rustup target add "$MUSL"; fi
fi
if [ -z "${CARGO_BUILD_JOBS:-}" ]; then
  # Пик памяти — 560 МБ одним заданием, 800 двумя, 850 четырьмя; больше четырёх сборке почти не помогает. Свободного
  # немного — одно: рядом может работать сервер
  CARGO_BUILD_JOBS=$(nproc)
  if [ "$CARGO_BUILD_JOBS" -gt 4 ]; then CARGO_BUILD_JOBS=4; fi
  if [ "$(awk '/^MemAvailable:/ {print int($2 / 1024)}' /proc/meminfo)" -lt 1500 ]; then CARGO_BUILD_JOBS=1; fi
  export CARGO_BUILD_JOBS
fi
MAINCRAFT_SHOW_SOURCES=$(sources_sha)
export MAINCRAFT_SHOW_SOURCES
cargo build --release --locked "${TARGET[@]}" -p maincraft-show || die "сборка не удалась"
READY=$(check_bin) || die "после сборки: $READY"
echo "бинарник: $READY ($(wc -c < "$READY") байт)"
echo "SHA-256:  $(sha256sum "$READY" | cut -d' ' -f1)"
