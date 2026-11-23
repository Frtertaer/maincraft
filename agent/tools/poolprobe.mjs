// Lava pool geometry probe: tp to a coordinate, print a local block map
// (names) around it so we can see whether pools are enclosed in rock.
import mineflayer from "mineflayer";
import { Vec3 } from "vec3";

const CX = Number(process.env.CX || 148);
const CY = Number(process.env.CY || -50);
const CZ = Number(process.env.CZ || 130);

const bot = mineflayer.createBot({
  host: "127.0.0.1",
  port: 25565,
  username: "PoolProbe",
  version: "1.21.1",
});

bot.once("spawn", async () => {
  // creative-mode tp via chat is not available; just read blocks around the
  // target if its chunk is loaded by our view distance — else report.
  await new Promise((r) => setTimeout(r, 5000));
  const me = bot.entity.position.floored();
  console.log("probe at", me.x, me.y, me.z, "target", CX, CY, CZ);
  const seen = new Set();
  for (let dy = -2; dy <= 2; dy++) {
    const y = CY + dy;
    for (let dx = -4; dx <= 4; dx++) {
      let row = `y=${y} z=${CZ}: `;
      for (let dz = -4; dz <= 4; dz++) {
        const b = bot.blockAt(new Vec3(CX + dx, y, CZ + dz));
        const n = b ? b.name.slice(0, 8).padEnd(8) : "null    ";
        row += n;
        if (b && /lava/.test(b.name)) seen.add(`${CX + dx},${y},${CZ + dz}`);
      }
      console.log(row);
    }
    console.log("---");
  }
  console.log("lava cells:", [...seen].join(" | ") || "none loaded");
  bot.end();
  process.exit(0);
});
setTimeout(() => { console.log("TIMEOUT"); process.exit(1); }, 45000);
