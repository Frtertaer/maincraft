#!/usr/bin/env node
/**
 * Проверка донатов show-сервиса одной командой (M11): подписанный вебхук, донат эмулятора, поток тестовых донатов,
 * подпись для настройки посредника. Деньги не нужны; секреты — только из окружения или файла --env (как у сервиса),
 * в вывод не попадают.
 *
 *   node scripts/donation-emulator.mjs webhook  --url http://127.0.0.1:8790 --user Вася --amount 100 --message "!насмешка привет"
 *   node scripts/donation-emulator.mjs webhook  --url … --preset boosty --type subscription --user Оля --amount 300
 *   node scripts/donation-emulator.mjs emulate  --url … --user Тест --amount 600 --message "!немезида Гриша"
 *   node scripts/donation-emulator.mjs burst    --url … --count 10 --interval-ms 700 [--seed 1]   (интервал ≥ 500 мс)
 *   node scripts/donation-emulator.mjs sign     --body '{"id":"d-1","user":"Вася","amount":100}'
 *
 *   --env <файл>   .env сервиса: SHOW_DONATIONS_WEBHOOK_SECRET (webhook, sign), SHOW_API_SECRET (emulate, burst)
 *   --id <id>      id доната (по умолчанию уникальный); повтор того же id сервис не считает второй раз
 *   --currency RUB | USD | EUR | … , --json — ответ сервиса как есть
 *
 * webhook — POST /api/v1/donations/webhook[/boosty] с заголовком X-Maincraft-Signature: t=<unix>,v1=<HMAC-SHA256>
 * (docs/WEB_API.md, «Донаты»); emulate и burst — POST /api/v1/donations/emulate с токеном роли app (сервис с
 * SHOW_DONATIONS_EMULATOR=1). В CLEAN RUN донат виден на оверлее и не трогает игру. Код выхода 0 — сервис принял.
 */
import { loadEnv, EnvError } from "../modules/show-service/src/env.js";
import { issueToken } from "../modules/bridge/src/token.js";
import { signWebhook, sendWebhook, emulatedId, SIGNATURE_HEADER } from "../modules/donations/src/index.js";
import { SIM_COMMANDS } from "../modules/chaos-director/src/sim.js";

/** Команды для burst: как у симулятора стрима, без голосования (у очереди сервиса его нет). */
const COMMANDS = SIM_COMMANDS.map(([c]) => c).filter((c) => c !== "!голосование");

const USAGE = "использование: node scripts/donation-emulator.mjs webhook|emulate|burst|sign [--url http://127.0.0.1:8790] [--env файл] … (подробно — в начале файла)";

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) throw new Error(`лишний аргумент: ${a}`);
    const k = a.slice(2);
    if (k === "json") o.json = true;
    else if (i + 1 < rest.length) o[k] = rest[++i];
    else throw new Error(`нет значения у --${k}`);
  }
  return { cmd, o };
}

/** Детерминированный ГПСЧ (mulberry32) — поток burst повторяется при том же --seed. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function need(env, name, why) {
  const v = env[name];
  if (!v) throw new Error(`нужен ${name} (${why}): в окружении или в файле --env`);
  return v;
}

function donation(o) {
  const amount = Number(o.amount ?? 100);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("--amount: число больше 0");
  return {
    id: o.id ?? emulatedId("cli"),
    type: o.type ?? "donation",
    user: o.user ?? "Зритель",
    amount,
    currency: o.currency ?? "RUB",
    message: o.message ?? "",
  };
}

/** POST /donations/emulate; на 429 (сервис пускает от одного токена 2 запроса в секунду) — один повтор через 600 мс. */
async function emulate(url, token, body, retry = true) {
  const r = await fetch(`${url}/api/v1/donations/emulate`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (r.status === 429 && retry) {
    await r.body?.cancel();
    await new Promise((res) => setTimeout(res, 600));
    return emulate(url, token, body, false);
  }
  return { status: r.status, body: await r.json().catch(() => null) };
}

function report(r, json) {
  if (json) console.log(JSON.stringify(r.body));
  else if (r.status === 200) console.log(`принято ${r.body.accepted}, повторов ${r.body.duplicates}, ошибок ${r.body.invalid}${r.body.ids ? ` — ${r.body.ids.join(", ")}` : ""}`);
  else console.log(`HTTP ${r.status}: ${r.body?.reason ?? "без ответа"}${r.body?.errors?.length ? ` ${JSON.stringify(r.body.errors)}` : ""}`);
  return r.status === 200 && r.body?.accepted >= 1;
}

async function main() {
  const { cmd, o } = parseArgs(process.argv.slice(2));
  if (!["webhook", "emulate", "burst", "sign"].includes(cmd)) throw new Error(USAGE);
  const env = loadEnv(o.env ?? null);
  const url = String(o.url ?? `http://127.0.0.1:${env.SHOW_HTTP_PORT || 8790}`).replace(/\/+$/, "");
  if (cmd === "sign") {
    const body = o.body ?? JSON.stringify(donation(o));
    console.log(`${SIGNATURE_HEADER}: ${signWebhook(need(env, "SHOW_DONATIONS_WEBHOOK_SECRET", "секрет вебхука"), body, o.ts ? Number(o.ts) : undefined)}`);
    console.log(body);
    return true;
  }
  if (cmd === "webhook") {
    const preset = o.preset ?? "generic";
    if (preset !== "generic" && preset !== "boosty") throw new Error("--preset: generic или boosty");
    const hook = `${url}/api/v1/donations/webhook${preset === "boosty" ? "/boosty" : ""}`;
    return report(await sendWebhook(hook, need(env, "SHOW_DONATIONS_WEBHOOK_SECRET", "секрет вебхука"), donation(o)), o.json);
  }
  const exp = Math.floor(Date.now() / 1000) + 600;
  const token = issueToken(need(env, "SHOW_API_SECRET", "токен роли app для эмулятора"), { role: "app", exp, sub: "donation-emulator" });
  if (cmd === "emulate") return report(await emulate(url, token, donation(o)), o.json);
  // burst: поток тестовых донатов — команды как у симулятора стрима, суммы от 30 до 700 ₽
  const count = Math.max(1, Math.min(200, Number(o.count ?? 10)));
  const gap = Math.max(500, Number(o["interval-ms"] ?? 700)); // не чаще 2 в секунду — предел REST сервиса
  const r = rng(Number(o.seed ?? Date.now()));
  const users = ["Вася", "Оля", "Дима", "Петя", "Лена", "Гоша", "Аня", "Миша"];
  let ok = 0;
  for (let i = 0; i < count; i++) {
    const cmdText = r() < 0.6 ? COMMANDS[Math.floor(r() * COMMANDS.length)] : "спасибо за стрим";
    const d = { user: users[Math.floor(r() * users.length)], amount: Math.round(30 + r() * 670), message: cmdText };
    const res = await emulate(url, token, d);
    console.log(`${i + 1}/${count} ${d.user} ${d.amount} ₽ «${d.message}» → ${res.status === 200 ? "принят" : `HTTP ${res.status} ${res.body?.reason ?? ""}`}`);
    if (res.status === 200) ok++;
    if (i + 1 < count) await new Promise((res2) => setTimeout(res2, gap));
  }
  console.log(`принято ${ok} из ${count}`);
  return ok === count;
}

main().then(
  (ok) => {
    process.exitCode = ok ? 0 : 1;
  },
  (e) => {
    console.error(e instanceof EnvError ? e.message : (e?.message ?? String(e)));
    process.exitCode = 2;
  },
);
