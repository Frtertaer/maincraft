// scripts/build-service.sh на копии манифестов с поддельными cargo, rustup и компиляторами: что собирается, как узнаётся
// свежий бинарник, чего не хватает для сборки. Настоящую сборку запускает CI (задание service).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const LINUX = { skip: process.platform !== "linux" && "только Linux" };
/** Версия rustc из rust/rust-toolchain.toml. */
const WANT = /channel = "(.*)"/.exec(readFileSync(join(ROOT, "rust/rust-toolchain.toml"), "utf8"))[1];
/** Поддельный cargo: пишет свои параметры в журнал и кладёт «бинарник» — сценарий, который печатает версию. */
const CARGO = `#!/usr/bin/env bash
echo "cargo -j$CARGO_BUILD_JOBS $*" >>"$CALLED"
[ -z "$FAIL" ] || exit 101
out="$CARGO_TARGET_DIR/release"
case "$*" in *--target*) out="$CARGO_TARGET_DIR/x86_64-unknown-linux-musl/release" ;; esac
mkdir -p "$out"
printf '#!/bin/sh\\necho "maincraft-show 1.2.3 (исходники %s)"\\n' "$MAINCRAFT_SHOW_SOURCES" >"$out/maincraft-show"
chmod +x "$out/maincraft-show"
`;

const TOOLS = {
  cargo: CARGO,
  rustup: '#!/bin/sh\necho "rustup $*" >>"$CALLED"\n',
  rustc: "#!/bin/sh\n",
  cc: "#!/bin/sh\n",
  "musl-gcc": "#!/bin/sh\n",
  nproc: '#!/bin/sh\necho "$CORES"\n',
  awk: '#!/bin/sh\necho "$FREE_MB"\n', // свободная память из /proc/meminfo
};

