// Командная строка show-сервиса на Rust против scripts/show-service.mjs и scripts/bridge-token.mjs: одни параметры и
// окружение — тот же код выхода, те же токены и те же причины отказа.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SHOW_BIN, skipShow as skip } from "../rust-parity/binary.mjs";
import { verifyToken } from "../../modules/bridge/src/token.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SECRET = "cli-parity-secret-0123456789-abcdefghijklmnop"; // только для тестов
const ENV = { PATH: process.env.PATH, HOME: process.env.HOME };

function run(cmd, args, env) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 20_000, env: { ...ENV, ...env } });
  assert.equal(r.signal, null, `${cmd} ${args.join(" ")}: завис\n${r.stdout}${r.stderr}`);
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Подсказка, чем создать секрет, у каждой реализации своя. */
const common = (text) => text.replaceAll("node scripts/bridge-token.mjs --gen-secret", "maincraft-show gen-secret").replace("(новый: --gen-secret)", "(новый: maincraft-show gen-secret)");

const DAY = 86_400;
const NOW = () => Math.floor(Date.now() / 1000);

test("токены: те же роли, сроки, номера и отказы", { skip }, () => {
  const show = { SHOW_API_SECRET: SECRET };
  const bridge = { MAINCRAFT_BRIDGE_SECRET: SECRET };
  const api = ["--secret-env", "SHOW_API_SECRET"];
  for (const [args, env] of [
    [[], bridge],
    [[], {}],
    [[], { MAINCRAFT_BRIDGE_SECRET: "" }],
    [[], { MAINCRAFT_BRIDGE_SECRET: "короткий" }],
    [["--role", "app", "--ttl", "1h", "--sub", "сайт «пример» 🎮"], bridge],
    [["--role=operator", "--ttl=1440m"], bridge],
    [["--role", "king"], bridge],
    [["--role", "moderator", "--ttl", "86400s", "--jti", "mod-0001"], bridge],
    [["--role", "tool", "--ttl", "0s"], bridge],
    [["--ttl", "25h"], bridge],
    [["--ttl", "2d", "--role", "app", ...api], show],
    [["--ttl", "90d", ...api], show],
    [["--ttl", "91d", ...api], show],
    [["--ttl", "30d", "--jti", "obs-main-0001", ...api], show],
    [["--ttl", "30d", ...api], { ...show, SHOW_OVERLAY_TOKEN_MAX_DAYS: "7" }],
    [["--ttl", "5d", ...api], { ...show, SHOW_OVERLAY_TOKEN_MAX_DAYS: " 7 " }],
    [["--ttl", "5d", ...api], { ...show, SHOW_OVERLAY_TOKEN_MAX_DAYS: "0" }],
    [["--ttl", "5d", ...api], { ...show, SHOW_OVERLAY_TOKEN_MAX_DAYS: "367" }],
    [["--ttl", "5d", ...api], { ...show, SHOW_OVERLAY_TOKEN_MAX_DAYS: "1.5" }],
    [["--ttl", "5d", ...api], { ...show, SHOW_OVERLAY_TOKEN_MAX_DAYS: "много" }],
    [["--jti", "short"], bridge],
    [["--jti", "с-кириллицей"], bridge],
    [["--ttl", "12"], bridge],
    [["--ttl", "-1h"], bridge],
    [["--ttl", "1w"], bridge],
    [["--secret-env", "show_api_secret"], show],
    [["--secret-env", "1A"], show],
    [["--secret-env", ""], show],
    [["--overlay-url", "http://127.0.0.1:8790"], bridge],
    [["--overlay-url", "https://show.example.com/x/y?z=1#w"], bridge],
    [["--overlay-url", ""], bridge],
    [["--rol", "app"], bridge],
    [["--role"], bridge],
    [["--role", "--ttl", "1h"], bridge],
    [["app"], bridge],
    [["-x"], bridge],
  ]) {
    const what = `${args.join(" ")} ${JSON.stringify(env)}`;
    const js = run(process.execPath, [join(ROOT, "scripts/bridge-token.mjs"), ...args], env);
    const rs = run(SHOW_BIN, ["token", ...args], env);
    assert.equal(rs.code, js.code, `${what}\n${js.err}${rs.err}`);
    if (js.code !== 0) {
      assert.deepEqual([rs.out, common(rs.err)], [js.out, common(js.err)], what);
      continue;
    }
    // время выпуска и случайный номер — свои у каждого, остальное совпадает; подпись проверяет реализация на Node
    const secret = Object.values(env)[0];
    const seen = [js, rs].map(({ out, err }) => {
      const line = out.trimEnd();
      const token = line.replace(/^.*[?]token=/, "");
      const a = verifyToken(secret, token, NOW(), { longTtlSec: 366 * DAY });
      assert.ok(a.ok || a.reason === "expired", `${what}: ${JSON.stringify(a)}`);
      const { exp, jti, ...claims } = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
      const auto = /^obs-[A-Za-z0-9_-]{12}$/.test(jti ?? "") ? "obs-<случайный>" : jti;
      return { url: line.replace(token, "<токен>"), exp, claims, jti: auto, err: jti ? err.replaceAll(jti, auto) : err };
    });
    assert.ok(Math.abs(seen[0].exp - seen[1].exp) <= 5, what);
    for (const s of seen) delete s.exp;
    assert.deepEqual(seen[1], seen[0], what);
  }
});

