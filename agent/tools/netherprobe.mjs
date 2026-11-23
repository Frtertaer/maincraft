import mineflayer from "mineflayer";
import { Vec3 } from "vec3";
const bot = mineflayer.createBot({ host: "127.0.0.1", port: 25565, username: "PoolProbe", version: "1.21.1" });
bot.once("spawn", async () => {
  bot.chat("/execute in minecraft:the_nether run tp PoolProbe 19 44 12");
  await new Promise(r => setTimeout(r, 6000));
  console.log("probe at", bot.entity.position.floored().toString(), bot.game.dimension);
  const found = { portal: [], obsidian: [], lava: [] };
  for (let x = 14; x <= 24; x++) for (let y = 38; y <= 46; y++) for (let z = 6; z <= 18; z++) {
    const b = bot.blockAt(new Vec3(x, y, z));
    if (!b) continue;
    if (b.name === "nether_portal") found.portal.push(`${x},${y},${z}`);
    else if (b.name === "obsidian") found.obsidian.push(`${x},${y},${z}`);
    else if (/^lava/.test(b.name)) found.lava.push(`${x},${y},${z}`);
  }
  console.log("portal:", found.portal.join(" | ") || "NONE");
  console.log("obsidian:", found.obsidian.join(" | "));
  console.log("lava41+:", found.lava.filter(s=>+s.split(",")[1]>=41).join(" | ") || "none");
  bot.end(); process.exit(0);
});
setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, 60000);
