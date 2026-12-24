// Рамка портала: сломать спавнер чешуйниц, вставить глаза, шагнуть в портал.
// Вход: бот стоит на рамке или рядом, есть глаза. Выход: бот в Краю.
import { Vec3 } from "vec3";
import { count, item } from "./body.js";
import { F, Grid } from "./nav/blocks.js";
import { startCell, stopMoving, tick } from "./nav/walk.js";
import { filled, frames, goalFrame } from "./stronghold.js";
import { scan } from "./scan.js";

const inEnd = (bot) => /end/.test(String(bot.game?.dimension || ""));

export async function breakSpawner(ctx) {
  const { bot, travel, log } = ctx;
  const s = scan(bot, ["spawner"]).find((q) => q.d < 12);
  if (!s) return true;
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight, 0);
  const c = new Vec3(s.x + 0.5, s.y + 0.5, s.z + 0.5);
  if (eye.distanceTo(c) > 4.6) return false;
  const pick = bot.inventory.items().find((i) => /_pickaxe$/.test(i.name));
  if (pick) await travel.walker.hands.equip(pick);
  try {
    await bot.dig(bot.blockAt(new Vec3(s.x, s.y, s.z)), true);
    log("[frame] спавнер чешуйниц сломан");
    return true;
  } catch (err) {
    log(`[frame] спавнер: ${err.message}`);
    return false;
  }
}

export async function fillFrames(ctx) {
  const { bot, body, travel, log } = ctx;
  const { hands } = travel.walker;
  let fr = frames(bot);
  if (!fr) return { ok: false, reason: "no-frame" };
  await breakSpawner(ctx);
  for (let round = 0; round < 30; round += 1) {
    if (inEnd(bot)) return { ok: true };
    fr = frames(bot) || fr;
    const todo = fr.list.filter((f) => !filled(bot, f));
    if (!todo.length) break;
    if (count(bot, "ender_eye") < 1) return { ok: false, reason: "need-eyes", missing: todo.length };
    if (body.hostiles(3).length) await body.fight({ radius: 3, maxMs: 3000 });
    // встать на среднюю рамку: отсюда достаются все двенадцать
    const here = startCell(bot);
    if (!goalFrame(fr).done(here.x, here.y, here.z)) {
      const r = await travel.go(goalFrame(fr), { timeoutMs: 60000 });
      if (!r.ok) log(`[frame] подход к рамке: ${r.reason}`);
    }
    bot.setControlState("sneak", true); // не сорваться в лаву под порталом
    const eyeAt = () => bot.entity.position.offset(0, bot.entity.eyeHeight, 0);
    todo.sort((a, b) => dist(a, eyeAt()) - dist(b, eyeAt()));
    let put = 0;
    for (const f of todo) {
      if (dist(f, eyeAt()) > 4.5) continue;
      const it = item(bot, "ender_eye");
      if (!it) break;
      if (!(await hands.equip(it))) continue;
      const b = bot.blockAt(new Vec3(f.x, f.y, f.z));
      try {
        await Promise.race([bot.activateBlock(b, new Vec3(0, 1, 0), new Vec3(0.5, 0.8125, 0.5)), new Promise((r) => setTimeout(r, 1500))]);
      } catch (err) {
        log(`[frame] глаз не встал: ${err.message}`);
      }
      for (let t = 0; t < 12 && !filled(bot, f); t += 1) await tick(bot);
      if (filled(bot, f)) put += 1;
      if (body.hostiles(2.5).length > 1) {
        bot.setControlState("sneak", true);
        break;
      }
    }
    log(`[frame] вставил ${put}, осталось ${fr.list.filter((f) => !filled(bot, f)).length}, глаз в кармане ${count(bot, "ender_eye")}`);
    if (!put && round > 3) {
      // не достаём: подойти к пустой рамке с другой стороны
      const f = todo.at(-1);
      await travel.go({ done: (x, y, z) => y === f.y + 1 && Math.abs(x - f.x) + Math.abs(z - f.z) <= 1, h: (x, y, z) => Math.hypot(x - f.x, z - f.z) * 4 + Math.abs(y - f.y - 1) * 8 }, { timeoutMs: 40000 });
    }
  }
  return enterPortal(ctx, fr);
}

const dist = (f, eye) => {
  const dx = Math.max(f.x - eye.x, 0, eye.x - f.x - 1);
  const dy = Math.max(f.y - eye.y, 0, eye.y - f.y - 0.8125);
  const dz = Math.max(f.z - eye.z, 0, eye.z - f.z - 1);
  return Math.hypot(dx, dy, dz);
};

export async function enterPortal(ctx, fr) {
  const { bot, log } = ctx;
  for (let t = 0; t < 40 && !inEnd(bot); t += 1) {
    if (scan(bot, ["end_portal"]).length >= 9) break;
    await tick(bot, 2);
  }
  if (inEnd(bot)) return { ok: true };
  const open = scan(bot, ["end_portal"]);
  if (!open.length) return { ok: false, reason: "not-open" };
  log("[frame] портал открыт, захожу");
  for (let t = 0; t < 200 && !inEnd(bot); t += 1) {
    const p = bot.entity?.position;
    if (!p) break;
    const c = { x: fr.cx + 0.5, z: fr.cz + 0.5 };
    if (Math.hypot(c.x - p.x, c.z - p.z) > 0.25) {
      bot.look(Math.atan2(-(c.x - p.x), -(c.z - p.z)), -0.6, true);
      bot.setControlState("sneak", false);
      bot.setControlState("forward", true);
      bot.setControlState("jump", t % 40 > 30);
    } else bot.setControlState("forward", false);
    await tick(bot);
  }
  stopMoving(bot);
  return inEnd(bot) ? { ok: true } : { ok: false, reason: "portal-step" };
}

export { F, Grid };
