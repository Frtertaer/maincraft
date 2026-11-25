import mineflayer from "mineflayer";
import { Vec3 } from "vec3";
const BX = 177, BY = 109, BZ = -160;
const bot = mineflayer.createBot({ host: "127.0.0.1", port: 25565, username: "PoolProbe", version: "1.21.1" });
bot.once("spawn", async () => {
  bot.chat("/gamemode spectator PoolProbe");
  await new Promise((r) => setTimeout(r, 1200));
  bot.chat(`/execute in minecraft:the_nether run tp PoolProbe ${BX} ${BY + 8} ${BZ}`);
  await new Promise((r) => setTimeout(r, 5000));
  console.log("probe at", bot.entity.position.floored().toString());
  const ch = (b) => {
    const n = b ? b.name : "?";
    return n === "air" || n === "cave_air" ? "." : /nether_brick|spawner|fence/.test(n) ? "F"
      : /^(lava|flowing_lava|fire)/.test(n) ? "~" : /deepslate|cobble/.test(n) ? "D"
      : n === "bedrock" ? "B" : "#";
  };
  // XZ map at feet level and tunnel level
  for (const y of [BY - 1, BY, BY + 1, BY + 3, 114]) {
    for (let z = BZ - 8; z <= BZ + 8; z++) {
      let row = "";
      for (let x = BX - 10; x <= BX + 14; x++) row += ch(bot.blockAt(new Vec3(x, y, z)));
      console.log(`y=${y} z=${String(z).padStart(3)}: ${row}`);
    }
    console.log("---");
  }
  // column under/above bot
  const col = [];
  let run = null;
  for (let y = 125; y >= 60; y--) {
    const b = bot.blockAt(new Vec3(BX, y, BZ));
    const n = b ? b.name : "?";
    if (run && run.n === n) { run.to = y; continue; }
    if (run) col.push(run);
    run = { n, from: y, to: y };
  }
  if (run) col.push(run);
  console.log(`col ${BX},${BZ}:`,
    col.filter((r) => !(r.n === "air" && r.from - r.to < 2))
      .map((r) => `${r.n}${r.from === r.to ? `@${r.from}` : `${r.from}..${r.to}`}`).join(" "));
  // where is the highway tunnel? scan for the tunnel bore along z=7
  for (let x = BX - 14; x <= BX + 2; x += 2) {
    const b114 = bot.blockAt(new Vec3(x, 114, 7));
    const b115 = bot.blockAt(new Vec3(x, 115, 7));
    console.log(`tun ${x},7: y114=${b114?.name} y115=${b115?.name}`);
  }
  bot.end(); process.exit(0);
});
setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, 90000);
