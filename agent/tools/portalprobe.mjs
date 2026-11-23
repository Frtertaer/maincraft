import mineflayer from "mineflayer";
import { Vec3 } from "vec3";
const bot = mineflayer.createBot({ host: "127.0.0.1", port: 25565, username: "PoolProbe", version: "1.21.1" });
bot.once("spawn", async () => {
  bot.chat("/tp PoolProbe 124 -50 115");
  await new Promise(r => setTimeout(r, 6000));
  console.log("probe at", bot.entity.position.floored().toString());
  const found = { portal: [], obsidian: [], crying: [] };
  for (let x = 108; x <= 140; x++) for (let y = -60; y <= -44; y++) for (let z = 104; z <= 130; z++) {
    const b = bot.blockAt(new Vec3(x, y, z));
    if (!b) continue;
    if (b.name === "nether_portal") found.portal.push(`${x},${y},${z}`);
    else if (b.name === "obsidian") found.obsidian.push(`${x},${y},${z}`);
    else if (b.name === "crying_obsidian") found.crying.push(`${x},${y},${z}`);
  }
  console.log("portal blocks:", found.portal.length, found.portal.slice(0,8).join(" | "));
  console.log("obsidian:", found.obsidian.length, found.obsidian.slice(0,14).join(" | "));
  console.log("crying:", found.crying.length, found.crying.slice(0,4).join(" | "));
  bot.end(); process.exit(0);
});
setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, 60000);
