#!/usr/bin/env node
/**
 * Архивы мира на стенде с живым Paper (stand/docker-compose.yml): сервис backup по расписанию, хранение,
 * восстановление после падения сервера, ./stand.sh restore и rollback --world. Идёт против уже запущенного стенда
 * после stand-e2e.mjs; в CI — задание paper в .github/workflows/stand.yml (BACKUP_INTERVAL=30s, BACKUP_KEEP=4).
 *
 *   node stand/e2e/backup-e2e.mjs [--env stand/.env] [--json отчёт.json]
 *
 * Шаги:
 *   1. сервис backup работает; архив по расписанию появляется сам (.last — ok scheduled);
 *   2. хранение: архивов по расписанию было больше BACKUP_KEEP, в томе — не больше BACKUP_KEEP;
 *      после архива автосохранение Paper снова включено (save-on);
 *   3. метка в мире попадает в следующий архив по расписанию;
 *   4. падение: level.dat и level.dat_old испорчены, java убита (kill -9) → Docker перезапускает Paper, мир
 *      возвращается сам из последнего целого архива (битый «новейший» пропущен), плагин снова на связи,
 *      повреждённый мир — в /data/.pre-restore;
 *   5. ./stand.sh restore битого архива — отказ, мир прежний, Paper снова на связи;
 *   6. ./stand.sh restore (последний архив) при работающем сервере;
 *   7. ./stand.sh rollback --world: мир из архива, сделанного перед обновлением;
 *   8. ./stand.sh backups и pull-backups.
 * Код выхода 0 — все проверки прошли. На боевом мире не запускать: тест портит и восстанавливает мир.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const STAND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : d;
};
const envFile = resolve(opt("env", join(STAND, ".env")));
const jsonOut = opt("json", null);

function readEnv(file) {
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}
const env = readEnv(envFile);
const BASE = `http://127.0.0.1:${env.SHOW_PORT || 8792}`;
const KEEP = Number(env.BACKUP_KEEP || 7);
const INTERVAL = (() => {
  const m = /^(\d+)([smhd]?)$/.exec(env.BACKUP_INTERVAL || "6h");
  return m ? Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]] : 0;
})();
const NAME = /maincraft-\d{8}-\d{6}\.tar\.gz/;
const FAKE_NEWEST = "maincraft-29991231-235959.tar.gz";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000, step = 500) {
  const t0 = Date.now();
  for (;;) {
    let v = null;
    try {
      v = await fn();
    } catch {
      v = null;
    }
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

const results = [];
let failed = 0;
function check(name, ok, info) {
  results.push({ name, ok: !!ok, ...(ok ? {} : { info: info === undefined ? null : info }) });
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` — ${JSON.stringify(info)?.slice(0, 600)}`}`);
}
const metrics = {};

function compose(cmdArgs, { input, allowFail = false } = {}) {
  const p = spawnSync("docker", ["compose", "--project-directory", STAND, "--env-file", envFile, "-f", join(STAND, "docker-compose.yml"), ...cmdArgs], { encoding: "utf8", input, maxBuffer: 64 << 20 });
  if (p.status !== 0 && !allowFail) throw new Error(`docker compose ${cmdArgs.join(" ")}: ${p.stderr || p.stdout}`);
  return p;
}
/** bash в работающем контейнере Paper (пользователь minecraft); аргументы — $1, $2… */
const paperSh = (script, ...a) => compose(["exec", "-T", "paper", "bash", "-c", script, "_", ...a], { allowFail: true });
const out = (p) => (p.stdout || "").replace(/\r/g, "").trim();

function stand(cmd, ...rest) {
  const p = spawnSync(join(STAND, "stand.sh"), [cmd, ...rest], { encoding: "utf8", env: { ...process.env, STAND_WAIT: "300" } });
  return { code: p.status, out: (p.stdout || "") + (p.stderr || "") };
}

async function health() {
  const r = await fetch(`${BASE}/api/v1/health`);
  return r.json();
}
const upstreamOpen = () => until(async () => ((await health())?.upstream === "open" ? true : null), 300_000, 1000);

const lastBackup = () => out(paperSh("cat /data/backups/.last 2>/dev/null"));
const volumeArchives = () => out(paperSh("ls -1 /data/backups")).split("\n").filter((f) => /^maincraft-\d{8}-\d{6}\.tar\.gz$/.test(f));
const setMarker = (v) => paperSh('printf %s "$1" > /data/world/stand-marker.txt', v);
const worldMarker = () => out(paperSh("cat /data/world/stand-marker.txt 2>/dev/null || echo none"));
const archiveMarker = (name) => out(paperSh('tar -xzOf "/data/backups/$1" world/stand-marker.txt 2>/dev/null || echo none', name));
const logsSince = (svc, since) => compose(["logs", "--no-color", "--since", since, svc], { allowFail: true }).stdout || "";
const containerId = (svc) => out(compose(["ps", "-q", svc], { allowFail: true }));
const restartCount = () => Number(out(spawnSync("docker", ["inspect", "-f", "{{.RestartCount}}", containerId("paper")], { encoding: "utf8" })) || 0);
const rand = () => Math.random().toString(36).slice(2, 10);

