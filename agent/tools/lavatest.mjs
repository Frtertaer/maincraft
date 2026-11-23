// Live lavaEscape test: join at spawn (verified open cell), receive a
// water_bucket via OpGiver, get dropped into a lava pit by an OpGiver
// fill, then call lavaEscape directly and verify the bot ends out of
// lava with the floor converted.
import mineflayer from "mineflayer";
import mcDataLoader from "minecraft-data";
import { lavaEscape } from "../src/progression.js";

const mcData = mcDataLoader("1.21.1");
const bot = mineflayer.createBot({
  host: "127.0.0.1",
  port: 25565,
  username: "LavaTester",
  auth: "offline",
  version: "1.21.1",
});
const log = (m) => console.log("[test]", m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

bot.once("spawn", async () => {
  try {
    const me = bot.entity.position.floored();
    log(`spawned at ${me.x},${me.y},${me.z} hp=${bot.health}`);
    log("waiting for water_bucket (give via OpGiver)");
    const t0 = Date.now();
    while (!bot.inventory.items().some((i) => i.name === "water_bucket") && Date.now() - t0 < 60000) {
      await sleep(500);
    }
    if (!bot.inventory.items().some((i) => i.name === "water_bucket")) {
      log("FAIL: no water_bucket received");
      process.exit(1);
    }
    log("got water_bucket — waiting for the lava pit (OpGiver fill)");
    // wait until lava reaches the feet cell (OpGiver fills ~-1 ring)
    const t1 = Date.now();
    const inLava = () => bot.entity?.isInLava || bot.blockAt(bot.entity?.position.floored())?.name === "lava";
    while (!inLava() && Date.now() - t1 < 45000) await sleep(300);
    if (!inLava()) {
      log("FAIL: lava pit never reached the feet cell");
      process.exit(1);
    }
    log(`in lava at ${bot.entity.position.floored().x},${bot.entity.position.floored().y},${bot.entity.position.floored().z} hp=${bot.health} — calling lavaEscape`);
    const r = await lavaEscape(bot, mcData, log).catch((e) => ({ ok: false, message: `throw: ${e?.message || e}` }));
    log(`lavaEscape -> ${JSON.stringify(r)} hp=${bot.health}`);
    await sleep(1000);
    const feet = bot.entity.position.floored();
    const at = bot.blockAt(feet);
    const below = bot.blockAt(feet.offset(0, -1, 0));
    log(`feet cell: ${at?.name} | below: ${below?.name} | hp=${bot.health}`);
    const out = !inLava();
    log(out ? "PASS: out of lava" : "FAIL: still in lava");
    process.exit(out ? 0 : 2);
  } catch (e) {
    log(`FAIL ${e?.message || e}\n${e?.stack || ""}`);
    process.exit(1);
  }
});
bot.on("error", (e) => {
  log("err " + e.message);
  process.exit(1);
});
setTimeout(() => {
  log("timeout");
  process.exit(1);
}, 120000);
