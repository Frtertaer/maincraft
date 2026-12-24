#!/usr/bin/env node
// Этап «стержни → портал в Край». Запуск на стенде:
//   node tools/live/run.mjs --stage stronghold --entry src/endgame/run.js --seeds 1,2
import mineflayer from "mineflayer";
import { Body, count } from "./body.js";
import { craftEyes } from "./eyes.js";
import { Traveller } from "./nav/travel.js";
import { stopMoving, tick } from "./nav/walk.js";
import { fillFrames } from "./frame.js";
import { locate, reachPortalRoom } from "./stronghold.js";

const env = process.env;
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

const bot = mineflayer.createBot({
  host: env.MC_HOST || "127.0.0.1",
  port: Number(env.MC_PORT || 25565),
  username: env.MC_USERNAME || "OpusBot",
  auth: "offline",
  version: env.MC_VERSION || false,
  checkTimeoutInterval: 60000,
});
bot.on("error", (e) => log(`[bot] ${e.message}`));
bot.on("kicked", (r) => log(`[bot] выгнали: ${JSON.stringify(r).slice(0, 200)}`));
bot.on("end", (r) => {
  log(`[bot] связь закрыта: ${r}`);
  process.exit(3);
});
bot.on("death", () => log(`[bot] смерть на ${bot.entity?.position?.floored()}`));
process.on("SIGINT", () => {
  bot.quit();
  setTimeout(() => process.exit(0), 200);
});
process.on("unhandledRejection", (e) => log(`[bot] сбой: ${e?.stack || e}`));

await new Promise((r) => bot.once("spawn", r));
await bot.waitForChunksToLoad().catch(() => {});
const body = new Body(bot, { log });
await body.wear();

const ctx = { bot, body, log };
const isDark = () => !body.day() && bot.entity.position.y > 50 && /overworld/.test(bot.game.dimension);
ctx.travel = new Traveller(bot, {
  log,
  guard: () => body.danger() || (isDark() ? "night" : null),
  handle: async (why) => {
    const p = bot.entity.position;
    if (why !== "eat") log(`[body] ${why} hp=${bot.health.toFixed(0)} food=${bot.food} на ${p.x | 0},${p.y | 0},${p.z | 0}: ${body.hostiles(12).slice(0, 4).map((h) => `${h.n} ${h.d.toFixed(1)}`).join(", ")}`);
    if (why === "eat") return void (await body.eat());
    if (why === "night") {
      if (bot.entity.isInWater) return void (await tick(bot, 1));
      return void (await body.bunker(ctx.travel.walker.hands));
    }
    if (why === "air" || why === "lava") {
      bot.setControlState("jump", true);
      bot.setControlState("forward", true);
      await tick(bot, 10);
      stopMoving(bot);
      return;
    }
    await body.fight();
    if (bot.health < 8 && bot.health > 0 && !bot.entity.isInWater) await body.bunker(ctx.travel.walker.hands, { until: () => bot.health >= 17 || !body.food(), maxMs: 90000 });
  },
  avoid: () => body.hostiles(24).map((h) => ({ x: h.e.position.x, y: h.e.position.y, z: h.e.position.z, r: h.creeper ? 6 : 3.5, cost: h.creeper ? 60 : 15 })),
});

setInterval(() => {
  const p = bot.entity?.position;
  if (p) log(`[pos] ${p.x.toFixed(0)},${p.y.toFixed(0)},${p.z.toFixed(0)} ${bot.game.dimension} hp=${bot.health?.toFixed(0)} food=${bot.food} t=${bot.time?.timeOfDay} глаз=${count(bot, "ender_eye")} жемчуг=${count(bot, "ender_pearl")} планов=${ctx.travel.stats.plans}`);
}, 15000).unref();

async function main() {
  log(`старт: этап ${env.LIVE_STAGE || "?"}, ${bot.game.dimension}, ${bot.entity.position.floored()}, версия ${bot.version}`);
  const mem = {};
  for (;;) {
    if (/end/.test(bot.game.dimension)) {
      log("я в Краю, этап пройден");
      return;
    }
    if (bot.health <= 0) {
      await tick(bot, 20);
      continue;
    }
    await craftEyes(bot, 15, log);
    if (!mem.est) {
      const r = await locate(ctx, mem);
      log(`[stronghold] расчёт: ${JSON.stringify(r)}`);
      if (!r.ok) {
        await tick(bot, 40);
        continue;
      }
    }
    const r = await reachPortalRoom(ctx, mem);
    if (!r.ok) {
      log(`[stronghold] не дошёл: ${r.reason}`);
      if (r.reason === "no-room") {
        mem.est = null;
        mem.rays = [];
      }
      await tick(bot, 40);
      continue;
    }
    const f = await fillFrames(ctx);
    log(`[frame] ${JSON.stringify(f)}`);
    if (!f.ok) await tick(bot, 40);
  }
}
await main();
