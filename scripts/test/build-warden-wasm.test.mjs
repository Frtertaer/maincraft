// scripts/build-warden-wasm.sh на копии дерева с поддельными cargo и rustc: что сверяется, что пишется, когда отказ.
// Настоящую сборку запускает CI (задание rust).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../build-warden-wasm.sh");
const CARGO = `#!/usr/bin/env bash
echo "RUSTFLAGS=\${RUSTFLAGS-нет} $*" >"$CALLED"
[ -n "$BUILT" ] || exit 101
mkdir -p "$CARGO_TARGET_DIR/wasm32-unknown-unknown/wasm"
printf %s "$BUILT" >"$CARGO_TARGET_DIR/wasm32-unknown-unknown/wasm/maincraft_warden_wasm.wasm"
`;

/** Запуск скрипта: ready — файл в репозитории, built — что соберёт cargo ("" — ошибка сборки), rustc — его версия. */
function run({ args = [], ready = "старый", built = "новый", rustc = "1.97.0" }) {
  const root = mkdtempSync(join(tmpdir(), "warden-wasm-"));
  const put = (path, text, mode) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text, { mode });
  };
  try {
    put("rust/rust-toolchain.toml", '[toolchain]\nchannel = "1.97.0"\n');
    put("modules/warden-killer/wasm/tactic.wasm", ready);
    put("bin/cargo", CARGO, 0o755);
    put("bin/rustc", `#!/usr/bin/env bash\necho "rustc ${rustc} (2d8144b78 2026-07-07)"\n`, 0o755);
    put("called", "");
    mkdirSync(join(root, "scripts"));
    copyFileSync(SCRIPT, join(root, "scripts/build-warden-wasm.sh"));
    const { CARGO_TARGET_DIR: _, ...env } = process.env;
    const r = spawnSync("bash", [join(root, "scripts/build-warden-wasm.sh"), ...args], {
      encoding: "utf8",
      env: { ...env, PATH: `${join(root, "bin")}:${process.env.PATH}`, RUSTFLAGS: "-C opt-level=0", CALLED: join(root, "called"), BUILT: built },
    });
    return { code: r.status, out: r.stdout, err: r.stderr, called: readFileSync(join(root, "called"), "utf8"), file: readFileSync(join(root, "modules/warden-killer/wasm/tactic.wasm"), "utf8") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("--check: те же байты — код 0, другие — код 1 и что делать; файл не меняется", () => {
  const same = run({ args: ["--check"], ready: "новый" });
  assert.equal(same.code, 0, same.err);
  assert.match(same.out, /собран из этих исходников/);
  const stale = run({ args: ["--check"] });
  assert.equal(stale.code, 1);
  assert.match(stale.err, /собран не из этих исходников.*запустить scripts\/build-warden-wasm\.sh/);
  assert.equal(stale.file, "старый");
});

test("без параметров — собрать и положить на место; чужие RUSTFLAGS на сборку не влияют", () => {
  const r = run({});
  assert.equal(r.code, 0, r.err);
  assert.equal(r.file, "новый");
  assert.match(r.called, /^RUSTFLAGS=нет build --locked --profile wasm /);
});

test("сборка упала, rustc не той версии, незнакомый параметр — отказ, файл цел", () => {
  const broken = run({ built: "" });
  assert.deepEqual([broken.code, broken.file], [1, "старый"]);
  assert.match(broken.err, /сборка не удалась/);
  const other = run({ rustc: "1.98.0" });
  assert.deepEqual([other.code, other.file, other.called], [1, "старый", ""]);
  assert.match(other.err, /нужен rustc 1\.97\.0, а здесь 1\.98\.0/);
  assert.equal(run({ args: ["--bogus"] }).code, 2);
  assert.match(run({ args: ["--help"] }).out, /build-warden-wasm\.sh --check/);
});
