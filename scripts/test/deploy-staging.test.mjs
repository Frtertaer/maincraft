// scripts/deploy-staging-linux.sh: staging уступает боевому серверу — проверки входа, отказ при нехватке памяти,
// приоритеты без systemd и лимиты в юнитах systemd (их же проверяет systemd-analyze verify). Только --dry-run:
// ничего не ставится и не запускается, каталог установки не создаётся.
//
// Части с планом установки требуют Java 21+ и собранного плагина, юниты — ещё и systemd; без них эти части
// пропускаются. В CI (задача staging) MAINCRAFT_STAGING_UNITS=1: там всё есть, и пропуск — ошибка.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = join(ROOT, "scripts/deploy-staging-linux.sh");
const LINUX = process.platform === "linux";
const REQUIRED = process.env.MAINCRAFT_STAGING_UNITS === "1";
// свои порты: не мешают ни боевому серверу, ни staging, запущенному рядом в той же задаче CI
const PORTS = ["--mc-port", "25596", "--bridge-port", "8797", "--http-port", "8798"];

function staging(args) {
  const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", timeout: 120_000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function tempPrefix() {
  const dir = mkdtempSync(join(tmpdir(), "staging-test-"));
  return { dir, prefix: join(dir, "show-staging") };
}

/** План установки показан (окружение подходит), иначе — почему нет: пропуск или, в CI, ошибка. */
function planShown(t, r) {
  if (r.code === 0) return true;
  const why = (r.out.match(/^\s+✗ .*$/gm) ?? [r.err.trim() || `код ${r.code}`]).join("; ");
  if (REQUIRED) assert.fail(`план не показан: ${why}`);
  t.skip(`окружение не для установки: ${why}`);
  return false;
}

/** Файлы из плана --dry-run: «[dry-run] записать PATH (MODE):» и строки «      | ...». */
function plannedFiles(out) {
  const files = new Map();
  let cur = null;
  for (const line of out.split("\n")) {
    const head = /^\s+\[dry-run\] записать (\S+) \(\d+\):$/.exec(line);
    if (head) {
      cur = head[1];
      files.set(cur, []);
      continue;
    }
    if (cur && line.startsWith("      | ")) files.get(cur).push(line.slice(8));
    else cur = null;
  }
  return new Map([...files].map(([k, v]) => [k, v.join("\n")]));
}