async function main() {
  const t0 = Date.now();
  check("настройки теста: BACKUP_INTERVAL ≤ 2m (иначе тест ждал бы часами)", INTERVAL > 0 && INTERVAL <= 120, env.BACKUP_INTERVAL);
  if (!(INTERVAL > 0 && INTERVAL <= 120)) return;
  check("стенд на связи", await upstreamOpen());

  // ------------------------------------------------------------------ 1. расписание
  const running = out(compose(["ps", "--status", "running", "--services"])).split("\n");
  check("сервис backup работает", running.includes("backup"), running);
  const sched = await until(() => {
    const l = lastBackup();
    return /^ok \S+ scheduled maincraft-/.test(l) ? l : null;
  }, (3 * INTERVAL + 120) * 1000, 2000);
  check("архив по расписанию сделан сам (.last — ok scheduled)", sched, lastBackup());

  // ------------------------------------------------------------------ 2. хранение и save-on
  const tKeep = Date.now();
  const made = await until(() => {
    const n = (compose(["logs", "--no-color", "backup"]).stdout.match(/архив по расписанию: maincraft-/g) || []).length;
    return n > KEEP ? n : null;
  }, ((KEEP + 3) * INTERVAL + 120) * 1000, 3000);
  metrics.keepWaitMs = Date.now() - tKeep;
  const inVolume = volumeArchives();
  check(`хранение: архивов по расписанию было больше BACKUP_KEEP=${KEEP}`, made, made);
  check(`хранение: в томе не больше ${KEEP} архивов`, inVolume.length > 0 && inVolume.length <= KEEP, inVolume);
  const saveOn = await until(() => {
    const log = compose(["logs", "--no-color", "paper"]).stdout;
    const off = log.lastIndexOf("Automatic saving is now disabled");
    const on = log.lastIndexOf("Automatic saving is now enabled");
    return off >= 0 && on > off;
  }, 30_000, 1000);
  check("после архива автосохранение Paper снова включено (save-off → save-on)", saveOn);

  // ------------------------------------------------------------------ 3. метка попадает в архив по расписанию
  const A = `A-${rand()}`;
  setMarker(A);
  const tMark = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  // архив, начатый до записи метки, может закончиться после неё: ждём архив по расписанию, в котором метка есть
  const withA = await until(() => {
    const m = /^ok (\S+) scheduled (maincraft-\S+)$/.exec(lastBackup());
    return m && m[1] >= tMark && archiveMarker(m[2]) === A ? m[2] : null;
  }, (2 * INTERVAL + 120) * 1000, 2000);
  check("метка в мире попала в архив по расписанию", withA, { last: lastBackup() });

  // ------------------------------------------------------------------ 4. падение сервера с испорченным level.dat
  // «новейший» архив, у которого level.dat внутри битый: автовосстановление должно его пропустить
  paperSh(
    'set -e; d=$(mktemp -d); mkdir -p "$d/world"; printf garbage > "$d/world/level.dat"; tar -czf "/data/backups/$1" -C "$d" world; rm -rf "$d"; touch -d 2000-01-01 "/data/backups/$1"',
    FAKE_NEWEST,
  );
  const B = `B-${rand()}`;
  const restarts0 = restartCount();
  const since = new Date(Date.now() - 1000).toISOString();
  const tCrash = Date.now();
  // в одной команде: испортить мир и сразу убить java — Paper не успеет переписать level.dat
  paperSh(
    'cd /data/world && printf %s "$1" > stand-marker.txt && printf "" > level.dat && rm -f level.dat_old && ' +
      'for p in /proc/[0-9]*; do if [ "$(cat "$p/comm" 2>/dev/null)" = java ]; then kill -9 "${p#/proc/}"; fi; done',
    B,
  );
  const back = await until(async () => {
    if (restartCount() <= restarts0) return null;
    return (await health())?.upstream === "open" ? true : null;
  }, 300_000, 1000);
  metrics.crashRecoveryMs = Date.now() - tCrash;
  check("падение: Docker перезапустил Paper, плагин снова на связи", back, { restarts0, now: restartCount() });
  const plog = logsSince("paper", since);
  const auto = /автовосстановление: мир из (maincraft-\d{8}-\d{6}\.tar\.gz)/.exec(plog)?.[1];
  check("падение: мир возвращён сам из архива (журнал Paper)", auto, plog.split("\n").filter((l) => l.includes("[world]")).slice(-8));
  check("падение: битый «новейший» архив пропущен", plog.includes(`пропускаю ${FAKE_NEWEST}`), plog.split("\n").filter((l) => l.includes("[world]")).slice(-8));
  check("падение: в мире метка из архива (A), а не испорченная (B)", worldMarker() === A && (!auto || archiveMarker(auto) === A), { world: worldMarker(), archive: auto && archiveMarker(auto) });
  check("падение: level.dat снова целый", paperSh("gzip -t /data/world/level.dat").status === 0);
  check("падение: повреждённый мир сохранён в /data/.pre-restore", out(paperSh("cat /data/.pre-restore/world/stand-marker.txt")) === B, out(paperSh("ls -la /data/.pre-restore/world | head")));

  // ------------------------------------------------------------------ 5. отказ на битом архиве
  const bad = stand("restore", FAKE_NEWEST);
  check("./stand.sh restore битого архива: отказ", bad.code !== 0, bad.out.slice(-600));
  check("после отказа: мир прежний (A), плагин на связи", (await upstreamOpen()) && worldMarker() === A, { world: worldMarker() });
  paperSh('rm -f "/data/backups/$1"', FAKE_NEWEST);

  // ------------------------------------------------------------------ 6. ./stand.sh restore — последний архив
  const C = `C-${rand()}`;
  setMarker(C);
  const tR = Date.now();
  const r = stand("restore");
  metrics.restoreLatestMs = Date.now() - tR;
  const used = /мир возвращён из (maincraft-\d{8}-\d{6}\.tar\.gz)/.exec(r.out)?.[1];
  check("./stand.sh restore (последний архив): ок, плагин на связи", r.code === 0 && used && (await health())?.upstream === "open", r.out.slice(-800));
  check("./stand.sh restore: в мире метка из взятого архива", used && worldMarker() === archiveMarker(used), { world: worldMarker(), archive: used && archiveMarker(used) });
  check("./stand.sh restore: прежний мир (C) — в /data/.pre-restore", out(paperSh("cat /data/.pre-restore/world/stand-marker.txt")) === C);
  check("сервис backup снова работает", out(compose(["ps", "--status", "running", "--services"])).split("\n").includes("backup"));

  // ------------------------------------------------------------------ 7. rollback --world
  const D = `D-${rand()}`;
  setMarker(D);
  const b = stand("backup");
  const pre = NAME.exec(b.out)?.[0];
  check("./stand.sh backup: архив и копия на хосте", b.code === 0 && pre && existsSync(join(STAND, "backups", pre)), b.out.slice(-600));
  setMarker(`E-${rand()}`);
  const rev = out(spawnSync("git", ["-C", STAND, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }));
  const stateFile = join(STAND, ".stand-state");
  writeFileSync(stateFile, `PREV_REV=${rev}\nPREV_TAG=${env.STAND_TAG || "local"}\nPREV_BACKUP=${pre}\n`);
  const rb = stand("rollback", "--world");
  rmSync(stateFile, { force: true });
  check("./stand.sh rollback --world: ок, плагин на связи", rb.code === 0 && (await health())?.upstream === "open", rb.out.slice(-800));
  check("rollback --world: мир из архива перед «обновлением» (D)", worldMarker() === D, { world: worldMarker() });

  // ------------------------------------------------------------------ 8. список и копия на хост
  const ls = stand("backups");
  check("./stand.sh backups: архивы тома и итог последнего", ls.code === 0 && NAME.test(ls.out) && /последний архив: ok/.test(ls.out), ls.out.slice(-800));
  const pull = stand("pull-backups");
  const host = existsSync(join(STAND, "backups")) ? readdirSync(join(STAND, "backups")) : [];
  const vol = volumeArchives();
  check("./stand.sh pull-backups: архивы тома скопированы в stand/backups", pull.code === 0 && vol.every((n) => host.includes(n)), { vol, host });

  metrics.totalMs = Date.now() - t0;
}

let crash = null;
try {
  await main();
} catch (e) {
  crash = e;
  check("тест дошёл до конца", false, String(e?.stack ?? e));
}
const report = { ok: failed === 0 && !crash, passed: results.length - failed, failed, metrics, results };
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
console.log(`\n${report.ok ? "ВСЁ ПРОШЛО" : "ЕСТЬ ОШИБКИ"}: ${report.passed}/${results.length}`, JSON.stringify(metrics));
process.exit(report.ok ? 0 : 1);
