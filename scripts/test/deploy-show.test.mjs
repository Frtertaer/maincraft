// scripts/deploy-show-linux.sh: шоу-стек на боевой сервер. Проверки входа и --dry-run (ничего не пишется), отказ, если
// на порту сервера процесс из другого каталога, и полный цикл без systemd настоящей установкой файлами: jar плагина в
// plugins/ с копией прежних (под любым именем — по содержимому; чужие jar не трогаются), секрет моста в bridge.env,
// запуск show-сервиса, --check до и после перезапуска сервера владельцем, обновление, откат туда и обратно, удаление и
// --purge. «Боевой сервер» здесь — процесс Node, который слушает порт из каталога сервера и, как Paper, держит открытыми
// jar плагина, лежавшие в plugins/ при запуске: скрипт не должен ни остановить его, ни подменить, ни писать в каталог
// сервера что-то, кроме jar плагина. Настоящий Paper с цепочкой upstream=open проверяется вживую (docs/PROGRESS_CLOUD.md,
// журнал R1.f).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync, readFileSync, readdirSync, statSync, readlinkSync, symlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = join(ROOT, "scripts/deploy-show-linux.sh");
const LINUX = process.platform === "linux";
// свои порты: не пересекаются ни с боевым сервером, ни с тестами staging, идущими параллельно
const PROD_PORT = 25606;
const BRIDGE_PORT = 8806;
const HTTP_PORT = 8807;
// класс плагина: по нему скрипт узнаёт jar плагина под любым именем (имена записей zip хранятся несжатыми)
const PLUGIN_CLASS = "maincraft/bridge/MaincraftBridgePlugin.class";
/** Поддельный jar плагина: скрипт сверяет только байты, а сервер здесь не настоящий. */
const fakeJar = (tag) => `PK\u0003\u0004 ${PLUGIN_CLASS} ${tag}\n`;

