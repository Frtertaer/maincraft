#!/usr/bin/env bash
# Тактика Вардена на Rust (rust/crates/warden-wasm) → modules/warden-killer/wasm/tactic.wasm.
#
# Готовый файл лежит в репозитории: боту на Node не нужны ни Rust, ни сборка. Те же исходники и тот же rustc дают те же
# байты в любом каталоге, поэтому CI сверяет файл с исходниками (--check).
#
#   scripts/build-warden-wasm.sh           # собрать и положить на место
#   scripts/build-warden-wasm.sh --check   # файл на месте собран из этих исходников? да — код 0, нет — код 1
#
# Нужен Rust той версии, что в rust/rust-toolchain.toml. rustup (https://rustup.rs) ставит её сам, вместе с целью
# wasm32-unknown-unknown, с static.rust-lang.org.
#
# Код выхода: 0 — готово; 1 — сборка не удалась либо (--check) файл собран не из этих исходников; 2 — неверные параметры.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
READY="$ROOT/modules/warden-killer/wasm/tactic.wasm"
CHECK=0

usage() { sed -n '2,/^set -euo pipefail/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() {
  printf 'build-warden-wasm: %s\n' "$*" >&2
  exit 1
}
describe() { printf '%s байт, sha256 %s' "$(wc -c <"$1")" "$(sha256sum "$1" | cut -d' ' -f1)"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --check) CHECK=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) printf 'build-warden-wasm: неизвестный параметр: %s (--help — список)\n' "$1" >&2; exit 2 ;;
  esac
done

cd "$ROOT/rust"
command -v cargo >/dev/null || die "нет cargo: поставить rustup (https://rustup.rs)"
WANT=$(sed -n 's/^channel = "\(.*\)"$/\1/p' rust-toolchain.toml)
HAVE=$(rustc --version | cut -d' ' -f2)
[ "$HAVE" = "$WANT" ] || die "нужен rustc $WANT, а здесь $HAVE — он соберёт другие байты; с rustup (https://rustup.rs) нужный ставится сам"

unset RUSTFLAGS CARGO_ENCODED_RUSTFLAGS # чужие флаги — тоже другие байты
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/rust/target}"
cargo build --locked --profile wasm --target wasm32-unknown-unknown -p maincraft-warden-wasm || die "сборка не удалась"
BUILT="$CARGO_TARGET_DIR/wasm32-unknown-unknown/wasm/maincraft_warden_wasm.wasm"

if [ "$CHECK" = 1 ]; then
  cmp -s "$BUILT" "$READY" || die "tactic.wasm собран не из этих исходников ($(describe "$READY"); из них выходит $(describe "$BUILT")) — запустить scripts/build-warden-wasm.sh и закоммитить файл"
  echo "tactic.wasm собран из этих исходников: $(describe "$READY")"
else
  cp "$BUILT" "$READY"
  echo "$READY: $(describe "$READY")"
fi
