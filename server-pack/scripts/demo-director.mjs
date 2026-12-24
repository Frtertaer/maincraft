#!/usr/bin/env node
/**
 * Демо ИИ-Директора одной командой (M10): изолированный Paper 1.21.1 + плагин + show-сервис с Директором и подписями
 * над мобами (дебаг-метки: вид · действие · контрмера · ★ немезида) + бот-стример. Обёртка: scripts/demo-director.sh.
 *
 *   node server-pack/scripts/demo-director.mjs --accept-eula [--seed 20261212] [--scene forest|cave|water]
 *        [--mobs 0] [--no-bot] [--streamer <ник>] [--mc-port N] [--http-port N] [--duration <с>] [--no-labels] [--lines]
 *        [--keep]
 *
 * --accept-eula обязателен (https://aka.ms/MinecraftEULA). Сервер изолирован: временный каталог, 127.0.0.1, порты
 * случайные или заданные (25565 — боевой сервер владельца — запрещён), offline-mode, случайный секрет моста.
 * --mobs 0 (по умолчанию) — Директор сам решает, сколько и кого звать (разведка → давление → охота); --mobs N —
 * стресс: держать N мобов. Без --no-bot стример — бессмертный бот Mineflayer, который рубит мобов мечом; с --no-bot
 * стримера играет человек: зайдите клиентом Java 1.21.1 на 127.0.0.1:<порт> под ником --streamer (по умолчанию ник
 * бота). Остальные зашедшие становятся зрителями (spectator) и видят подписи над мобами.
 * Печатает адрес сервера, ссылку оверлея для OBS (с токеном роли overlay) и раз в 5 с — строку состояния; с --lines —
 * ещё и каждую реплику моба (имя, вид, источник: llm или fallback). В конце — последние реплики.
 * Ctrl+C (или --duration) — CLEAN RUN (мобы Директора убраны), остановка сервера, каталог удаляется (если не --keep).
 * Реплики мобов (Система A) без LLM — детерминированные. С LLM — те же переменные, что у show-сервиса:
 * CE_LLM_PROVIDER (anthropic|openai|ollama), CE_LLM_BASE_URL, CE_LLM_MODEL, ключ в переменной из CE_LLM_KEY_ENV
 * (по умолчанию OPUS_API_KEY или OPENAI_API_KEY), SHOW_LLM_TIMEOUT_MS, SHOW_LLM_DEADLINE_MS. Ключ не печатается.
 */
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { paperBuild, pluginJar, until, sleep, BOT } from "./paper-it.mjs";
import { bootServer, placeStreamer, streamerBot, streamerFights, startDirectorService, botSees, pluginStats } from "./director-stress.mjs";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { percentile } from "../../modules/core/src/stats.js";

const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;

/** LLM для реплик из окружения — те же имена, что у show-сервиса; ключ передаётся сервису в памяти. */
export function llmEnv(env = process.env) {
  const out = {};
  for (const k of ["CE_LLM_PROVIDER", "CE_LLM_BASE_URL", "CE_LLM_MODEL", "CE_LLM_KEY_ENV", "SHOW_LLM_TIMEOUT_MS", "SHOW_LLM_DEADLINE_MS"]) if (env[k]) out[k] = env[k];
  const provider = out.CE_LLM_PROVIDER;
  if (provider && provider !== "none") {
    const keyEnv = out.CE_LLM_KEY_ENV ?? (provider === "openai" ? "OPENAI_API_KEY" : "OPUS_API_KEY");
    if (env[keyEnv]) out[keyEnv] = env[keyEnv];
  }
  return out;
}

const st0 = (svc) => svc.service.director.status();
const sayer = (d) => `${d.name ?? "моб"} (${d.type ?? "?"}, ${d.source === "llm" ? "LLM" : d.source === "fallback" ? "фолбэк" : d.source})`;