/** Копия скрипта и манифестов rust/ с одним файлом исходников в каждом крейте; в bin/ — поддельные TOOLS. */
function copyTree(t) {
  const root = mkdtempSync(join(tmpdir(), "build-service-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(ROOT, "scripts/build-service.sh"), join(root, "scripts/build-service.sh"));
  for (const f of ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml"]) cpSync(join(ROOT, "rust", f), join(root, "rust", f));
  const crates = readdirSync(join(ROOT, "rust/crates"));
  for (const c of crates) {
    cpSync(join(ROOT, "rust/crates", c, "Cargo.toml"), join(root, "rust/crates", c, "Cargo.toml"));
    mkdirSync(join(root, "rust/crates", c, "src"));
    writeFileSync(join(root, "rust/crates", c, "src/lib.rs"), `// ${c}\n`);
  }
  mkdirSync(join(root, "bin"));
  for (const [name, body] of Object.entries(TOOLS)) writeFileSync(join(root, "bin", name), body, { mode: 0o755 });
  const called = join(root, "called");
  writeFileSync(called, "");
  // своих cargo, cc и musl-gcc машины здесь быть не должно: из системы — только нужные скрипту программы
  mkdirSync(join(root, "sys"));
  for (const name of ["bash", "cat", "chmod", "cut", "dirname", "env", "find", "head", "mkdir", "sed", "sha256sum", "sort", "wc", "xargs"]) {
    symlinkSync(spawnSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim(), join(root, "sys", name));
  }
  const run = (args = [], env = {}) => {
    const r = spawnSync("/bin/bash", [join(root, "scripts/build-service.sh"), ...args], {
      encoding: "utf8",
      env: { PATH: `${join(root, "bin")}:${join(root, "sys")}`, HOME: join(root, "home"), CALLED: called, FAIL: "", CORES: "4", FREE_MB: "8000", ...env },
    });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim(), called: readFileSync(called, "utf8") };
  };
  return { root, crates, run, touch: (crate) => appendFileSync(join(root, "rust/crates", crate, "src/lib.rs"), "// ещё\n") };
}

test("сборка: путь и SHA-256; --check узнаёт свежий бинарник и отличает его от собранного из других исходников", LINUX, (t) => {
  const { root, run, touch } = copyTree(t);
  let r = run(["--check"]);
  assert.equal(r.code, 1);
  assert.equal(r.out, "сервис на Rust не собран: нет rust/target/release/maincraft-show");

  r = run();
  assert.equal(r.code, 0, r.err);
  assert.equal(r.called, `rustup run ${WANT} rustc --version\ncargo -j4 build --release --locked -p maincraft-show\n`);
  const bin = join(root, "rust/target/release/maincraft-show");
  assert.match(r.out, new RegExp(`^бинарник: ${bin} \\(\\d+ байт\\)$`, "m"));
  assert.match(r.out, /^SHA-256: {2}[0-9a-f]{64}$/m);

  assert.deepEqual([run(["--check"]).code, run(["--check"]).out], [0, bin]);
  touch("warden"); // тактика Вардена в сервис не входит
  assert.equal(run(["--check"]).code, 0);
  touch("bridge");
  r = run(["--check"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /собран не из этих исходников \(maincraft-show 1\.2\.3 \(исходники [0-9a-f]{16}\)\)/);
});

test("хеш исходников — все крейты, от которых зависит сервис, и только они; манифесты и версия rustc", LINUX, (t) => {
  const { root, crates, run, touch } = copyTree(t);
  let before = run(["--sources"]).out;
  assert.match(before, /^[0-9a-f]{16}$/);
  const inside = [];
  for (const crate of crates) {
    touch(crate);
    const now = run(["--sources"]).out;
    if (now !== before) inside.push(crate);
    before = now;
  }
  assert.deepEqual(inside.sort(), ["bridge", "core", "donations", "moderation", "show"]);
  for (const f of ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml"]) {
    appendFileSync(join(root, "rust", f), "\n");
    const now = run(["--sources"]).out;
    assert.notEqual(now, before, f);
    before = now;
  }
});

test("--static: цель musl, свой каталог; без musl-gcc — причина", LINUX, (t) => {
  const { root, run } = copyTree(t);
  const r = run(["--static"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.called, `rustup run ${WANT} rustc --version\nrustup target add x86_64-unknown-linux-musl\ncargo -j4 build --release --locked --target x86_64-unknown-linux-musl -p maincraft-show\n`);
  assert.equal(run(["--static", "--check"]).out, join(root, "rust/target/x86_64-unknown-linux-musl/release/maincraft-show"));
  assert.equal(run(["--check"]).code, 1, "сборка для этой машины — отдельный файл");
  rmSync(join(root, "bin/musl-gcc"));
  const no = run(["--static"]);
  assert.equal(no.code, 1);
  assert.equal(no.err, "build-service: нет musl-gcc: apt install musl-tools");
});

test("заданий cargo: по ядрам, но не больше четырёх; памяти мало — одно; своё число важнее", LINUX, (t) => {
  const { run } = copyTree(t);
  const jobs = (env) => /cargo -j(\d+)[^\n]*\n$/.exec(run([], env).called)[1];
  assert.equal(jobs({ CORES: "2" }), "2");
  assert.equal(jobs({ CORES: "32" }), "4");
  assert.equal(jobs({ CORES: "32", FREE_MB: "1400" }), "1");
  assert.equal(jobs({ CORES: "32", FREE_MB: "1400", CARGO_BUILD_JOBS: "7" }), "7");
});

test("--toolchain: чем собирать или чего не хватает; ошибка сборки — код 1, неизвестный параметр — код 2", LINUX, (t) => {
  const { root, run } = copyTree(t);
  assert.deepEqual([run(["--toolchain"]).code, run(["--toolchain"]).out], [0, `rustc ${WANT} (rustup)`]);

  // нужной версии у rustup ещё нет — ставит её
  writeFileSync(join(root, "bin/rustup"), '#!/bin/sh\necho "rustup $*" >>"$CALLED"\n[ "$1" != run ]\n', { mode: 0o755 });
  const fresh = run();
  assert.equal(fresh.code, 0, fresh.err);
  assert.match(fresh.called, new RegExp(`^rustup toolchain install ${WANT} --profile minimal --no-self-update\ncargo -j4 build`, "m"));
  rmSync(join(root, "rust/target"), { recursive: true });

  // без rustup — свой rustc не старше нужного
  rmSync(join(root, "bin/rustup"));
  const rustc = (v) => writeFileSync(join(root, "bin/rustc"), `#!/bin/sh\necho "rustc ${v} (abc 2026-01-01)"\n`, { mode: 0o755 });
  rustc("1.200.1");
  assert.deepEqual([run(["--toolchain"]).code, run(["--toolchain"]).out], [0, "rustc 1.200.1"]);
  rustc("1.75.0");
  assert.equal(run(["--toolchain"]).code, 1);
  assert.match(run(["--toolchain"]).out, /^rustc 1\.75\.0 старый, нужен /);
  assert.match(run().err, /^build-service: rustc 1\.75\.0 старый/);

  rustc("1.200.1");
  const failed = run([], { FAIL: "1" });
  assert.equal(failed.code, 1);
  assert.match(failed.err, /build-service: сборка не удалась/);

  rmSync(join(root, "bin/cc"));
  assert.equal(run(["--toolchain"]).out, "нет компилятора C: apt install gcc");
  rmSync(join(root, "bin/cargo"));
  assert.equal(run(["--toolchain"]).out, "нет Rust: поставить rustup (https://rustup.rs)");
  assert.equal(run(["--release"]).code, 2);
  assert.ok(!existsSync(join(root, "rust/target/release/maincraft-show")));
});