test("вход: --memory меньше 512M и --cpu-quota вне 50–6400 — код 2, ничего не начато", { skip: !LINUX && "только Linux" }, () => {
  for (const [args, msg] of [
    [["--memory", "256M"], /не меньше 512M/],
    [["--memory", "1T"], /--memory/],
    [["--cpu-quota", "30"], /--cpu-quota: проценты одного ядра, 50–6400/],
    [["--cpu-quota", "abc"], /--cpu-quota/],
    [["--cpu-quota", "99999"], /--cpu-quota/],
    [["--cpu-quota"], /--cpu-quota: нужно значение/],
  ]) {
    const { dir, prefix } = tempPrefix();
    try {
      const r = staging(["--dry-run", "--no-systemd", "--prefix", prefix, ...PORTS, ...args]);
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.err}`);
      assert.match(r.err, msg, args.join(" "));
      assert.equal(existsSync(prefix), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("память: меньше нужного — отказ (код 1), с --allow-low-memory — только предупреждение", { skip: !LINUX && "только Linux" }, (t) => {
  const { dir, prefix } = tempPrefix();
  try {
    // куча ~1 ТБ: столько свободной памяти нет нигде, проверка сработает на любой машине
    const base = ["--accept-eula", "--dry-run", "--no-systemd", "--prefix", prefix, ...PORTS, "--memory", "999999M"];
    const refused = staging(base);
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /✗ память: доступно \d+ МБ, staging нужно ≈ \d+ МБ .*--allow-low-memory/);
    assert.match(refused.out, /проверки не пройдены: \d+ — ничего не изменено/);
    assert.equal(existsSync(prefix), false);

    const allowed = staging([...base, "--allow-low-memory"]);
    assert.doesNotMatch(allowed.out, /✗ память/);
    assert.match(allowed.out, /! память: .*по --allow-low-memory/);
    assert.equal(existsSync(prefix), false, "dry-run ничего не создаёт");
    if (!planShown(t, allowed)) return;
    assert.match(allowed.out, /-Xms1024M -Xmx999999M/, "-Xms не больше 1 ГБ");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("без systemd: start.sh запускает staging с nice 10, ionice best-effort 7 и oom_score_adj 500; -Xms ≤ -Xmx", { skip: !LINUX && "только Linux" }, (t) => {
  const { dir, prefix } = tempPrefix();
  try {
    const r = staging(["--accept-eula", "--dry-run", "--no-systemd", "--prefix", prefix, ...PORTS, "--memory", "768M"]);
    if (!planShown(t, r)) return;
    assert.match(r.out, /✓ ресурсы staging: nice 10, ionice best-effort 7, oom_score_adj 500/);
    const start = plannedFiles(r.out).get(join(prefix, "start.sh"));
    assert.ok(start, "в плане есть start.sh");
    assert.match(start, /lower\(\) \{ echo 500 > \/proc\/self\/oom_score_adj/);
    const launches = start.split("\n").filter((l) => /exec .*nohup/.test(l));
    assert.equal(launches.length, 2, "Paper и show-сервис");
    for (const l of launches) {
      assert.match(l, /&& lower && exec nice -n 10 /, l);
      if (spawnSync("sh", ["-c", "command -v ionice"]).status === 0) assert.match(l, /ionice -t -c 2 -n 7 nohup /, l);
    }
    assert.match(launches[0], /-Xms768M -Xmx768M /, "куча меньше 1 ГБ: -Xms равен -Xmx, JVM стартует");
    // журнал донатов, стоп-лист и журнал модерации переживают перезапуск сервиса: по умолчанию — в каталоге state
    const state = join(prefix, "state");
    assert.ok(r.out.includes(`✓ состояние между перезапусками: журнал донатов ${join(state, "donations-ledger.jsonl")}, стоп-лист ${join(state, "moderation-blocklist.json")}, журнал модерации ${join(state, "moderation-journal.jsonl")}`), "пути состояния в плане");
    assert.ok(r.out.includes(`[dry-run] mkdir -p `) && r.out.includes(` ${state}\n`), "каталог state создаётся");
    assert.equal(existsSync(prefix), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("обновление: свои пути состояния в show.env сохраняются, пустое значение — «только в памяти»", { skip: !LINUX && "только Linux" }, (t) => {
  const { dir, prefix } = tempPrefix();
  try {
    mkdirSync(prefix, { recursive: true });
    writeFileSync(join(prefix, ".show-staging"), "");
    writeFileSync(join(prefix, "show.env"), "SHOW_DONATIONS_LEDGER_FILE=\nSHOW_MODERATION_BLOCKLIST_FILE=/srv/own/blocklist.json\n", { mode: 0o600 });
    const r = staging(["--accept-eula", "--dry-run", "--no-systemd", "--prefix", prefix, ...PORTS, "--memory", "768M"]);
    if (!planShown(t, r)) return;
    assert.ok(r.out.includes(`✓ состояние между перезапусками: журнал донатов (только в памяти), стоп-лист /srv/own/blocklist.json, журнал модерации ${join(prefix, "state", "moderation-journal.jsonl")}`), r.out.split("\n").find((l) => l.includes("состояние")) ?? "нет строки состояния");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("systemd: в юнитах потолки памяти и CPU, половинный вес, OOMScoreAdjust; systemd-analyze verify без замечаний", { skip: !LINUX && "только Linux" }, (t) => {
  const hasSystemd = existsSync("/run/systemd/system") && spawnSync("sh", ["-c", "command -v systemctl && command -v systemd-analyze"]).status === 0;
  if (!hasSystemd) {
    if (REQUIRED) assert.fail("нет systemd или systemd-analyze");
    t.skip("нет systemd");
    return;
  }
  const { dir, prefix } = tempPrefix();
  try {
    const r = staging(["--accept-eula", "--dry-run", "--prefix", prefix, ...PORTS, "--memory", "2G", "--cpu-quota", "150"]);
    if (!planShown(t, r)) return;
    assert.match(r.out, /✓ ресурсы staging: Paper ≤ 3072 МБ и ≤ 150% CPU, show-сервис ≤ 512 МБ и ≤ 50% CPU/);
    const files = plannedFiles(r.out);
    const paper = files.get("/etc/systemd/system/show-staging-paper.service");
    const show = files.get("/etc/systemd/system/show-staging-show.service");
    assert.ok(paper && show, "оба юнита в плане");
    const keys = (unit) => new Map(unit.split("\n").filter((l) => /^[A-Za-z]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    const p = keys(paper);
    const s = keys(show);
    for (const [k, v] of Object.entries({ MemoryMax: "3072M", MemorySwapMax: "0", CPUQuota: "150%", CPUWeight: "50", IOWeight: "50", Nice: "10", IOSchedulingClass: "best-effort", IOSchedulingPriority: "7", OOMScoreAdjust: "500", StartLimitIntervalSec: "600", StartLimitBurst: "3" })) {
      assert.equal(p.get(k), v, `Paper: ${k}`);
    }
    for (const [k, v] of Object.entries({ MemoryMax: "512M", MemorySwapMax: "0", CPUQuota: "50%", CPUWeight: "50", Nice: "10", OOMScoreAdjust: "500" })) {
      assert.equal(s.get(k), v, `show: ${k}`);
    }
    assert.match(p.get("ExecStart"), / -Xms1024M -Xmx2G /);

    // systemd-analyze verify: неизвестный ключ или кривое значение — замечание в выводе
    const units = join(dir, "units");
    spawnSync("mkdir", ["-p", units]);
    writeFileSync(join(units, "show-staging-paper.service"), paper + "\n");
    writeFileSync(join(units, "show-staging-show.service"), show + "\n");
    const v = spawnSync("systemd-analyze", ["verify", "--man=no", "show-staging-paper.service", "show-staging-show.service"], { cwd: units, encoding: "utf8" });
    const said = `${v.stdout}${v.stderr}`.trim();
    assert.equal(v.status, 0, said);
    assert.equal(said, "", "systemd-analyze verify без замечаний");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
