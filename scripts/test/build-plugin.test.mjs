// scripts/build-plugin.sh: параметры, справка, --check (свежий ли jar) и выбор JDK (--jdk и JAVA_HOME для gradlew) на
// копии скрипта с поддельным деревом плагина и поддельными JDK. Сама сборка (Gradle, JUnit, Paper) здесь не запускается:
// её проверяют CI (задание plugin) и установки staging и production.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, readdirSync, rmSync, utimesSync, statSync, chmodSync, symlinkSync, realpathSync, existsSync } from "node:fs";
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

/** Запуск с заданным окружением: только PATH и (если задан) JAVA_HOME — как после sudo, без окружения теста. */
function runEnv(t, env, ...args) {
  const r = spawnSync("/bin/bash", [join(t.dir, "scripts/build-plugin.sh"), ...args], { encoding: "utf8", timeout: 30_000, env });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** Каталог с ссылками на нужные скрипту утилиты, без javac: PATH из него и каталогов поддельных JDK. */
function toolsDir(dir) {
  const tools = join(dir, "tools");
  mkdirSync(tools);
  for (const name of ["sed", "head", "awk", "readlink", "find", "sort", "xargs", "sha256sum", "cut", "mkdir", "dirname", "cat", "basename", "rm", "mktemp", "tee", "grep"]) {
    // системные каталоги — первыми: в PATH бывают обёртки (sccache, защита rm), которым нужен остальной PATH
    const r = spawnSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8", env: { PATH: `/usr/bin:/bin:${process.env.PATH}` } });
    assert.equal(r.status, 0, `нет утилиты ${name}`);
    symlinkSync(r.stdout.trim(), join(tools, name));
  }
  symlinkSync(process.execPath, join(tools, "node"));
  return tools;
}

/** Поддельный JDK: bin/javac печатает «javac VERSION» (как настоящий, после «Picked up …»), bin/java — пустышка. */
function fakeJdk(dir, name, version, { java = true } = {}) {
  const home = join(dir, name);
  mkdirSync(join(home, "bin"), { recursive: true });
  const put = (file, text) => {
    writeFileSync(join(home, "bin", file), text);
    chmodSync(join(home, "bin", file), 0o755);
  };
  put("javac", `#!/bin/sh\necho "Picked up JAVA_TOOL_OPTIONS: -Dx=y" >&2\necho "javac ${version}"\n`);
  if (java) put("java", "#!/bin/sh\nexit 0\n");
  return home;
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

test("--jdk: JAVA_HOME — старый JDK, а первый javac в PATH (ссылка, как /usr/bin/javac) — JDK 21: берётся JDK из PATH, и сказано почему", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = fakeTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  const tools = toolsDir(tree.dir);
  const old = fakeJdk(tree.dir, "jdk-17", "17.0.13");
  const jdk = fakeJdk(tree.dir, "jdk-21", "21.0.5");
  const bin = join(tree.dir, "usr-bin");
  mkdirSync(bin);
  symlinkSync(join(jdk, "bin/javac"), join(bin, "javac"));
  const r = runEnv(tree, { PATH: `${bin}:${tools}`, JAVA_HOME: old }, "--jdk");
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.out.trim(), `JDK 21.0.5: ${realpathSync(jdk)} (JAVA_HOME=${old} — JDK 17.0.13, нужен 21+: берём JDK из PATH)`);
});

test("--jdk: JAVA_HOME с JDK 21 главнее javac в PATH; без JAVA_HOME — JDK первого javac в PATH", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = fakeTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  const tools = toolsDir(tree.dir);
  const old = fakeJdk(tree.dir, "jdk-17", "17.0.13");
  const jdk = fakeJdk(tree.dir, "jdk-21", "21.0.5");
  let r = runEnv(tree, { PATH: `${join(old, "bin")}:${tools}`, JAVA_HOME: jdk }, "--jdk");
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.out.trim(), `JDK 21.0.5: ${jdk}`);
  r = runEnv(tree, { PATH: `${join(jdk, "bin")}:${join(old, "bin")}:${tools}` }, "--jdk");
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.out.trim(), `JDK 21.0.5: ${realpathSync(jdk)}`);
});

