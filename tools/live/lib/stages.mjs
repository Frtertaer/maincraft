// Этапы стенда. "fresh" — честный старт: новый мир, пустые руки.
// Остальные этапы ВЫДАЮТ снаряжение и переносят игрока консолью сервера: это проверка
// отдельного участка, а не прохождение, и отчёт всегда помечает такие прогоны как assisted.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const IRON = [
  ["iron_pickaxe", 1], ["iron_sword", 1], ["iron_axe", 1], ["bucket", 1], ["water_bucket", 1], ["flint_and_steel", 1],
  ["cooked_beef", 32], ["cobblestone", 64], ["cobblestone", 64], ["oak_log", 16], ["crafting_table", 1], ["furnace", 1], ["coal", 16], ["torch", 32],
];
const ARMOR = { head: "iron_helmet", chest: "iron_chestplate", legs: "iron_leggings", feet: "iron_boots", offhand: "shield" };

export const STAGE_REV = 2; // поднять, если меняется подготовка этапа: старые миры из --cache станут негодны
// То, с чем новый бот честно приходит к порталу (bot/README.md): пустые вёдра, ни огнива, ни воды, слиток на огниво.
const HANDOVER = [
  ["iron_pickaxe", 1], ["iron_sword", 1], ["stone_pickaxe", 1], ["bucket", 2], ["iron_ingot", 1],
  ["cooked_beef", 8], ["cobblestone", 64], ["oak_log", 6], ["crafting_table", 1], ["furnace", 1], ["coal", 8],
];

export const STAGES = {
  fresh: { assisted: false, goal: "dragon", note: "новый мир, пустые руки" },
  iron: { assisted: true, from: "iron", goal: "iron_pick", kit: [["stone_pickaxe", 1], ["stone_sword", 1], ["stone_axe", 1], ["crafting_table", 1], ["furnace", 1], ["cooked_beef", 16], ["cobblestone", 40], ["oak_log", 12], ["coal", 6]], note: "каменные инструменты на поверхности" },
  portal: { assisted: true, from: "nether", goal: "nether", kit: IRON, armor: ARMOR, note: "железный набор на поверхности, портала нет" },
  handover: { assisted: true, from: "nether", goal: "nether", kit: HANDOVER, armor: ARMOR, place: "under", note: "после железа: под землёй на y=15, пустые вёдра, без огнива и воды" },
  nether: { assisted: true, from: "fortress", goal: "fortress", kit: IRON, armor: ARMOR, place: "nether", note: "вход в Нижний мир через настоящий портал" },
  fortress: { assisted: true, from: "rod", goal: "rods7", kit: IRON, armor: ARMOR, place: "fortress", note: "внутри крепости Нижнего мира" },
  pearls: { assisted: true, from: "pearls12", goal: "pearls12", kit: [...IRON, ["blaze_rod", 7]], armor: ARMOR, place: "nether", note: "Нижний мир, семь стержней уже есть" },
  stronghold: { assisted: true, from: "stronghold", goal: "end", kit: [...IRON, ["ender_eye", 15]], armor: ARMOR, note: "поверхность, 15 глаз Края" },
  portalroom: { assisted: true, from: "stronghold", goal: "end", kit: [...IRON, ["ender_eye", 15]], armor: ARMOR, place: "stronghold", note: "поверхность прямо над крепостью Края, 15 глаз" },
  end: { assisted: true, from: "dragon", goal: "dragon", kit: [...IRON, ["cobblestone", 64], ["cobblestone", 64], ["bow", 1], ["arrow", 64]], armor: ARMOR, place: "end", note: "Край, железный набор, лук и 64 стрелы" },
};

const has = (items, re, n = 1) => (items || []).filter((i) => re.test(i.id)).reduce((s, i) => s + i.count, 0) >= n;