async function main() {
  const args = process.argv.slice(2);
  const opt = (n, d = null) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : d;
  };
  if (!args.includes("--accept-eula")) {
    console.error("Демо запускает сервер Minecraft: нужен флаг --accept-eula (согласие с https://aka.ms/MinecraftEULA).");
    return 2;
  }
  const seed = Number(opt("seed", "20261212"));
  const scene = opt("scene", "forest");
  const mobs = Number(opt("mobs", "0"));
  const withBot = !args.includes("--no-bot");
  const streamer = opt("streamer", BOT);
  const duration = opt("duration") ? Number(opt("duration")) : null;
  const labels = !args.includes("--no-labels");
  const keep = args.includes("--keep");
  const showLines = args.includes("--lines");
  const mcPortOpt = opt("mc-port") ? Number(opt("mc-port")) : null;
  const httpPort = Number(opt("http-port", "0"));
  if (!["forest", "cave", "water"].includes(scene)) throw new Error("--scene: forest, cave или water");
  if (!NAME_RE.test(streamer)) throw new Error("--streamer: ник Minecraft (3–16 символов: латиница, цифры, _)");
  if (!Number.isInteger(mobs) || mobs < 0 || mobs > 30) throw new Error("--mobs: 0–30");
  for (const p of [mcPortOpt, httpPort]) if (p === 25565) throw new Error("порт 25565 — боевой сервер владельца: демо его не трогает");

  const paper = await paperBuild();
  const plugin = pluginJar();
  const ctx = { seed, telemetry: [], obs: { spawns: [], gone: [], chat: [], kills: 0, deaths: 0 } };
  let svc = null;
  let tool = null;
  let stopFight = () => {};
  let stopping = false;
  let ok = false;
  const t0 = Date.now();
  const stop = async (why) => {
    if (stopping) return;
    stopping = true;
    console.log(`\nостановка (${why})…`);
    stopFight();
    try {
      if (svc) {
        const r = await svc.app.control("control.mode", { mode: "clean" });
        const gone = await until(() => ctx.telemetry.at(-1)?.d.director === 0, 5000, 100);
        console.log(`CLEAN RUN: ${r.ok ? "включён" : `отказ ${r.reason}`}, мобов Директора ${gone ? "нет" : ctx.telemetry.at(-1)?.d.director}`);
        await svc.close();
      }
    } catch (e) {
      console.log(`сервис: ${e.message}`);
    }
    tool?.stop();
    try {
      ctx.bot?.quit();
    } catch {
      // бот уже отключён — выходим дальше
    }
    if (ctx.server) await ctx.server.stop();
    if (ctx.dir && !keep) rmSync(ctx.dir, { recursive: true, force: true });
    else if (ctx.dir) console.log(`каталог сервера сохранён: ${ctx.dir}`);
  };
  process.once("SIGINT", () => stop("Ctrl+C").then(() => process.exit(ok ? 0 : 1)));
  process.once("SIGTERM", () => stop("SIGTERM").then(() => process.exit(ok ? 0 : 1)));
  process.on("exit", () => {
    if (ctx.server?.proc && !ctx.server.exit) ctx.server.proc.kill("SIGKILL");
  });

  try {
    console.log("запуск изолированного Paper (первый раз мир генерируется 1–3 минуты)…");
    Object.assign(ctx, await bootServer({ seed, paper, plugin, motd: "maincraft director demo", log: console.log, ...(mcPortOpt ? { mcPort: mcPortOpt } : {}) }));
    if (streamer !== BOT) ctx.server.command(`bridge streamer ${streamer}`);
    const exp = Math.floor(Date.now() / 1000) + 24 * 3600;
    tool = new BridgeClient({
      url: ctx.url,
      token: issueToken(ctx.secret, { role: "tool", exp, sub: "director-demo" }),
      role: "tool",
      onMessage: (m) => {
        if (m.t === "telemetry.server") {
          ctx.telemetry.push({ at: Date.now(), tick: m.tick, ts: m.ts, d: m.d });
          if (ctx.telemetry.length > 600) ctx.telemetry.splice(0, 300);
        }
      },
    });
    tool.start();
    // зашедшие не-стримеры — зрители: им видно подписи, мир они не трогают
    let scanned = 0;
    const spectate = setInterval(() => {
      for (; scanned < ctx.server.lines.length; scanned++) {
        const m = /: (\w{3,16}) joined the game/.exec(ctx.server.lines[scanned].line);
        if (m && m[1] !== streamer) {
          ctx.server.command(`gamemode spectator ${m[1]}`);
          ctx.server.command(`tp ${m[1]} ${streamer}`);
        }
      }
    }, 500);
    if (withBot) {
      ctx.bot = await streamerBot(ctx, ctx.obs);
      console.log(`бот-стример ${BOT} на сервере; ищу сцену «${scene}»…`);
      const place = await placeStreamer(ctx, scene, console.log);
      ctx.server.command("kill @e[type=!minecraft:player]");
      console.log(`сцена: ${place.biome} (${place.x}, ${place.y}, ${place.z}), площадь пола ${place.area}`);
    } else {
      console.log(`\nзайдите на 127.0.0.1:${ctx.mcPort} (Java 1.21.1, offline) под ником ${streamer} — это стример; жду…`);
      await until(() => ctx.server.lines.some((l) => new RegExp(`: ${streamer} joined the game`).test(l.line)), 24 * 3600_000, 500);
      for (const c of [`effect give ${streamer} minecraft:resistance infinite 4 true`, `effect give ${streamer} minecraft:saturation infinite 0 true`]) ctx.server.command(c);
    }

    const apiSecretNote = randomBytes(4).toString("hex"); // метка запуска в логах сервиса (не секрет)
    svc = await startDirectorService(ctx, { seedLabel: `demo-${seed}-${apiSecretNote}`, mobs, labels, httpPort, extraEnv: llmEnv(), onLine: showLines ? (d) => console.log(`  > ${sayer(d)}: «${d.line}»`) : null });
    const llm = svc.service.director.cfg.llm;
    const sw = await svc.app.control("control.mode", { mode: "show" });
    if (!sw.ok) throw new Error(`SHOW MODE: ${sw.reason}`);
    if (withBot) {
      const fight = { attacks: 0, attackErrors: 0 };
      stopFight = streamerFights(ctx.bot, fight);
    }
    const base = svc.service.httpUrl;
    console.log("\n================ ИИ-Директор: SHOW MODE ================");
    console.log(`сервер Minecraft:  127.0.0.1:${ctx.mcPort}  (Java 1.21.1, offline-mode; зашедшие — зрители)`);
    console.log(`оверлей для OBS:   ${base}/overlay?token=${svc.tokens.overlay}`);
    console.log(`состояние (REST):  curl -H "Authorization: Bearer <токен>" ${base}/api/v1/state`);
    console.log(`подписи над мобами: ${labels ? "вид · действие · контрмера · ★ немезида" : "выключены"}; Директор: ${mobs ? `стресс, ${mobs} мобов` : "сам решает темп"}`);
    console.log(`реплики мобов:     ${llm?.ready() ? `LLM ${llm.provider} · ${llm.model}, дедлайн ${svc.service.director.cfg.llmDeadlineMs} мс, потом фолбэк` : "детерминированные (LLM не задан: CE_LLM_PROVIDER)"}`);
    console.log("Ctrl+C — CLEAN RUN и остановка\n");

    let lastLines = 0;
    let everAlive = 0;
    const deadline = duration ? Date.now() + duration * 1000 : Infinity;
    while (!stopping && Date.now() < deadline) {
      await sleep(5000);
      const tel = ctx.telemetry.filter((x) => x.at > Date.now() - 5500);
      const ms = tel.flatMap((x) => x.d.msptLast ?? []);
      const a = tel[0];
      const b = tel.at(-1);
      const tps = a && b && b.ts > a.ts ? ((b.tick - a.tick) / (b.ts - a.ts)) * 1000 : null;
      const st = svc.service.director.status();
      const d = st.director;
      everAlive = Math.max(everAlive, b?.d.director ?? 0);
      const newLines = svc.seen.lines - lastLines;
      lastLines = svc.seen.lines;
      const llmNote = llm?.ready() ? ` (LLM всего ${svc.seen.llmLines})` : "";
      console.log(
        `[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} с] TPS ${tps?.toFixed(1) ?? "—"} | MSPT p99 ${ms.length ? percentile(ms, 99).toFixed(1) : "—"} мс | ` +
          `мобов ${b?.d.director ?? "—"}${ctx.bot ? ` (бот видит ${botSees(ctx.bot)})` : ""} | фаза ${d?.phase ?? "—"}, угроза ${d?.menace ?? "—"} | ` +
          `отрядов ${d?.squads ?? 0} | реплик +${newLines}${llmNote} | шаг Директора p99 ${st.loopMs?.p99 ?? "—"} мс${ctx.bot ? ` | убито ботом ${ctx.obs.kills}` : ""}`,
      );
    }
    clearInterval(spectate);
    const ps = await pluginStats(ctx.server);
    ok = svc.service.director.counts.activations >= 1 && everAlive >= 1 && (ps?.director?.errors ?? 0) === 0 && svc.service.director.counts.errors === 0;
    const eng = st0(svc).engine;
    console.log(
      `итог: Директор ${ok ? "работал" : "НЕ отработал"} — мобов было до ${everAlive}, кадров ${svc.service.director.counts.frames}, ` +
        `реплик ${svc.seen.lines} (LLM ${svc.seen.llmLines}, фолбэк ${svc.seen.fallbackLines}${eng ? `; запросов LLM ${eng.llmRequests}, опоздали ${eng.llmLate}` : ""}), ошибок плагина ${ps?.director?.errors ?? "?"}`,
    );
    if (!showLines && svc.seen.recent.length) {
      console.log("последние реплики:");
      for (const d of svc.seen.recent.slice(-6)) console.log(`  > ${sayer(d)}: «${d.line}»`);
    }
  } catch (e) {
    console.error(`демо: ${e?.stack ?? e}`);
    ok = false;
  }
  await stop(duration ? `прошло ${duration} с` : "конец");
  return ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
