import mineflayer from "mineflayer";
import { Vec3 } from "vec3";
const bot = mineflayer.createBot({ host: "127.0.0.1", port: 25565, username: "PoolProbe", version: "1.21.1" });
bot.once("spawn", async () => {
  bot.chat("/gamemode spectator PoolProbe");
  await new Promise((r) => setTimeout(r, 1200));
  bot.chat("/execute in minecraft:the_nether run tp PoolProbe 33 110 10");
  await new Promise((r) => setTimeout(r, 5000));
  console.log("probe at", bot.entity.position.floored().toString());
  for (const y of [103, 104, 105]) {
    for (const z of [8, 9, 10, 11, 12]) {
      let row = "";
      for (let x = 24; x <= 42; x++) {
        const b = bot.blockAt(new Vec3(x, y, z));
        const n = b ? b.name : "?";
        row += n === "air" || n === "cave_air" ? "." : /nether_brick|spawner|fence/.test(n) ? "F" : /^(lava|flowing_lava|fire)/.test(n) ? "~" : /deepslate|cobble/.test(n) ? "D" : "#";
      }
      console.log(`y=${y} z=${z} x-6..8: ${row}`);
    }
  }
  for (const cx of [31, 32, 33]) {
    const col = [];
    let run = null;
    for (let y = 112; y >= 60; y--) {
      const b = bot.blockAt(new Vec3(cx, y, 10));
      const n = b ? b.name : "?";
      if (run && run.n === n) { run.to = y; continue; }
      if (run) col.push(run);
      run = { n, from: y, to: y };
    }
    if (run) col.push(run);
    const s = col.filter((r) => !(r.n === "air" && r.from - r.to < 3))
      .map((r) => `${r.n}${r.from === r.to ? `@${r.from}` : `${r.from}..${r.to}`}`).join(" ");
    console.log(`col ${cx},10:`, s);
  }
  bot.end(); process.exit(0);
});
setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, 90000);
