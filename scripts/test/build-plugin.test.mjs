// scripts/build-plugin.sh: параметры, справка и --check (свежий ли jar) на копии скрипта с поддельным деревом плагина.
// Сама сборка (Gradle, JUnit, Paper) здесь не запускается: её проверяют CI (задание plugin) и установка staging.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, readdirSync, rmSync, utimesSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = join(ROOT, "scripts/build-plugin.sh");
const LINUX = process.platform === "linux";
const INPUTS = ["build.gradle.kts", "settings.gradle.kts", "gradle/wrapper/gradle-wrapper.properties"];

/** Копия скрипта в temp/scripts и дерево плагина в temp/server-pack/paper-plugin (версия VERSION). */
function fakeTree(version = "9.9.1") {
  const dir = mkdtempSync(join(tmpdir(), "build-plugin-test-"));
  mkdirSync(join(dir, "scripts"));
  copyFileSync(SCRIPT, join(dir, "scripts/build-plugin.sh"));
  const plugin = join(dir, "server-pack/paper-plugin");
  const put = (rel, text) => {
    mkdirSync(dirname(join(plugin, rel)), { recursive: true });
    writeFileSync(join(plugin, rel), text);
  };
  put("build.gradle.kts", `plugins { java }\n\nversion = "${version}"\n`);
  put("settings.gradle.kts", 'rootProject.name = "MaincraftBridge"\n');
  put("gradle/wrapper/gradle-wrapper.properties", "distributionUrl=https\\://services.gradle.org/distributions/gradle-8.14.3-bin.zip\n");
  put("src/main/java/maincraft/bridge/A.java", "package maincraft.bridge;\nclass A {}\n");
  put("src/main/resources/plugin.yml", "name: MaincraftBridge\nversion: ${version}\n");
  mkdirSync(join(plugin, "build/libs"), { recursive: true });
  return { dir, plugin, put, jar: join(plugin, `build/libs/MaincraftBridge-${version}.jar`), stamp: join(plugin, `build/libs/.MaincraftBridge-${version}.jar.sources`) };
}

function run(t, ...args) {
  const r = spawnSync("bash", [join(t.dir, "scripts/build-plugin.sh"), ...args], { encoding: "utf8", timeout: 30_000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

/** Хеш исходников так же, как sources_sha в скрипте: строки sha256sum по файлам в порядке LC_ALL=C sort. */
function sourcesSha(plugin) {
  const files = [...walk(join(plugin, "src")).map((f) => relative(plugin, f)), ...INPUTS];
  files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return sha256(files.map((f) => `${sha256(readFileSync(join(plugin, f)))}  ${f}\n`).join(""));
}

/** Время файла: секунды от «сейчас» (отрицательные — в прошлом). */
function age(path, seconds) {
  const t = Date.now() / 1000 + seconds;
  utimesSync(path, t, t);
}

test("справка и неверные параметры: --help — код 0 и все параметры; неизвестный — код 2", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = fakeTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  const help = run(tree, "--help");
  assert.equal(help.code, 0, help.err);
  for (const p of ["--check", "--skip-tests", "--offline", "JDK 21"]) assert.ok(help.out.includes(p), `в справке нет ${p}`);
  assert.ok(!help.out.includes("set -euo"), "справка кончается до кода");
  const bad = run(tree, "--bogus");
  assert.equal(bad.code, 2);
  assert.match(bad.err, /неизвестный параметр: --bogus/);
});

test("--check: нет jar — код 1; jar без хеша исходников — свежесть по времени файлов", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = fakeTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  let r = run(tree, "--check");
  assert.equal(r.code, 1);
  assert.match(r.out, /плагин 9\.9\.1 не собран: нет server-pack\/paper-plugin\/build\/libs\/MaincraftBridge-9\.9\.1\.jar/);
  // jar собран руками (gradle build): хеша рядом нет, исходники старше jar
  writeFileSync(tree.jar, "jar");
  for (const f of walk(join(tree.plugin, "src"))) age(f, -120);
  for (const f of INPUTS) age(join(tree.plugin, f), -120);
  age(tree.jar, -60);
  r = run(tree, "--check");
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.trim(), tree.jar);
  // исходник правили после сборки
  age(join(tree.plugin, "src/main/resources/plugin.yml"), -10);
  r = run(tree, "--check");
  assert.equal(r.code, 1);
  assert.match(r.out, /MaincraftBridge-9\.9\.1\.jar старше исходников: server-pack\/paper-plugin\/src\/main\/resources\/plugin\.yml новее/);
});