test("запуск сервиса: ошибки параметров, настроек, файлов и порта — код 2 и та же причина", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "show-cli-"));
  const busy = createServer().listen(0, "127.0.0.1");
  await once(busy, "listening");
  const port = String(busy.address().port);
  try {
    const good = join(dir, "good.env");
    const lines = [`SHOW_API_SECRET=${SECRET}`, "SHOW_BRIDGE_URL=ws://127.0.0.1:9/bridge", `MAINCRAFT_BRIDGE_SECRET=${SECRET.toUpperCase()}`];
    writeFileSync(good, lines.join("\n"));
    const broken = join(dir, "broken.env");
    writeFileSync(broken, `${lines[0]}\nэто не настройка\n`);
    const both = (args, env = {}) => {
      const js = run(process.execPath, [join(ROOT, "scripts/show-service.mjs"), ...args], env);
      const rs = run(SHOW_BIN, args, env);
      const what = `${args.join(" ")}: ${js.err}${rs.err}`;
      assert.equal(js.code, 2, what);
      assert.deepEqual([rs.code, rs.out, common(rs.err)], [2, js.out, common(js.err)], what);
      return rs.err;
    };
    assert.match(both([]), /show-сервис не запущен: SHOW_API_SECRET/);
    both(["--bogus"]);
    both(["--port"]);
    both(["--env", "--port", "8790"]);
    both(["show.env"]);
    assert.match(both(["--env", join(dir, "нет такого.env")]), /ENOENT: no such file or directory, open '/);
    assert.match(both(["--env", broken]), /строка 2/);
    both(["--env", good, "--port", "70000"]);
    both(["--env", good, "--port", "восемь"]);
    both(["--env", good], { SHOW_BRIDGE_URL: "http://127.0.0.1/bridge" }); // окружение сильнее файла
    assert.match(both(["--env", good, "--port", port]), new RegExp(`EADDRINUSE: address already in use 127\\.0\\.0\\.1:${port}`));
    if (process.getuid?.() !== 0) assert.match(both(["--env", good, "--port", "1"]), /EACCES: permission denied 127\.0\.0\.1:1/);
    // состояние донатов, которое нельзя прочитать: шоу с забытым стоп-листом или журналом не начинается
    const list = join(dir, "blocklist.json");
    const folder = join(dir, "каталог");
    mkdirSync(folder);
    const donations = (env) => both(["--env", good, "--port", "0"], { SHOW_DONATIONS: "1", ...env });
    writeFileSync(list, "[");
    assert.match(donations({ SHOW_MODERATION_BLOCKLIST_FILE: list }), /стоп-лист \S+: не JSON/);
    writeFileSync(list, "{}");
    assert.match(donations({ SHOW_MODERATION_BLOCKLIST_FILE: list }), /стоп-лист \S+: нужен JSON-массив/);
    assert.match(donations({ SHOW_MODERATION_BLOCKLIST_FILE: folder }), /стоп-лист \S+: EISDIR/);
    assert.match(donations({ SHOW_DONATIONS_LEDGER_FILE: folder }), /журнал донатов \S+: EISDIR/);
  } finally {
    busy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("maincraft-show: справка и версия без настроек, секрет — 48 случайных байт", { skip }, () => {
  const help = run(SHOW_BIN, ["--help"]);
  assert.deepEqual([help.code, help.err], [0, ""]);
  assert.equal(run(SHOW_BIN, ["serve", "-h"]).out, help.out);
  for (const p of ["--env", "--host", "--port", "SHOW_API_SECRET", "SHOW_BRIDGE_URL", "docs/WEB_API.md", "maincraft-show token"]) assert.ok(help.out.includes(p), `в справке нет ${p}`);
  const token = run(SHOW_BIN, ["token", "--help"], { MAINCRAFT_BRIDGE_SECRET: SECRET });
  assert.equal(token.code, 0);
  assert.ok(!token.out.includes(SECRET) && !/^eyJ/m.test(token.out), "по --help токен не выпускается");
  assert.match(run(SHOW_BIN, ["--version"]).out, /^maincraft-show \d+\.\d+\.\d+\n$/);
  const [a, b] = [run(SHOW_BIN, ["gen-secret"]).out, run(SHOW_BIN, ["gen-secret"]).out];
  assert.match(a, /^[A-Za-z0-9_-]{64}\n$/);
  assert.notEqual(a, b);
});