test("--jdk: нет JDK 21+ — код 1 и причина по JAVA_HOME и по PATH; JRE в JAVA_HOME и javac без java рядом — не JDK", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = fakeTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  const tools = toolsDir(tree.dir);
  const old = fakeJdk(tree.dir, "jdk-17", "17.0.13");
  let r = runEnv(tree, { PATH: `${join(old, "bin")}:${tools}`, JAVA_HOME: old }, "--jdk");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^нужен JDK 21\+ \(javac\), например apt install openjdk-21-jdk-headless: /);
  assert.ok(r.out.includes(`JAVA_HOME=${old} — JDK 17.0.13, нужен 21+`), r.out);
  assert.ok(r.out.includes(`javac в PATH (${realpathSync(join(old, "bin/javac"))}) — JDK 17.0.13`), r.out);
  // JRE: java есть, javac нет; в PATH javac нет вовсе
  const jre = join(tree.dir, "jre-21");
  mkdirSync(join(jre, "bin"), { recursive: true });
  writeFileSync(join(jre, "bin/java"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(jre, "bin/java"), 0o755);
  r = runEnv(tree, { PATH: tools, JAVA_HOME: jre }, "--jdk");
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(`JAVA_HOME=${jre} — не JDK (нет bin/javac или bin/java); javac в PATH нет`), r.out);
  // javac 21 без java рядом (обёртка-«шим»): каталог JDK не угадать — просим JAVA_HOME
  const shim = fakeJdk(tree.dir, "shim", "21.0.5", { java: false });
  r = runEnv(tree, { PATH: `${join(shim, "bin")}:${tools}` }, "--jdk");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /нет рядом bin\/java: задайте JAVA_HOME каталогом JDK 21/);
});

test("сборка: gradlew получает JAVA_HOME выбранного JDK 21, а не старого JDK из окружения (как под sudo на раннере)", { skip: !LINUX && "только Linux" }, (t) => {
  const tree = fakeTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  const tools = toolsDir(tree.dir);
  const old = fakeJdk(tree.dir, "jdk-17", "17.0.13");
  const jdk = fakeJdk(tree.dir, "jdk-21", "21.0.5");
  // поддельные fetch-paper.mjs (библиотеки Paper) и gradlew: gradlew пишет, с каким JAVA_HOME и параметрами его позвали
  const libs = join(tree.dir, "paper-libs");
  mkdirSync(libs);
  mkdirSync(join(tree.dir, "server-pack/scripts"), { recursive: true });
  writeFileSync(join(tree.dir, "server-pack/scripts/fetch-paper.mjs"), `console.log(JSON.stringify({ libraries: ${JSON.stringify(libs)} }));\n`);
  writeFileSync(
    join(tree.plugin, "gradlew"),
    '#!/bin/sh\nprintf "%s\\n" "$JAVA_HOME" > gradlew-java-home.txt\nprintf "%s\\n" "$@" > gradlew-args.txt\nmkdir -p build/libs && printf jar > build/libs/MaincraftBridge-9.9.1.jar\n',
  );
  chmodSync(join(tree.plugin, "gradlew"), 0o755);
  const r = runEnv(tree, { PATH: `${join(jdk, "bin")}:${tools}`, JAVA_HOME: old, HOME: tree.dir });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(readFileSync(join(tree.plugin, "gradlew-java-home.txt"), "utf8").trim(), realpathSync(jdk));
  assert.deepEqual(readFileSync(join(tree.plugin, "gradlew-args.txt"), "utf8").trim().split("\n"), ["build", `-PpaperLibs=${libs}`, "--no-daemon", "--console=plain", "-q"]);
  assert.ok(r.out.includes(`gradlew build (JDK 21.0.5: ${realpathSync(jdk)})`), r.out);
  assert.ok(r.out.includes(`JAVA_HOME=${old} — JDK 17.0.13, нужен 21+: берём JDK из PATH`), r.out);
  assert.ok(existsSync(tree.stamp), "рядом с jar — хеш исходников");
  assert.equal(run(tree, "--check").code, 0, "после сборки jar свежий");
  // нет JDK 21+: сборка не начинается, gradlew не зовётся
  rmSync(join(tree.plugin, "gradlew-java-home.txt"));
  const bad = runEnv(tree, { PATH: `${join(old, "bin")}:${tools}`, JAVA_HOME: old, HOME: tree.dir });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /build-plugin: нужен JDK 21\+/);
  assert.ok(!existsSync(join(tree.plugin, "gradlew-java-home.txt")), "gradlew не звали");
});

