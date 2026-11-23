// Live moldRayPour test: join, receive a lava bucket via op command,
// pour into a target cell 2m away at foot level, verify lava lands.
// The world spawn cell is a verified standable air cell.
import mineflayer from "mineflayer";
import { moldRayPour } from "../src/progression.js";

const bot = mineflayer.createBot({
  host: "127.0.0.1",
  port: 25565,
  username: "PourTester",
  auth: "offline",
  version: "1.21.1",
});
const log = (m) => console.log("[test]", m);

bot.once("spawn", async () => {
  try {
    const me = bot.entity.position.floored();
    log(`spawned at ${me.x},${me.y},${me.z}`);
    // ask the server (we're not op) — use OpGiver instead: just wait for the
    // bucket to be given externally; the harness passes it via chat cmd
    log("waiting for lava_bucket (give via OpGiver)");
    const t0 = Date.now();
    while (!bot.inventory.items().some((i) => i.name === "lava_bucket") && Date.now() - t0 < 60000) {
      await new Promise((r) => setTimeout(r, 500));
    }
    const lb = bot.inventory.items().find((i) => i.name === "lava_bucket");
    if (!lb) {
      log("FAIL: no lava_bucket received");
      process.exit(1);
    }
    log("got lava_bucket");
    // target cell: 2 blocks north at foot level — must be open air; verify first
    await new Promise((r) => setTimeout(r, 1500));
    const C = me.offset(0, 0, -2);
    const cb = bot.blockAt(C);
    log(`target ${C.x},${C.y},${C.z} is ${cb?.name}`);
    // neighborhood dump — is the client's chunk data even here?
    const dump = [];
    for (const [dx, dy, dz] of [[0, -1, 0], [0, 0, -1], [0, -1, -1], [0, -1, -2], [0, 0, 0]]) {
      const b = bot.blockAt(me.offset(dx, dy, dz));
      dump.push(`${dx},${dy},${dz}:${b?.name ?? "null"}`);
    }
    log(`nb ${dump.join(" | ")}`);
    const r = await moldRayPour(bot, C, "lava_bucket");
    log(`moldRayPour -> ${JSON.stringify(r)}`);
    await new Promise((r2) => setTimeout(r2, 1200));
    const after = bot.blockAt(C);
    log(`cell after: ${after?.name}`);
    log(after?.name === "lava" ? "PASS: lava poured" : "CHECK: lava not in cell");
    process.exit(after?.name === "lava" ? 0 : 2);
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
}, 90000);