function show(args, env, cwd) {
  const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", timeout: 120_000, cwd, env: env ? { ...process.env, ...env } : process.env });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const portOpen = (port) => spawnSync("bash", ["-c", `(exec 3<>/dev/tcp/127.0.0.1/${port}) 2>/dev/null`]).status === 0;
async function waitPort(port) {
  for (let i = 0; i < 50 && !portOpen(port); i++) await new Promise((res) => setTimeout(res, 100));
}
/** «Боевой сервер»: слушает порт из каталога сервера и, как Paper, держит открытыми jar плагина из plugins/. */
function startServer(prod, env = {}) {
  const { MAINCRAFT_BRIDGE_SECRET: _none, ...base } = process.env;
  const code = `const fs = require("node:fs");
for (const n of fs.readdirSync("plugins")) if (n.endsWith(".jar") && fs.readFileSync("plugins/" + n, "latin1").includes(${JSON.stringify(PLUGIN_CLASS)})) fs.openSync("plugins/" + n, "r");
require("node:net").createServer((s) => s.end()).listen(${PROD_PORT}, "127.0.0.1");`;
  return spawn(process.execPath, ["-e", code], { cwd: prod, stdio: "ignore", env: { ...base, ...env } });
}
/** Переменные из env-файла (KEY=value), как их передаёт серверу `set -a; . bridge.env; set +a`. */
const envFile = (path) =>
  Object.fromEntries(
    readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => /^[A-Z_][A-Z0-9_]*=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );

/** Каталог «боевого сервера» с plugins/, server.properties и конфигом плагина (порт моста), плюс процесс на его порту. */
async function fakeProd(t, { oldJar = true, extra = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-show-test-"));
  const prod = join(dir, "prod");
  mkdirSync(join(prod, "plugins/MaincraftBridge"), { recursive: true });
  writeFileSync(join(prod, "server.properties"), `server-port=${PROD_PORT}\nonline-mode=false\n`);
  writeFileSync(join(prod, "plugins/MaincraftBridge/config.yml"), `bridge:\n  host: 127.0.0.1\n  port: ${BRIDGE_PORT}\n  path: /bridge\n`);
  writeFileSync(join(prod, "world.dat"), "мир");
  if (oldJar) writeFileSync(join(prod, "plugins/MaincraftBridge-9.9.0.jar"), fakeJar("9.9.0, поставлен руками"));
  if (extra) {
    // та же копия плагина, переименованная руками, и чужой плагин: первую скрипт заменяет, второй не трогает
    writeFileSync(join(prod, "plugins/MaincraftBridge.jar"), fakeJar("без версии в имени"));
    writeFileSync(join(prod, "plugins/OtherPlugin.jar"), "PK\u0003\u0004 other/Plugin.class\n");
  }
  const jars = join(dir, "jars");
  mkdirSync(jars);
  writeFileSync(join(jars, "A.jar"), fakeJar("A, имя не то"));
  for (const [sub, body] of [["a", fakeJar("A")], ["b", fakeJar("B")], ["empty", "PK\u0003\u0004 не плагин\n"]]) {
    mkdirSync(join(jars, sub));
    writeFileSync(join(jars, sub, "MaincraftBridge-9.9.1.jar"), body);
  }
  const f = { dir, prod, prefix: join(dir, "show-prod"), server: startServer(prod), jarA: join(jars, "a/MaincraftBridge-9.9.1.jar"), jarB: join(jars, "b/MaincraftBridge-9.9.1.jar"), bad: join(jars, "A.jar"), notPlugin: join(jars, "empty/MaincraftBridge-9.9.1.jar") };
  /** Владелец перезапускает сервер (сам, не скрипт): новый процесс берёт jar из plugins/ и переданное окружение. */
  f.restart = async (env) => {
    const old = f.server;
    const gone = new Promise((res) => old.once("exit", res));
    old.kill("SIGTERM");
    await gone;
    f.server = startServer(prod, env);
    await waitPort(PROD_PORT);
  };
  t.after(() => {
    f.server.kill("SIGKILL");
    // show-сервис из цикла — свой PID в run/: остановить, если тест упал посреди цикла
    const pidFile = join(dir, "show-prod/run/show.pid");
    if (existsSync(pidFile)) spawnSync("kill", ["-TERM", readFileSync(pidFile, "utf8").trim()]);
    rmSync(dir, { recursive: true, force: true });
  });
  await waitPort(PROD_PORT);
  return f;
}

test("вход: без --prod-dir, неверные порт, ник, юнит, сочетания действий — код 2 и понятная причина", { skip: !LINUX && "только Linux" }, () => {
  for (const [args, msg] of [
    [["--no-systemd"], /нужен --prod-dir/],
    [["--prod-dir", "/x", "--http-port", "80"], /порт 80: нужен номер от 1024 до 65535/],
    [["--prod-dir", "/x", "--streamer", "a b"], /--streamer: ник Minecraft/],
    [["--prod-dir", "/x", "--prod-unit", "a;b"], /--prod-unit: имя юнита/],
    [["--purge"], /--purge — только вместе с --uninstall/],
    [["--check", "--rollback"], /--rollback вместе с --check нельзя/],
    [["--check", "--plugin-jar", "x.jar"], /--plugin-jar и --streamer — только при установке/],
    [["--keep", "1"], /--keep: от 2 до 50/],
    [["--bogus"], /неизвестный параметр: --bogus/],
  ]) {
    const r = show(args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}${r.err}`);
    assert.match(r.err, msg, args.join(" "));
  }
  const help = show(["--help"]);
  assert.equal(help.code, 0);
  for (const p of ["--prod-dir", "--prod-unit", "--check", "--rollback", "--uninstall", "bridge.env"]) assert.ok(help.out.includes(p), `в справке нет ${p}`);
});

test("--dry-run: проверки и план, ничего не пишется; процесс на порту сервера из другого каталога — отказ", { skip: !LINUX && "только Linux" }, async (t) => {
  const f = await fakeProd(t);
  const before = readdirSync(join(f.prod, "plugins")).sort();
  const r = show(["--no-systemd", "--dry-run", "--prod-dir", f.prod, "--prefix", f.prefix, "--http-port", String(HTTP_PORT), "--plugin-jar", f.jarA, "--streamer", "Streamer"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, new RegExp(`сервер работает: порт ${PROD_PORT}, PID ${f.server.pid}`));
  assert.match(r.out, new RegExp(`порт моста ${BRIDGE_PORT} свободен`), "порт моста — из конфига плагина на сервере");
  assert.match(r.out, /\[dry-run\] jar MaincraftBridge-9\.9\.1\.jar из выпуска \S+ → \S+\/plugins/);
  assert.match(r.out, /\[dry-run\] записать \S+\/bridge\.env \(600, секреты не показываются\)/);
  assert.match(r.out, /\[dry-run\] выпуск \S+ → .*scripts\/show-service\.mjs, scripts\/bridge-token\.mjs, scripts\/lib\/cli\.mjs/, "в выпуске — и разбор параметров скриптов");
  assert.match(r.out, /боевой сервер не тронут/);
  assert.ok(!existsSync(f.prefix), "каталог шоу-стека не создан");
  assert.deepEqual(readdirSync(join(f.prod, "plugins")).sort(), before, "plugins/ не изменился");
  // --prod-dir указывает не на тот сервер: процесс на порту — из другого каталога
  const other = join(f.dir, "other");
  mkdirSync(join(other, "plugins"), { recursive: true });
  const wrong = show(["--no-systemd", "--dry-run", "--prod-dir", other, "--prod-port", String(PROD_PORT), "--prefix", f.prefix, "--http-port", String(HTTP_PORT), "--plugin-jar", f.jarA]);
  assert.equal(wrong.code, 1, wrong.out);
  assert.match(wrong.out, /слушает процесс из \S+\/prod .*а не из \S+\/other/);
  assert.match(wrong.out, /ничего не изменено/);
  // не jar плагина и каталог шоу-стека внутри каталога сервера — отказ
  const bad = show(["--no-systemd", "--dry-run", "--prod-dir", f.prod, "--prefix", join(f.prod, "show"), "--http-port", String(HTTP_PORT), "--plugin-jar", f.bad]);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /ожидался MaincraftBridge-<версия>\.jar/);
  assert.match(bad.out, /не должны быть один внутри другого/);
  // имя верное, а плагина внутри нет — отказ
  const empty = show(["--no-systemd", "--dry-run", "--prod-dir", f.prod, "--prefix", f.prefix, "--http-port", String(HTTP_PORT), "--plugin-jar", f.notPlugin]);
  assert.equal(empty.code, 1, empty.out);
  assert.match(empty.out, /в MaincraftBridge-9\.9\.1\.jar нет плагина MaincraftBridge/);
  assert.ok(!existsSync(f.prefix), "каталог шоу-стека не создан");
  // systemd (по умолчанию): node из домашнего каталога (nvm) и каталог шоу-стека там — служба их не увидит (ProtectHome)
  if (/^\/(home|root)(\/|$)/.test(homedir())) {
    const home = mkdtempSync(join(homedir(), ".maincraft-show-test-"));
    try {
      symlinkSync(process.execPath, join(home, "node"));
      const hidden = show(["--dry-run", "--prod-dir", f.prod, "--prefix", join(home, "show"), "--http-port", String(HTTP_PORT), "--plugin-jar", f.jarA], { PATH: `${home}:${process.env.PATH}` });
      assert.equal(hidden.code, 1, hidden.out);
      assert.match(hidden.out, /✗ node \S+\/node \(→ .+\) — в домашнем каталоге, а службе systemd он не виден \(ProtectHome=true\)/);
      assert.match(hidden.out, /✗ каталог шоу-стека \S+\/show — в домашнем каталоге/);
      assert.ok(!existsSync(join(home, "show")), "каталог шоу-стека не создан");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

test("цикл без systemd: установка рядом с работающим сервером, --check до и после его перезапуска, обновление, откат, удаление, --purge", { skip: !LINUX && "только Linux" }, async (t) => {
  const f = await fakeProd(t, { extra: true });
  const pl = join(f.prod, "plugins");
  const jarsIn = () => readdirSync(pl).filter((n) => n.endsWith(".jar")).sort();
  const other = sha(join(pl, "OtherPlugin.jar"));
  const base = ["--no-systemd", "--prod-dir", f.prod, "--prefix", f.prefix, "--http-port", String(HTTP_PORT)];
  const must = (args, code = 0) => {
    const r = show(args);
    assert.equal(r.code, code, `${args.join(" ")}\n${r.out}${r.err}`);
    assert.ok(!/ВНИМАНИЕ/.test(r.out), r.out);
    return r;
  };
  const alive = () => spawnSync("kill", ["-0", String(f.server.pid)]).status === 0;

  // 1. установка: прежние копии плагина (и переименованная) — в backup/, в plugins/ — только новый, чужой плагин цел;
  //    секрет моста в bridge.env; сервис запущен
  let r = must([...base, "--plugin-jar", f.jarA, "--streamer", "Streamer"]);
  assert.match(r.out, /прежний MaincraftBridge-9\.9\.0\.jar — копия в \S+\/backup\//);
  assert.match(r.out, /прежний MaincraftBridge\.jar — копия в \S+\/backup\//);
  assert.ok(!/OtherPlugin/.test(r.out), "чужой плагин не упоминается и не трогается");
  assert.match(r.out, /show-сервис слушает порт 8807/);
  assert.match(r.out, /show-сервис ждёт мост плагина/, "мост не открыт: сервер ещё без плагина и секрета");
  assert.deepEqual(jarsIn(), ["MaincraftBridge-9.9.1.jar", "OtherPlugin.jar"]);
  assert.equal(sha(join(pl, "MaincraftBridge-9.9.1.jar")), sha(f.jarA));
  assert.equal(sha(join(pl, "OtherPlugin.jar")), other);
  const backups = readdirSync(join(f.prefix, "backup"));
  assert.ok(backups.some((n) => n.endsWith("-MaincraftBridge-9.9.0.jar")) && backups.some((n) => n.endsWith("-MaincraftBridge.jar")), backups.join(" "));
  assert.equal(readFileSync(join(f.prod, "world.dat"), "utf8"), "мир", "мир сервера не тронут");
  const benv = readFileSync(join(f.prefix, "bridge.env"), "utf8");
  const secret = /^MAINCRAFT_BRIDGE_SECRET=(.+)$/m.exec(benv)?.[1] ?? "";
  assert.ok(secret.length >= 43, "секрет моста ≥ 32 байт");
  assert.match(benv, /^MAINCRAFT_STREAMER=Streamer$/m);
  assert.equal(statSync(join(f.prefix, "bridge.env")).mode & 0o777, 0o640);
  assert.equal(statSync(join(f.prefix, "show.env")).mode & 0o777, 0o600);
  const senv = readFileSync(join(f.prefix, "show.env"), "utf8");
  assert.match(senv, new RegExp(`^SHOW_BRIDGE_URL=ws://127\\.0\\.0\\.1:${BRIDGE_PORT}/bridge$`, "m"));
  assert.ok(senv.includes(`MAINCRAFT_BRIDGE_SECRET=${secret}\n`), "show-сервис и сервер — с одним секретом");
  assert.ok(!r.out.includes(secret), "секрет не печатается");
  assert.ok(alive(), "сервер работает");
  // токен OBS из итога установки выпускается скриптом из выпуска, без рабочей копии
  const help = spawnSync(process.execPath, [join(f.prefix, "current/show/scripts/bridge-token.mjs"), "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);

  // 2. --check: сервер работает с прежним jar (открыт им, в plugins/ его уже нет) и без секрета — код 1
  r = must(["--check", "--prefix", f.prefix], 1);
  assert.match(r.out, /в plugins\/ — MaincraftBridge-9\.9\.1\.jar из выпуска \S+ \(SHA-256 сверен\)/);
  assert.match(r.out, /запущен без MAINCRAFT_BRIDGE_SECRET/);
  assert.match(r.out, /сервер работает с прежним jar плагина/);
  assert.match(r.out, /✓ show-сервис работает/);
  assert.match(r.out, /цепочка не работает: 3/);

  // 2б. владелец перезапускает сервер с bridge.env: сервер — с этим jar и секретом; моста у поддельного сервера нет,
  //     а лишняя копия плагина в plugins/ — замечание
  await f.restart(envFile(join(f.prefix, "bridge.env")));
  writeFileSync(join(pl, "MaincraftBridge-copy.jar"), fakeJar("лишняя копия"));
  r = must(["--check", "--prefix", f.prefix], 1);
  assert.match(r.out, /✓ сервер \(PID \d+\) запущен с секретом моста этой установки/);
  assert.match(r.out, /✓ сервер работает с этим jar плагина/);
  assert.match(r.out, /✗ в plugins\/ есть ещё копии плагина: MaincraftBridge-copy\.jar/);
  assert.match(r.out, /✗ show-сервис не связан с мостом плагина/);
  assert.match(r.out, /цепочка не работает: 2/);

  // 3. повторная установка того же — тот же выпуск и секрет, jar не подменяется (сервер работает с ним же), лишняя копия
  //    — в backup/; обновление на B — копия A, в plugins/ — B
  const first = readlinkSync(join(f.prefix, "current"));
  const ino = statSync(join(pl, "MaincraftBridge-9.9.1.jar")).ino;
  r = must([...base, "--plugin-jar", f.jarA]);
  assert.match(r.out, /\(reinstall\)/);
  assert.equal(readlinkSync(join(f.prefix, "current")), first);
  assert.equal(statSync(join(pl, "MaincraftBridge-9.9.1.jar")).ino, ino, "тот же jar не переписывается");
  assert.match(r.out, /прежний MaincraftBridge-copy\.jar — копия в/);
  assert.deepEqual(jarsIn(), ["MaincraftBridge-9.9.1.jar", "OtherPlugin.jar"]);
  assert.ok(readFileSync(join(f.prefix, "bridge.env"), "utf8").includes(`MAINCRAFT_BRIDGE_SECRET=${secret}\n`), "секрет при обновлении прежний");
  assert.match(readFileSync(join(f.prefix, "bridge.env"), "utf8"), /^MAINCRAFT_STREAMER=Streamer$/m, "ник при обновлении прежний");
  r = must([...base, "--plugin-jar", f.jarB]);
  assert.match(r.out, /\(update\)/);
  assert.equal(sha(join(pl, "MaincraftBridge-9.9.1.jar")), sha(f.jarB));
  assert.deepEqual(jarsIn(), ["MaincraftBridge-9.9.1.jar", "OtherPlugin.jar"]);

  // 4. откат туда и обратно; список выпусков
  r = must(["--rollback", "--prefix", f.prefix]);
  assert.equal(sha(join(pl, "MaincraftBridge-9.9.1.jar")), sha(f.jarA));
  assert.equal(readlinkSync(join(f.prefix, "current")), first);
  assert.match(r.out, /сервер подхватит при перезапуске/);
  r = must(["--rollback", "--prefix", f.prefix]);
  assert.equal(sha(join(pl, "MaincraftBridge-9.9.1.jar")), sha(f.jarB));
  r = must(["--releases", "--prefix", f.prefix]);
  assert.equal((r.out.match(/плагин MaincraftBridge-9\.9\.1\.jar/g) ?? []).length, 2);
  assert.match(r.out, /--rollback вернёт/);

  // 5. удаление: сервис остановлен, jar из plugins/ — в копию, секреты и состояние остались; сервер работает
  r = must(["--uninstall", "--prefix", f.prefix]);
  assert.deepEqual(jarsIn(), ["OtherPlugin.jar"]);
  assert.equal(sha(join(pl, "OtherPlugin.jar")), other, "чужой плагин не тронут");
  assert.ok(existsSync(join(f.prefix, "bridge.env")) && existsSync(join(f.prefix, "show.env")) && existsSync(join(f.prefix, "state")));
  assert.ok(!existsSync(join(f.prefix, "releases")) && !existsSync(join(f.prefix, "current")));
  assert.ok(existsSync(join(pl, "MaincraftBridge/config.yml")), "конфиг плагина остался серверу");
  assert.equal(spawnSync("bash", ["-c", `(exec 3<>/dev/tcp/127.0.0.1/${HTTP_PORT}) 2>/dev/null`]).status, 1, "show-сервис остановлен");
  assert.equal((r.out.match(/убран из plugins\//g) ?? []).length, 1);
  assert.match(must(["--rollback", "--prefix", f.prefix], 1).out, /нет шоу-стека/);
  assert.ok(alive(), "сервер работает");

  // 6. повторная установка подхватывает прежний секрет; --purge убирает каталог целиком
  must([...base, "--plugin-jar", f.jarA]);
  assert.ok(readFileSync(join(f.prefix, "bridge.env"), "utf8").includes(`MAINCRAFT_BRIDGE_SECRET=${secret}\n`));
  r = must(["--uninstall", "--purge", "--prefix", f.prefix]);
  assert.ok(!existsSync(f.prefix));
  assert.match(r.out, /если скрипт запуска сервера читает \S+\/bridge\.env, уберите эту строку/);
  assert.deepEqual(jarsIn(), ["OtherPlugin.jar"]);
  assert.ok(alive(), "сервер работает");
});

test("сервер без прежнего плагина, запуск из каталога владельца: файлы текущего каталога целы; копий jar — 10 последних", { skip: !LINUX && "только Linux" }, async (t) => {
  const f = await fakeProd(t, { oldJar: false });
  // текущий каталог — больше 10 файлов и каталог: пустой backup/ не должен превратиться в «ls» этого каталога
  const cwd = join(f.dir, "owner-cwd");
  mkdirSync(join(cwd, "sub"), { recursive: true });
  const names = Array.from({ length: 14 }, (_, i) => `file-${String(i).padStart(2, "0")}.txt`);
  for (const n of names) writeFileSync(join(cwd, n), n);
  const files = [...names, "sub"].sort();
  const base = ["--no-systemd", "--prod-dir", f.prod, "--prefix", f.prefix, "--http-port", String(HTTP_PORT)];
  let r = show([...base, "--plugin-jar", f.jarA], undefined, cwd);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(readdirSync(cwd).sort(), files, "файлы текущего каталога целы");
  assert.deepEqual(readdirSync(join(f.prefix, "backup")), [], "прежнего плагина не было — копий нет");
  // 12 копий от прошлых обновлений: после обновления остаются 10 последних по времени в имени, свежая копия A — среди них
  const old = Array.from({ length: 12 }, (_, i) => `20200101T0000${String(i).padStart(2, "0")}Z-MaincraftBridge-9.9.0.jar`);
  for (const n of old) writeFileSync(join(f.prefix, "backup", n), fakeJar(n));
  r = show([...base, "--plugin-jar", f.jarB], undefined, cwd);
  assert.equal(r.code, 0, r.out + r.err);
  const kept = readdirSync(join(f.prefix, "backup")).sort();
  assert.equal(kept.length, 10, kept.join(" "));
  assert.deepEqual(kept.slice(0, 9), old.slice(3), "удалены три самые старые копии");
  assert.match(kept[9], /^\d{8}T\d{6}Z-MaincraftBridge-9\.9\.1\.jar$/, "копия A перед обновлением");
  assert.equal(sha(join(f.prefix, "backup", kept[9])), sha(f.jarA));
  assert.deepEqual(readdirSync(cwd).sort(), files);
  r = show(["--uninstall", "--purge", "--prefix", f.prefix], undefined, cwd);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!existsSync(f.prefix));
  assert.deepEqual(readdirSync(cwd).sort(), files);
});
