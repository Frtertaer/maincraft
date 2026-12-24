// Самостоятельный вход для этапа Края: node src/end-run.js (окружение MC_HOST, MC_PORT, MC_USERNAME, MC_VERSION, LIVE_OUT).
import mineflayer from "mineflayer";
import fs from "node:fs";
import path from "node:path";
import { runEnd } from "./end-fight/fight.js";

process.env.END_DEBUG ??= "1"; // подробный журнал: по нему разбираем каждую смерть
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const bot = mineflayer.createBot({
  host: process.env.MC_HOST || "127.0.0.1",
  port: Number(process.env.MC_PORT || 25565),
  username: process.env.MC_USERNAME || "OpusBot",
  auth: "offline",
  version: process.env.MC_VERSION || false,
  viewDistance: "far",
});
let damageNames = null;
bot._client.on("registry_data", (p) => {
  if (/damage_type$/.test(p.id || "")) damageNames = p.entries.map((e) => String(e.key).replace("minecraft:", ""));
});
bot.on("error", (e) => log("ошибка сети", e.message));
bot.on("kicked", (r) => log("кик", JSON.stringify(r)));
bot.on("end", (r) => {
  log("связь закрыта", r);
  process.exit(3);
});
bot.once("spawn", async () => {
  await bot.waitForChunksToLoad().catch(() => {});
  if (!/end/.test(String(bot.game.dimension))) {
    log(`не в Краю: ${bot.game.dimension}`);
    process.exit(4);
  }
  bot.damageNames = damageNames;
  const r = await runEnd(bot, { log, exit: process.env.END_EXIT === "1", deadlineMs: Number(process.env.END_DEADLINE_MS || 40 * 60000) });
  log("итог", JSON.stringify(r));
  if (process.env.LIVE_OUT) fs.writeFileSync(path.join(process.env.LIVE_OUT, "end.json"), JSON.stringify(r, null, 1));
  setTimeout(() => {
    bot.removeAllListeners("end");
    bot.quit();
    process.exit(r.ok ? 0 : 2);
  }, r.ok ? 15000 : 500);
});
process.on("SIGINT", () => {
  bot.removeAllListeners("end");
  bot.quit();
  setTimeout(() => process.exit(0), 300);
});
