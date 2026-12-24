// Поиск блоков по загруженным чанкам через палитры секций: быстрее findBlocks в десятки раз.
import { blockTable } from "./nav/blocks.js";

function statesOf(bot, names) {
  const t = blockTable(bot);
  const set = new Set();
  for (const b of t.reg.blocksArray) {
    if (names instanceof RegExp ? names.test(b.name) : names.includes(b.name)) for (let s = b.minStateId; s <= b.maxStateId; s += 1) set.add(s);
  }
  return set;
}

const memo = new Map();

/** @returns {Array<{x,y,z,state}>} отсортировано по расстоянию до бота */
export function scan(bot, names, { limit = 4096, minY = -1e9, maxY = 1e9 } = {}) {
  const k = `${bot.version}:${names}`;
  let want = memo.get(k);
  if (!want) memo.set(k, (want = statesOf(bot, names)));
  const base = bot.game?.minY ?? -64;
  const out = [];
  for (const { chunkX, chunkZ, column } of bot.world.getColumns()) {
    const secs = column.sections;
    for (let i = 0; i < secs.length; i += 1) {
      const s = secs[i];
      if (!s) continue;
      const y0 = base + i * 16;
      if (y0 > maxY || y0 + 15 < minY) continue;
      const pal = s.data.palette;
      if (pal) {
        let hit = false;
        for (const v of pal) if (want.has(v)) {
          hit = true;
          break;
        }
        if (!hit) continue;
      } else if (s.data.value !== undefined && !want.has(s.data.value)) continue;
      for (let j = 0; j < 4096; j += 1) {
        const st = s.data.get(j);
        if (want.has(st)) out.push({ x: Number(chunkX) * 16 + (j & 15), y: y0 + (j >> 8), z: Number(chunkZ) * 16 + ((j >> 4) & 15), state: st });
      }
    }
  }
  const p = bot.entity.position;
  for (const o of out) o.d = Math.hypot(o.x + 0.5 - p.x, o.y + 0.5 - p.y, o.z + 0.5 - p.z);
  out.sort((a, b) => a.d - b.d);
  return out.length > limit ? out.slice(0, limit) : out;
}