/** Дерево, где скрипт доходит до gradlew: библиотеки Paper и JDK поддельные; gradlew печатает n-й ответ из replies и пишет свои параметры. */
function treeWithGradlew(t, replies) {
  const tree = fakeTree();
  t.after(() => rmSync(tree.dir, { recursive: true, force: true }));
  const jdk = fakeJdk(tree.dir, "jdk-21", "21.0.5");
  mkdirSync(join(tree.dir, "server-pack/scripts"), { recursive: true });
  writeFileSync(join(tree.dir, "server-pack/scripts/fetch-paper.mjs"), `console.log(JSON.stringify({ libraries: ${JSON.stringify(tree.dir)} }));\n`);
  const answers = join(tree.dir, "answers");
  mkdirSync(answers);
  replies.forEach((text, i) => writeFileSync(join(answers, String(i + 1)), text));
  writeFileSync(
    join(tree.plugin, "gradlew"),
    `#!/bin/sh\necho "$*" >> gradlew-args.txt\nn=$(wc -l < gradlew-args.txt)\nif [ -f "${answers}/$n" ]; then cat "${answers}/$n" >&2; exit 1; fi\nprintf jar > build/libs/MaincraftBridge-9.9.1.jar\n`,
  );
  chmodSync(join(tree.plugin, "gradlew"), 0o755);
  const r = runEnv(tree, { PATH: process.env.PATH, JAVA_HOME: jdk, HOME: tree.dir, BUILD_PLUGIN_RETRY_PAUSES: "0 0 0" });
  return { ...r, calls: readFileSync(join(tree.plugin, "gradlew-args.txt"), "utf8").trim().split("\n") };
}

const NET = [
  "> Could not resolve org.junit:junit-bom:5.11.3.\n   > Could not GET 'https://repo.maven.apache.org/maven2/org/junit/junit-bom/5.11.3/junit-bom-5.11.3.pom'. Received status code 429 from server: Too Many Requests\n",
  "   > Could not GET 'https://repo.maven.apache.org/x.jar'.\n      > Read timed out\n",
  'Exception in thread "main" java.io.IOException: Server returned HTTP response code: 503 for URL: https://services.gradle.org/distributions/gradle-8.14.3-bin.zip\n',
];

test("сборка: 429 от Maven Central, тайм-аут, 5xx — повтор, уже с зеркалом; четвёртый сбой подряд — ошибка", { skip: !LINUX && "только Linux" }, (t) => {
  const ok = treeWithGradlew(t, NET);
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.equal(ok.calls.length, 4);
  assert.doesNotMatch(ok.calls[0], /mavenMirror/, "сначала — сам Central");
  for (const call of ok.calls.slice(1)) assert.match(call, / -PmavenMirror=https:\/\/maven-central\.storage-download\.googleapis\.com\/maven2\/$/);
  assert.match(ok.out, /status code 429[^]*сеть подвела — повтор через 0 с/, "причина видна в выводе");
  const down = treeWithGradlew(t, [...NET, NET[0], NET[0]]);
  assert.equal(down.code, 1);
  assert.equal(down.calls.length, 4);
  assert.match(down.err, /сборка Gradle не удалась/);
});

test("сборка: упавший тест, ошибка компиляции и отказ прокси (403) не повторяются", { skip: !LINUX && "только Linux" }, (t) => {
  for (const text of ["HubTest > resume() FAILED\n    org.opentest4j.AssertionFailedError: expected: <1> but was: <2>\n", "A.java:3: error: cannot find symbol\n", "> Could not GET 'https://repo.maven.apache.org/x.pom'. Received status code 403 from server: Forbidden\n"]) {
    const r = treeWithGradlew(t, [text]);
    assert.equal(r.code, 1, text);
    assert.equal(r.calls.length, 1, text);
    assert.ok(r.out.includes(text.trim()), "вывод Gradle — на экране");
  }
});
