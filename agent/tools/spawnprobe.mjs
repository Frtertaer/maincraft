// Spawn safety probe: joins, then reports which candidate cells are open
// (2 air over solid floor, no water/lava) near a target x,z.
import mineflayer from "mineflayer";

const CANDS = [
  [117, 87], [120, 90], [115, 92], [110, 95], [125, 90],
  [130, 100], [135, 105], [110, 85], [105, 80], [100, 75],
  [112, 88], [118, 80], [122, 95], [108, 90], [140, 106],
];

const bot = mineflayer.createBot({
  host: "127.0.0.1",
  port: 25565,
  username: "SpawnProbe",
  version: "1.21.1",
});

bot.once("spawn", async () => {
  await new Promise((r) => setTimeout(r, 4000));
  const out = [];
  for (const [x, z] of CANDS) {
    // scan a column from y=75 down for the first standable cell
    let found = null;
    for (let y = 75; y > 45; y--) {
      const feet = bot.blockAt({ x, y, z });
      const head = bot.blockAt({ x, y: y + 1, z });
      const under = bot.blockAt({ x, y: y - 1, z });
      const air = (b) => b && /^(air|cave_air|void_air)$/.test(b.name);
      if (air(feet) && air(head) && under && !air(under) && !/lava|water|magma|cactus|fire|pointed/.test(under.name)) {
        found = { y, under: under.name };
        break;
      }
    }
    out.push(`${x},${z}: ${found ? `y=${found.y} on ${found.under}` : "no standable cell"}`);
  }
  console.log(out.join("\n"));
  bot.end();
  process.exit(0);
});
setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, 60000);
