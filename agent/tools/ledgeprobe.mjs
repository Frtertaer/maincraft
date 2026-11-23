import mineflayer from "mineflayer";
import { Vec3 } from "vec3";
const bot = mineflayer.createBot({ host: "127.0.0.1", port: 25565, username: "PoolProbe", version: "1.21.1" });
bot.once("spawn", async () => {
  bot.chat("/gamemode spectator");
  await new Promise(r => setTimeout(r, 1500));
  bot.chat("/execute in minecraft:the_nether run tp PoolProbe 154 56 10");
  await new Promise(r => setTimeout(r, 5000));
  console.log("probe at", bot.entity.position.floored().toString(), bot.game.dimension);
  // y-slices: for each y in 48..55 print an XZ map x148..160, z4..16
  const sym = (b) => !b ? "?" : /^air|cave_air|void_air/.test(b.name) ? "." : /lava/.test(b.name) ? "L" : /netherrack/.test(b.name) ? "n" : /basalt/.test(b.name) ? "b" : /blackstone/.test(b.name) ? "k" : /deepslate|cobblestone/.test(b.name) ? "D" : b.name.slice(0, 1);
  for (let y = 55; y >= 46; y--) {
    console.log(`y=${y}`);
    for (let z = 4; z <= 16; z++) {
      let row = `z=${String(z).padStart(2)} `;
      for (let x = 146; x <= 162; x++) row += sym(bot.blockAt(new Vec3(x, y, z)));
      console.log(row);
    }
  }
  bot.end(); process.exit(0);
});
setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, 60000);
