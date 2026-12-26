// scripts/deploy-staging-linux.sh: staging уступает боевому серверу — проверки входа, отказ при нехватке памяти,
// приоритеты без systemd и лимиты в юнитах systemd (их же проверяет systemd-analyze verify) — по --dry-run, ничего
// не ставится. Выпуски — настоящей установкой файлами во временный каталог, без запуска сервера: установка, тот же код,
// обновление, откат туда и обратно, --keep, удаление с миром и без, повторная установка, перенос старой установки.
//
// Части с планом установки требуют Java 21+ и собранного плагина, выпуски — Java 21+ и Paper из кеша
// fetch-paper.mjs, юниты — ещё и systemd; без них эти части пропускаются. В CI (задача staging)
// MAINCRAFT_STAGING_UNITS=1: там всё есть, и пропуск — ошибка.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync, readFileSync, readdirSync, readlinkSync, lstatSync, symlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = join(ROOT, "scripts/deploy-staging-linux.sh");
const LINUX = process.platform === "linux";
const REQUIRED = process.env.MAINCRAFT_STAGING_UNITS === "1";
// свои порты: не мешают ни боевому серверу, ни staging, запущенному рядом в той же задаче CI
const PORTS = ["--mc-port", "25596", "--bridge-port", "8797", "--http-port", "8798"];

const PAPER_JAR = join(ROOT, "server-pack/.cache/paper-1.21.1-133/paper-1.21.1-133.jar");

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