test("--check с хешом исходников: время файлов не важно, важны содержимое и состав; другая версия — другой jar", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = fakeTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  writeFileSync(tree.jar, "jar");
  age(tree.jar, -600);
  writeFileSync(tree.stamp, `${sourcesSha(tree.plugin)}\n`);
  let r = run(tree, "--check");
  assert.equal(r.code, 0, `хеш исходников в тесте и в скрипте разошёлся: ${r.out}`);
  assert.equal(r.out.trim(), tree.jar);
  // только время (git checkout, touch) — jar свежий
  age(join(tree.plugin, "src/main/java/maincraft/bridge/A.java"), 0);
  assert.equal(run(tree, "--check").code, 0);
  // содержимое исходника
  const a = join(tree.plugin, "src/main/java/maincraft/bridge/A.java");
  const before = readFileSync(a, "utf8");
  writeFileSync(a, `${before}// правка\n`);
  r = run(tree, "--check");
  assert.equal(r.code, 1);
  assert.match(r.out, /MaincraftBridge-9\.9\.1\.jar собран из других исходников, чем сейчас в server-pack\/paper-plugin/);
  writeFileSync(a, before);
  assert.equal(run(tree, "--check").code, 0, "вернули содержимое — снова свежий");
  // новый файл и настройки обёртки Gradle — тоже входы сборки
  tree.put("src/main/java/maincraft/bridge/B.java", "package maincraft.bridge;\nclass B {}\n");
  assert.equal(run(tree, "--check").code, 1, "новый исходник");
  rmSync(join(tree.plugin, "src/main/java/maincraft/bridge/B.java"));
  const props = join(tree.plugin, "gradle/wrapper/gradle-wrapper.properties");
  writeFileSync(props, `${readFileSync(props, "utf8")}distributionSha256Sum=0\n`);
  assert.equal(run(tree, "--check").code, 1, "настройки обёртки");
  // версия в build.gradle.kts сменилась: jar прежней версии — не тот
  tree.put("build.gradle.kts", 'plugins { java }\n\nversion = "9.9.2"\n');
  r = run(tree, "--check");
  assert.equal(r.code, 1);
  assert.match(r.out, /плагин 9\.9\.2 не собран/);
  assert.ok(statSync(tree.jar).isFile(), "--check ничего не удаляет");
});