// Лестница прохождения. adv — достижение, о котором объявил сервер; truth — инвентарь из `data get`.
export const LADDER = [
  { id: "wood", title: "дерево", truth: (t) => has(t.items, /_log$|_planks$|^crafting_table$|^wooden_|^stick$/) },
  { id: "stone", title: "каменная кирка", adv: "Getting an Upgrade" },
  { id: "iron", title: "первый слиток", adv: "Acquire Hardware" },
  { id: "iron_pick", title: "железная кирка", adv: "Isn't It Iron Pick" },
  { id: "kit", title: "ведро и огниво", truth: (t) => has(t.items, /^(water_|lava_)?bucket$/) && has(t.items, /^(flint_and_steel|fire_charge)$/) },
  { id: "armor", title: "железная броня и щит", truth: (t) => ["iron_helmet", "iron_chestplate", "iron_leggings", "iron_boots", "shield"].every((n) => has(t.items, new RegExp(`^${n}$`))) },
  { id: "nether", title: "вход в Нижний мир", adv: "We Need to Go Deeper" },
  { id: "nether60", title: "минута в Нижнем мире" }, // ставит стенд: 60 секунд подряд живой в Нижнем мире
  { id: "fortress", title: "крепость", adv: "A Terrible Fortress" },
  { id: "rod", title: "первый стержень", adv: "Into Fire" },
  { id: "rods7", title: "7 стержней", truth: (t) => has(t.items, /^blaze_rod$/, 7) },
  { id: "pearls12", title: "12 жемчужин или глаз", truth: (t) => has(t.items, /^(ender_pearl|ender_eye)$/, 12) },
  { id: "stronghold", title: "портальная крепость", adv: "Eye Spy" },
  { id: "end", title: "вход в Край", adv: "The End?" },
  { id: "dragon", title: "дракон убит", adv: "Free the End" },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Подготовка этапа: на минуту заходит вспомогательный клиент под именем бота, консоль сервера
// выдаёт набор и переносит его, клиент выходит, и дальше бот входит как после обычного выхода из игры.
export async function setupStage({ paper, stage, agentDir, log }) {
  const spec = STAGES[stage];
  if (!spec?.assisted) return null;
  const require = createRequire(path.join(fs.realpathSync(agentDir), "package.json"));
  const mineflayer = require("mineflayer");
  const p = paper.player;
  const bot = mineflayer.createBot({ host: "127.0.0.1", port: paper.port, username: p, auth: "offline", version: "1.21.1" });
  await new Promise((res, rej) => {
    bot.once("spawn", res);
    bot.once("error", rej);
    setTimeout(() => rej(new Error("setup client did not spawn")), 30000).unref();
  });
  const c = (l) => paper.cmd(l);
  c(`clear ${p}`);
  for (const [id, n] of spec.kit || []) c(`give ${p} minecraft:${id} ${n}`);
  for (const [slot, id] of Object.entries(spec.armor || {})) c(`item replace entity ${p} ${slot === "offhand" ? "weapon.offhand" : `armor.${slot}`} with minecraft:${id}`);
  await sleep(1500);
  let where = "spawn";
  const waitDim = async (re, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (re.test(String(bot.game?.dimension || ""))) return true;
      await sleep(250);
    }
    return false;
  };
  if (spec.place === "under") {
    // закрытая каморка 1×2 в камне, как после шахты
    const f = bot.entity.position.floored();
    c(`fill ${f.x - 1} 14 ${f.z - 1} ${f.x + 1} 17 ${f.z + 1} stone`);
    c(`fill ${f.x} 15 ${f.z} ${f.x} 16 ${f.z} air`);
    c(`tp ${p} ${f.x + 0.5} 15 ${f.z + 0.5}`);
    where = `${f.x} 15 ${f.z}`;
    await sleep(1500);
  }
  if (spec.place === "nether" || spec.place === "fortress") {
    // рамка и огонь ставятся консолью рядом с точкой спавна, дальше игра сама строит выход в Нижнем мире
    const f = bot.entity.position.floored();
    const [x, y, z] = [f.x + 3, f.y, f.z];
    c(`fill ${x - 1} ${y - 1} ${z - 1} ${x + 4} ${y + 5} ${z + 1} air`);
    c(`fill ${x} ${y - 1} ${z} ${x + 3} ${y + 3} ${z} obsidian`);
    c(`fill ${x + 1} ${y} ${z} ${x + 2} ${y + 2} ${z} nether_portal[axis=x]`);
    await sleep(500);
    c(`gamemode creative ${p}`); // в творческом режиме портал срабатывает сразу
    c(`tp ${p} ${x + 1.5} ${y} ${z + 0.5}`);
    if (!(await waitDim(/nether/, 30000))) throw new Error("setup: portal did not carry the player into the nether");
    await sleep(3000);
    where = `nether ${bot.entity.position.floored()}`;
  }
  if (spec.place === "fortress") {
    const hit = await paper.ask(`execute as ${p} at ${p} run locate structure minecraft:fortress`, /The nearest .*fortress.* is at \[(-?\d+), ~, (-?\d+)\]/, 60000);
    c(`gamemode spectator ${p}`);
    // «execute in» обязателен: простой tp иногда застаёт игрока на обратном пути через портал
    c(`execute in minecraft:the_nether run tp ${p} ${hit[1]} 80 ${hit[2]}`);
    let spot = null;
    const brick = bot.registry.blocksByName.nether_bricks.id;
    const free = (v) => /^(cave_)?air$/.test(bot.blockAt(v)?.name || "");
    let seen = 0;
    for (let i = 0; i < 40 && !spot; i += 1) {
      await sleep(750);
      const cells = bot.findBlocks({ matching: brick, maxDistance: 80, count: 20000 });
      seen = cells.length;
      spot = cells.find((v) => free(v.offset(0, 1, 0)) && free(v.offset(0, 2, 0)));
    }
    log(`fortress near ${hit[1]},${hit[2]}: bricks=${seen} at ${bot.entity.position.floored()}`);
    if (!spot) throw new Error("setup: no stand on nether bricks near the located fortress");
    c(`execute in minecraft:the_nether run tp ${p} ${spot.x + 0.5} ${spot.y + 1} ${spot.z + 0.5}`);
    await sleep(800);
    where = `fortress ${spot.offset(0, 1, 0)}`;
  }
  if (spec.place === "stronghold") {
    const hit = await paper.ask(`execute as ${p} at ${p} run locate structure minecraft:stronghold`, /The nearest .*stronghold.* is at \[(-?\d+), ~, (-?\d+)\]/, 60000);
    const near = () => Math.hypot(bot.entity.position.x - Number(hit[1]), bot.entity.position.z - Number(hit[2])) < 220;
    // над водой игра отказывается ставить игрока: искать сушу всё шире
    for (const range of [16, 50, 100, 150]) {
      if (near()) break;
      const res = await paper.ask(`spreadplayers ${hit[1]} ${hit[2]} 0 ${range} false ${p}`, /Could not spread|Spread 1 /, 90000).catch(() => null);
      if (/^Spread/.test(res?.[0] || "")) for (let i = 0; i < 40 && !near(); i += 1) await sleep(500);
    }
    if (!near()) throw new Error("setup: the player did not get to the stronghold");
    await sleep(2500);
    where = `above the stronghold ${bot.entity.position.floored()}`;
  }
  if (spec.place === "end") {
    const f = bot.entity.position.floored();
    c(`setblock ${f.x} ${f.y} ${f.z} end_portal`);
    if (!(await waitDim(/end/, 30000))) throw new Error("setup: end portal did not carry the player");
    // вспомогательный клиент не должен злить эндерменов взглядом: сразу глаза в пол
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    await sleep(2000);
    where = `end ${bot.entity.position.floored()}`;
  }
  c(`gamemode survival ${p}`);
  c(`effect give ${p} instant_health 1 5`);
  c(`effect give ${p} saturation 2 5`);
  await sleep(2500);
  c(`effect clear ${p}`);
  c("time set day");
  await sleep(500);
  bot.quit();
  await paper.waitFor(new RegExp(`^${p} left the game`), 15000).catch(() => {});
  log(`stage ${stage}: ${where}`);
  return { where };
}
