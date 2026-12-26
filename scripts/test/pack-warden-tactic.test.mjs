import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pack, packClosure, PACKAGE_NAME } from "../pack-warden-tactic.mjs";
import { runAdapterEpisode } from "../../modules/warden-killer/tactic/testing.js";
import { loadWeights } from "../../modules/warden-killer/tactic/index.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const CHECK = `
import { WardenTactic, loadWeights, TACTIC_VERSION } from "${PACKAGE_NAME}";
import { SimBot } from "${PACKAGE_NAME}/testing";
const fights = {};
for (const engine of ["js", "wasm"]) {
  const bot = new SimBot({ seed: "val1" });
  const tactic = new WardenTactic(bot, { engine });
  const { kind } = await tactic.prepare();
  const fight = tactic.engage();
  while (await bot.tick());
  const r = await fight;
  fights[engine] = { prep: kind, outcome: r.outcome, ticks: r.ticks, arrows: r.used.arrow ?? 0, errors: r.adapter.errors };
}
let repoRead = "allowed";
try {
  (await import("node:fs")).readFileSync(${JSON.stringify(join(ROOT, "package.json"))});
} catch (e) {
  repoRead = e.code;
}
console.log(JSON.stringify({ version: TACTIC_VERSION, params: loadWeights().params, fights, repoRead }));
`;

test("копия тактики: самодостаточна — бой вне репозитория при запрете читать что-либо, кроме копии", async () => {
  const dir = mkdtempSync(join(tmpdir(), "warden-tactic-"));
  try {
    const r = await pack(dir);
    const { files, assets, builtins } = packClosure();
    assert.equal(r.files, files.length + assets.length);
    assert.deepEqual(assets, ["warden-killer/wasm/tactic.wasm", "warden-killer/weights/warden-tactics.json"]);
    assert.ok(builtins.every((b) => b.startsWith("node:")));
    assert.ok(files.includes("core/src/rng.js") && files.includes("warden-killer/src/warmup.js") && files.includes("warden-killer/adapter/simbot.js"));
    assert.ok(!files.some((f) => /learn\.js|evalpool|evalworker/.test(f)), "обучение не входит");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.name, PACKAGE_NAME);
    assert.equal(pkg.type, "module");
    assert.equal(pkg.dependencies, undefined, "без зависимостей npm");
    assert.deepEqual(Object.keys(pkg.exports), [".", "./testing", "./weights.json"]);
    const man = JSON.parse(readFileSync(join(dir, "MANIFEST.json"), "utf8"));
    assert.equal(man.files.length, r.files);
    for (const f of man.files) assert.equal(createHash("sha256").update(readFileSync(join(dir, f.path))).digest("hex"), f.sha256, f.path);
    assert.ok(existsSync(join(dir, "README.md")));

    writeFileSync(join(dir, "check.mjs"), CHECK);
    const out = execFileSync(process.execPath, ["--permission", `--allow-fs-read=${join(dir, "*")}`, "check.mjs"], { cwd: dir, encoding: "utf8", timeout: 120000 });
    const got = JSON.parse(out.trim().split("\n").at(-1));
    const ref = await runAdapterEpisode({ seed: "val1", params: loadWeights().params });
    assert.equal(got.repoRead, "ERR_ACCESS_DENIED", "процесс копии не может читать репозиторий");
    // прогрев симулятором грузится лениво — тоже из копии; бой тот же, что в репозитории
    const same = { prep: "sim", outcome: "win", ticks: ref.killTick, arrows: ref.itemsUsed.arrow ?? 0, errors: 0 };
    assert.deepEqual(got.fights, { js: same, wasm: same });
    assert.deepEqual(got.params, loadWeights().params, "веса из копии");

    // повторная упаковка поверх прошлой копии: лишнее удаляется
    writeFileSync(join(dir, "stale.txt"), "x");
    await pack(dir);
    assert.ok(!existsSync(join(dir, "stale.txt")) && !existsSync(join(dir, "check.mjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("копия тактики: отказ писать в чужой непустой каталог и внутрь modules/", async () => {
  const dir = mkdtempSync(join(tmpdir(), "warden-tactic-foreign-"));
  try {
    writeFileSync(join(dir, "notes.txt"), "чужой файл");
    await assert.rejects(pack(dir), /не пуст и не копия/);
    assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), "чужой файл", "чужой файл цел");
    mkdirSync(join(dir, "other"));
    writeFileSync(join(dir, "other/MANIFEST.json"), JSON.stringify({ name: "something-else" }));
    await assert.rejects(pack(join(dir, "other")), /другого пакета/);
    await assert.rejects(pack(join(ROOT, "modules/warden-killer/dist")), /внутри modules/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