/** Поддельный JDK: bin/javac печатает версию (как настоящий — в stderr), bin/java есть. */
function fakeJdk(root, name, version) {
  const home = join(root, name);
  mkdirSync(join(home, "bin"), { recursive: true });
  writeFileSync(join(home, "bin/javac"), `#!/bin/sh\necho "Picked up JAVA_TOOL_OPTIONS: -Dx=1" >&2\necho "javac ${version}" >&2\n`, { mode: 0o755 });
  writeFileSync(join(home, "bin/java"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return home;
}

/** Дерево с поддельными fetch-paper.mjs и gradlew: gradlew пишет в jar тот JAVA_HOME, с которым его запустили. */
function buildableTree() {
  const tree = fakeTree();
  const libs = join(tree.dir, "libs");
  mkdirSync(libs);
  mkdirSync(join(tree.dir, "server-pack/scripts"), { recursive: true });
  writeFileSync(join(tree.dir, "server-pack/scripts/fetch-paper.mjs"), `console.log(JSON.stringify({ libraries: ${JSON.stringify(libs)} }));\n`);
  writeFileSync(join(tree.plugin, "gradlew"), '#!/bin/sh\nprintf "%s\\n" "$JAVA_HOME" > build/libs/MaincraftBridge-9.9.1.jar\n', { mode: 0o755 });
  return tree;
}

function runEnv(t, env, ...args) {
  const r = spawnSync("bash", [join(t.dir, "scripts/build-plugin.sh"), ...args], { encoding: "utf8", timeout: 30_000, env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

test("JDK для Gradle: JAVA_HOME старше 21 (как под sudo с /etc/environment) — берётся JDK javac из PATH", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = buildableTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  const jdk17 = fakeJdk(tree.dir, "jdk17", "17.0.9");
  const jdk21 = fakeJdk(tree.dir, "jdk21", "21.0.5");
  const PATH = `${join(jdk21, "bin")}:${process.env.PATH}`;
  let r = runEnv(tree, { JAVA_HOME: jdk17, PATH }, "--skip-tests");
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.err, /JAVA_HOME=.*jdk17 — JDK 17\.0\.9, нужен 21\+; беру javac из PATH/);
  assert.equal(readFileSync(tree.jar, "utf8").trim(), jdk21, "Gradle запущен с JDK 21 из PATH");
  assert.match(r.out, /gradlew assemble \(JDK 21\.0\.5, .*jdk21\)/);
  // заданный JAVA_HOME с JDK 21+ уважается, даже если в PATH другой javac
  const jdk22 = fakeJdk(tree.dir, "jdk22", "22.0.1");
  r = runEnv(tree, { JAVA_HOME: jdk22, PATH }, "--skip-tests");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(readFileSync(tree.jar, "utf8").trim(), jdk22);
  // ни JAVA_HOME, ни PATH не дают 21+ — отказ до Gradle
  r = runEnv(tree, { JAVA_HOME: jdk17, PATH: `${join(jdk17, "bin")}:${process.env.PATH}` }, "--skip-tests");
  assert.equal(r.code, 1);
  assert.match(r.err, /нужен JDK 21\+, сейчас javac 17\.0\.9/);
});

test("сетевой сбой Gradle (429 от Maven Central) — повтор; провал сборки — без повтора", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = buildableTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  const jdk21 = fakeJdk(tree.dir, "jdk21", "21.0.5");
  const env = { JAVA_HOME: jdk21, BUILD_PLUGIN_RETRY_PAUSE: "0" };
  const counter = join(tree.dir, "runs");
  const args = join(tree.dir, "args");
  // первый запуск — 429, второй — успех; параметры каждого запуска — в args
  writeFileSync(
    join(tree.plugin, "gradlew"),
    `#!/bin/sh\nn=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${counter}"\necho "$n $*" >> "${args}"\n` +
      `if [ $n -eq 1 ]; then echo "> Could not GET 'https://repo.maven.apache.org/x.pom'. Received status code 429 from server: Too Many Requests"; exit 1; fi\n` +
      `printf "%s\\n" "$JAVA_HOME" > build/libs/MaincraftBridge-9.9.1.jar\n`,
    { mode: 0o755 },
  );
  let r = runEnv(tree, env, "--skip-tests");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(readFileSync(counter, "utf8").trim(), "2");
  assert.match(r.err, /сетевой сбой при скачивании зависимостей — повтор/);
  // первая попытка — без зеркала, повтор — с зеркалом Maven Central
  const runs = readFileSync(args, "utf8").trim().split("\n");
  assert.doesNotMatch(runs[0], /mavenMirror/);
  assert.match(runs[1], /-PmavenMirror=https:\/\/maven-central\.storage-download\.googleapis\.com\/maven2\//);
  // пустое BUILD_PLUGIN_MAVEN_MIRROR — повтор без зеркала
  writeFileSync(counter, "0");
  rmSync(args, { force: true });
  rmSync(tree.jar, { force: true });
  r = runEnv(tree, { ...env, BUILD_PLUGIN_MAVEN_MIRROR: "" }, "--skip-tests");
  assert.equal(r.code, 0, r.err + r.out);
  assert.doesNotMatch(readFileSync(args, "utf8"), /mavenMirror/);
  // ошибка компиляции — сразу отказ, один запуск
  writeFileSync(counter, "0");
  rmSync(tree.jar, { force: true });
  writeFileSync(join(tree.plugin, "gradlew"), `#!/bin/sh\nn=$(cat "${counter}"); echo $((n + 1)) > "${counter}"\necho "> Task :compileJava FAILED"; exit 1\n`, { mode: 0o755 });
  r = runEnv(tree, env, "--skip-tests");
  assert.equal(r.code, 1);
  assert.equal(readFileSync(counter, "utf8").trim(), "1", "без повтора");
  assert.match(r.err, /сборка Gradle не удалась/);
});