test("systemd: node или каталог staging в /home и /root — отказ до установки: службе их не видно (ProtectHome)", { skip: !LINUX && "только Linux" }, (t) => {
  if (!/^\/(home|root)(\/|$)/.test(homedir())) {
    t.skip(`домашний каталог ${homedir()} — не в /home и не /root`);
    return;
  }
  const home = mkdtempSync(join(homedir(), ".maincraft-staging-test-"));
  try {
    // node из домашнего каталога, как у nvm: путь в юните systemd вёл бы туда
    symlinkSync(process.execPath, join(home, "node"));
    const r = spawnSync("bash", [SCRIPT, "--accept-eula", "--dry-run", "--prefix", join(home, "show-staging"), ...PORTS], { encoding: "utf8", timeout: 120_000, env: { ...process.env, PATH: `${home}:${process.env.PATH}` } });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /✗ node \S+\/node \(→ .+\) — в домашнем каталоге, а службе systemd он не виден \(ProtectHome=true\): поставьте Node\.js 22 в систему/);
    assert.match(r.stdout, /✗ каталог staging \S+\/show-staging — в домашнем каталоге/);
    assert.ok(!existsSync(join(home, "show-staging")), "каталог staging не создан");
  } finally {
    rmSync(home, { recursive: true, force: true });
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
    assert.equal(s.get("WorkingDirectory"), join(prefix, "current/show"), "код show-сервиса — из действующего выпуска");
    assert.equal(s.get("ExecStart"), `${join(prefix, "current/show/run")} --env ${join(prefix, "show.env")}`);
    assert.match(s.get("Environment"), /^SHOW_DIRECTOR_NODE=\/.*node$/, "где Node.js — для кода на Node.js и для Директора");

    // systemd-analyze verify: неизвестный ключ или кривое значение — замечание в выводе. Программу из ExecStart он ищет
    // на диске, а запуск show-сервиса появляется вместе с выпуском
    mkdirSync(join(prefix, "current/show"), { recursive: true });
    writeFileSync(s.get("ExecStart").split(" ")[0], "#!/bin/sh\n", { mode: 0o755 });
    const units = join(dir, "units");
    mkdirSync(units);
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

// --- выпуски: настоящая установка файлами, без запуска

/** Для установки файлами нужны Java 21+ и Paper из кеша; иначе пропуск, в CI — ошибка. */
function canInstall(t) {
  const why = [];
  if (!existsSync(PAPER_JAR)) why.push(`нет ${PAPER_JAR} (node server-pack/scripts/fetch-paper.mjs)`);
  const j = spawnSync("java", ["-version"], { encoding: "utf8" });
  const major = Number(/version "(\d+)/.exec(`${j.stderr ?? ""}${j.stdout ?? ""}`)?.[1] ?? 0);
  if (major < 21) why.push("нужна Java 21+");
  if (!why.length) return true;
  if (REQUIRED) assert.fail(why.join("; "));
  t.skip(why.join("; "));
  return false;
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const kv = (file) =>
  Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
const current = (prefix) => basename(readlinkSync(join(prefix, "current")));
const releases = (prefix) => readdirSync(join(prefix, "releases")).filter((d) => existsSync(join(prefix, "releases", d, "RELEASE"))).sort();
const pluginJars = (prefix) => readdirSync(join(prefix, "paper/plugins")).filter((f) => /^MaincraftBridge-.*\.jar$/.test(f)).sort();
const gone = (path) => {
  try {
    lstatSync(path);
    return false;
  } catch {
    return true;
  }
};
function must(args, code = 0) {
  const r = staging(args);
  assert.equal(r.code, code, `${args.join(" ")} → ${r.code}\n${r.out}\n${r.err}`);
  return r;
}
/** Поддельные jar плагина: скрипт их только раскладывает, сервер здесь не запускается. */
function jars(dir) {
  const make = (sub, name, body) => {
    mkdirSync(join(dir, sub), { recursive: true });
    writeFileSync(join(dir, sub, name), body);
    return join(dir, sub, name);
  };
  // A и B — одно имя файла, разное содержимое (пересобранный плагин той же версии); C — другая версия
  return { A: make("a", "MaincraftBridge-9.9.1.jar", "plugin A"), B: make("b", "MaincraftBridge-9.9.1.jar", "plugin B"), C: make("c", "MaincraftBridge-9.9.2.jar", "plugin C") };
}
const installArgs = (prefix, service = ["--service", "node"]) => ["--accept-eula", "--no-systemd", "--prefix", prefix, ...PORTS, "--memory", "768M", "--paper-jar", PAPER_JAR, ...service];

test("выпуски: установка, тот же код, обновление, откат туда и обратно, --keep, удаление, повторная установка, --purge", { skip: !LINUX && "только Linux" }, (t) => {
  if (!canInstall(t)) return;
  const { dir, prefix } = tempPrefix();
  try {
    const { A, B, C } = jars(dir);
    const base = installArgs(prefix);
    const plugin = (name = "MaincraftBridge-9.9.1.jar") => readFileSync(join(prefix, "paper/plugins", name), "utf8");

    must([...base, "--plugin-jar", A]);
    const [a] = releases(prefix);
    assert.equal(current(prefix), a);
    assert.equal(plugin(), "plugin A");
    const rel = kv(join(prefix, "releases", a, "RELEASE"));
    assert.equal(rel.id, a);
    assert.equal(rel.plugin, "MaincraftBridge-9.9.1.jar");
    assert.equal(rel.plugin_sha256, sha256("plugin A"));
    assert.match(rel.show_sha256, /^[0-9a-f]{64}$/);
    assert.ok(a.endsWith(`-${rel.content}`), "имя выпуска — время и хеш содержимого");
    assert.ok(existsSync(join(prefix, "releases", a, "show/modules/show-service/src/index.js")));
    assert.ok(existsSync(join(prefix, "releases", a, "show/scripts/show-service.mjs")));
    assert.ok(existsSync(join(prefix, "releases", a, "show/scripts/bridge-token.mjs")));
    assert.ok(existsSync(join(prefix, "releases", a, "show/scripts/lib/cli.mjs")), "разбор параметров скриптов — в выпуске");
    // код выпуска самодостаточен: его скрипты запускаются без рабочей копии
    for (const f of ["show/scripts/show-service.mjs", "show/scripts/bridge-token.mjs"]) {
      const h = spawnSync(process.execPath, [join(prefix, "releases", a, f), "--help"], { encoding: "utf8" });
      assert.equal(h.status, 0, `${f} --help из выпуска: ${h.stderr}`);
    }
    assert.ok(gone(join(prefix, "releases", a, "show/modules/show-service/test")), "без тестов");
    assert.match(readFileSync(join(prefix, "paper/plugins/MaincraftBridge/config.yml"), "utf8"), /^ {2}port: 8797$/m, "порт моста staging");
    const marker = kv(join(prefix, ".show-staging"));
    assert.equal(marker.systemd, "0");
    assert.equal(marker.bridge_port, "8797");
    assert.match(readFileSync(join(prefix, "start.sh"), "utf8"), /cd "\$P\/current\/show"/, "код show-сервиса — из действующего выпуска");

    // своё у владельца: мир и ключ в show.env; секреты общие у всех выпусков
    mkdirSync(join(prefix, "paper/world-staging"), { recursive: true });
    writeFileSync(join(prefix, "paper/world-staging/level.dat"), "world");
    const env0 = kv(join(prefix, "show.env"));
    writeFileSync(join(prefix, "show.env"), `${readFileSync(join(prefix, "show.env"), "utf8")}OWNER_KEY=kept\n`);

    assert.match(must([...base, "--plugin-jar", A]).out, /код тот же, что в текущем выпуске/);
    assert.deepEqual(releases(prefix), [a], "тот же код — без нового выпуска");

    must([...base, "--plugin-jar", B]);
    const b = releases(prefix).find((x) => x !== a);
    assert.ok(b && b > a, "новый выпуск позже прежнего");
    assert.equal(current(prefix), b);
    assert.equal(plugin(), "plugin B");

    const list = must(["--releases", "--prefix", prefix]).out;
    assert.match(list, new RegExp(`\\* ${b} `), list);
    assert.match(list, new RegExp(`--rollback вернёт ${a}`), list);

    const plan = must(["--rollback", "--dry-run", "--prefix", prefix]).out;
    assert.match(plan, /\[dry-run\] плагин MaincraftBridge-9\.9\.1\.jar и его config\.yml из выпуска/);
    assert.equal(current(prefix), b, "--dry-run ничего не меняет");

    assert.match(must(["--rollback", "--prefix", prefix]).out, new RegExp(`повторный --rollback вернёт ${b}`));
    assert.equal(current(prefix), a);
    assert.equal(plugin(), "plugin A");
    must(["--rollback", "--prefix", prefix]);
    assert.equal(current(prefix), b);
    assert.equal(plugin(), "plugin B");

    // --keep 2: хранятся два последних, текущий и прежний — всегда; A уходит. Заодно show-сервис меняется на Rust
    // (бинарник подставной: здесь он не запускается)
    const bin = join(dir, "maincraft-show");
    writeFileSync(bin, '#!/bin/sh\necho "maincraft-show 9.9.9 (исходники 0123456789abcdef)"\n', { mode: 0o755 });
    assert.match(readFileSync(join(prefix, "current/show/run"), "utf8"), /scripts\/show-service\.mjs/);
    must([...installArgs(prefix, ["--service-bin", bin]), "--plugin-jar", C, "--keep", "2"]);
    const c = current(prefix);
    assert.deepEqual(releases(prefix), [b, c]);
    assert.equal(kv(join(prefix, "releases", c, "RELEASE")).service, "rust");
    assert.equal(readFileSync(join(prefix, "current/show/bin/maincraft-show"), "utf8"), readFileSync(bin, "utf8"));
    assert.match(readFileSync(join(prefix, "current/show/run"), "utf8"), /bin\/maincraft-show/);
    const services = must(["--releases", "--prefix", prefix]).out;
    assert.match(services, new RegExp(`\\* ${c} .*show-сервис на Rust`), services);
    assert.match(services, new RegExp(` ${b} .*show-сервис на Node\\.js`), services);
    assert.deepEqual(pluginJars(prefix), ["MaincraftBridge-9.9.2.jar"], "jar прежней версии убран");
    const history = readFileSync(join(prefix, "releases/HISTORY"), "utf8").trim().split("\n").map((l) => l.split(" ").slice(1).join(" "));
    assert.deepEqual(history, [`install ${a}`, `reinstall ${a}`, `update ${b}`, `rollback ${a}`, `rollback ${b}`, `update ${c}`]);

    const env1 = kv(join(prefix, "show.env"));
    assert.ok(env1.SHOW_API_SECRET === env0.SHOW_API_SECRET && env1.MAINCRAFT_BRIDGE_SECRET === env0.MAINCRAFT_BRIDGE_SECRET, "секреты те же");
    assert.equal(env1.OWNER_KEY, "kept");
    assert.equal(readFileSync(join(prefix, "paper/world-staging/level.dat"), "utf8"), "world");

    // удаление: код уходит, мир, настройки, секреты и состояние остаются
    must(["--uninstall", "--prefix", prefix]);
    for (const p of ["releases", "current", "start.sh", "stop.sh", "run", "paper/paper-1.21.1-133.jar", "paper/plugins/MaincraftBridge-9.9.2.jar"]) assert.ok(gone(join(prefix, p)), `${p} убран`);
    for (const p of ["paper/world-staging/level.dat", "paper/server.properties", "show.env", "paper.env", "revoked-tokens", "state", ".show-staging"]) assert.ok(existsSync(join(prefix, p)), `${p} остался`);
    assert.match(readFileSync(join(prefix, ".show-staging"), "utf8"), /^uninstalled=/m);
    assert.match(must(["--rollback", "--prefix", prefix], 1).out, /вернуть некуда/);

    // повторная установка подхватывает секреты и мир
    must([...base, "--plugin-jar", A]);
    assert.equal(releases(prefix).length, 1);
    assert.equal(kv(join(prefix, "show.env")).SHOW_API_SECRET, env0.SHOW_API_SECRET);
    assert.equal(readFileSync(join(prefix, "paper/world-staging/level.dat"), "utf8"), "world");

    must(["--uninstall", "--purge", "--prefix", prefix]);
    assert.ok(gone(prefix), "--purge удаляет каталог целиком");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("выпуски: установка прежней версией скрипта (код в show/) становится выпуском, --rollback возвращает её", { skip: !LINUX && "только Linux" }, (t) => {
  if (!canInstall(t)) return;
  const { dir, prefix } = tempPrefix();
  try {
    const { A } = jars(dir);
    const file = (rel, body) => {
      mkdirSync(dirname(join(prefix, rel)), { recursive: true });
      writeFileSync(join(prefix, rel), body);
    };
    file(".show-staging", "# старая метка\ninstalled=2026-01-02T03:04:05Z\nmc_port=25596\nbridge_port=8797\nhttp_port=8798\neula=accepted-by-owner\n");
    file("show/modules/show-service/src/index.js", "// old show-service\n");
    file("show/scripts/show-service.mjs", "// old entry\n");
    file("paper/plugins/MaincraftBridge-0.5.0.jar", "plugin old");
    file("paper/plugins/MaincraftBridge/config.yml", "bridge:\n  host: 127.0.0.1\n  port: 8797\nmode: clean\n");

    const out = must([...installArgs(prefix), "--plugin-jar", A]).out;
    const legacy = "20260102T030405Z-legacy";
    assert.match(out, new RegExp(`сохранена как выпуск ${legacy}`));
    assert.ok(releases(prefix).includes(legacy));
    assert.ok(gone(join(prefix, "show")), "старый код перенесён в выпуск");
    assert.match(readFileSync(join(prefix, "releases", legacy, "show/run"), "utf8"), /scripts\/show-service\.mjs/, "запуск дописан: юнит и start.sh зовут run");
    assert.equal(readFileSync(join(prefix, "releases", legacy, "show/modules/show-service/src/index.js"), "utf8"), "// old show-service\n");
    assert.deepEqual(pluginJars(prefix), ["MaincraftBridge-9.9.1.jar"]);

    must(["--rollback", "--prefix", prefix]);
    assert.equal(current(prefix), legacy);
    assert.deepEqual(pluginJars(prefix), ["MaincraftBridge-0.5.0.jar"]);
    assert.equal(readFileSync(join(prefix, "paper/plugins/MaincraftBridge-0.5.0.jar"), "utf8"), "plugin old");
    assert.match(readFileSync(join(prefix, "paper/plugins/MaincraftBridge/config.yml"), "utf8"), /^ {2}port: 8797$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("откат, удаление и список без staging — отказ, чужой каталог не тронут; неверные сочетания — код 2", { skip: !LINUX && "только Linux" }, () => {
  const { dir, prefix } = tempPrefix();
  try {
    assert.match(must(["--rollback", "--no-systemd", "--prefix", prefix], 1).out, /нет staging/);
    assert.match(must(["--uninstall", "--no-systemd", "--prefix", prefix], 1).out, /нет staging/);
    assert.match(must(["--releases", "--prefix", prefix]).out, /выпусков нет/);
    mkdirSync(prefix);
    writeFileSync(join(prefix, "keep.txt"), "чужое");
    assert.match(must(["--uninstall", "--purge", "--no-systemd", "--prefix", prefix], 1).out, /нет staging/);
    assert.equal(readFileSync(join(prefix, "keep.txt"), "utf8"), "чужое");
    for (const [args, msg] of [
      [["--purge"], /--purge — только вместе с --uninstall/],
      [["--service", "go"], /--service: rust или node, получено go/],
      [["--rollback", "--service", "rust"], /--service и --service-bin — только при установке/],
      [["--rollback", "--uninstall"], /--uninstall вместе с --rollback нельзя/],
      [["--keep", "1"], /--keep: от 2 до 50/],
      [["--keep", "x"], /--keep: от 2 до 50/],
    ]) {
      const r = staging(["--no-systemd", "--prefix", prefix, ...args]);
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}${r.err}`);
      assert.match(r.err, msg, args.join(" "));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
