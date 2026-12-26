#!/usr/bin/env node
/**
 * Варден вживую: тактика (modules/warden-killer/tactic — тот же код, что подключает агент) против настоящего
 * Вардена на Paper 1.21.1-133 и тот же бой в симуляторе на той же арене.
 *
 *   node server-pack/scripts/warden-live.mjs --accept-eula [--engine js|wasm] [--seeds val83,val1,val19,val0]
 *       [--json <файл>] [--keep]
 *
 * --accept-eula обязателен (https://aka.ms/MinecraftEULA). Сервер изолирован, как в paper-it.mjs: временный
 * каталог, 127.0.0.1, случайные порты, плоский мир; 25565 запрещён.
 *
 * Бой на сид:
 *   1. арена из симулятора (generateArena) строится в мире командами /fill (слоями сланца, потом ящики остальных
 *      блоков) и обносится бедроком: в симуляторе за краем арены тоже бедрок; вопилка — can_summon=false,
 *      doWardenSpawning false, второго Вардена не будет;
 *   2. бот видит ту же арену: каждая клетка сверяется с симулятором глазами клиента (bot.world);
 *   3. снаряжение сида — /give и /item; readLoadout(bot) сверяется с loadout симулятора (зелья бот видит только
 *      с patchMinecraftData до createBot — connectBot в paper-it.mjs делает это);
 *   4. Варден появляется как из вопилки: /summon с памятью is_emerging 134 тика (поза EMERGING, глух и неуязвим,
 *      как после SpawnUtil.trySpawnMob(TRIGGERED)) и dig_cooldown 1200;
 *   5. WardenTactic.engage(); по тикам пишутся позиции, поза, гнев и здоровье Вардена, урон боту, события 61/62,
 *      вызовы activateItem (предмет в руке), приказы броска снежка, снаряды бота; гнев на сервере — из warden.state;
 *   6. эталон — тот же сид в симуляторе через тот же фасад и мок Mineflayer с теми же мировыми координатами.
 * Расхождения симулятора и сервера — docs/WARDEN_AGENT_INTEGRATION.md (раздел «Живой бой»).
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Paper, paperBuild, pluginJar, prepareServer, connectBot, freePort, until, within, sleep, VERSION, BUILD, BOT } from "./paper-it.mjs";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { WardenTactic, WardenAdapter, readLoadout, countInventory, simItem, blockType, poseOf, potionWireCheck, META, ENTITY_EVENT, WARDEN } from "../../modules/warden-killer/tactic/index.js";
import { Episode, SimBot, WARDEN_ENTITY_ID } from "../../modules/warden-killer/tactic/testing.js";
import { AIR, DEEPSLATE, BRICKS, WOOL, COBBLED, BEDROCK, SCULK, SHRIEKER } from "../../modules/warden-killer/src/voxel.js";

/** Предел /fill в 1.21.1 (commandModificationBlockLimit появился позже). */
export const MAX_FILL = 32768;
export const DEFAULT_SEEDS = ["val83", "val1", "val19", "val0"]; // T2 столб, T1 столб, T0 тоннель, T2 тоннель

/** Как until из paper-it.mjs, но ждёт асинхронную проверку (запрос в консоль сервера). */
async function untilAsync(fn, ms, step) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

const BLOCK = {
  [AIR]: "minecraft:air",
  [DEEPSLATE]: "minecraft:deepslate",
  [BRICKS]: "minecraft:deepslate_bricks",
  [WOOL]: "minecraft:white_wool",
  [COBBLED]: "minecraft:cobbled_deepslate",
  [BEDROCK]: "minecraft:bedrock",
  [SCULK]: "minecraft:sculk",
  [SHRIEKER]: "minecraft:sculk_shrieker[can_summon=false]",
};
const CLASS_NAMES = ["air", "deepslate", "bricks", "wool", "cobbled", "bedrock", "sculk", "shrieker"];

/** Правила игры для боя: мобов, второго Вардена и погоды нет; мобы ломают блоки, как в ваниле. */
export const FIGHT_GAMERULES = ["gamerule doWardenSpawning false", "gamerule doMobSpawning false", "gamerule doInsomnia false", "gamerule doPatrolSpawning false", "gamerule doTraderSpawning false"];

// ---------------------------------------------------------------------------------------------- арена

/**
 * Команды /fill для арены world с клеткой (0,0,0) в мировой точке origin, в оболочке бедрока толщиной 1:
 * сначала всё — глубинный сланец слоями (≤ MAX_FILL), затем ящики остальных классов (жадное слияние по x, z, y).
 * @returns {{commands: string[], boxes: object, size: number[]}}
 */
export function arenaCommands(world, origin) {
  const SX = world.sx + 2;
  const SY = world.sy + 2;
  const SZ = world.sz + 2;
  const layer = SX * SZ;
  if (layer > MAX_FILL) throw new Error(`арена ${SX}×${SZ} шире одного /fill`);
  const I = (x, y, z) => (y * SZ + z) * SX + x;
  const g = new Uint8Array(SX * SY * SZ);
  for (let y = 0; y < SY; y++) {
    for (let z = 0; z < SZ; z++) {
      for (let x = 0; x < SX; x++) {
        const edge = x === 0 || y === 0 || z === 0 || x === SX - 1 || y === SY - 1 || z === SZ - 1;
        g[I(x, y, z)] = edge ? BEDROCK : world.get(x - 1, y - 1, z - 1);
      }
    }
  }
  const [X0, Y0, Z0] = origin;
  const wx = (x) => X0 - 1 + x;
  const wy = (y) => Y0 - 1 + y;
  const wz = (z) => Z0 - 1 + z;
  const commands = [];
  const k = Math.floor(MAX_FILL / layer);
  for (let y = 0; y < SY; y += k) commands.push(`fill ${wx(0)} ${wy(y)} ${wz(0)} ${wx(SX - 1)} ${wy(Math.min(SY - 1, y + k - 1))} ${wz(SZ - 1)} ${BLOCK[DEEPSLATE]}`);
  const done = new Uint8Array(g.length);
  const boxes = {};
  for (let y = 0; y < SY; y++) {
    for (let z = 0; z < SZ; z++) {
      for (let x = 0; x < SX; x++) {
        const c = g[I(x, y, z)];
        if (c === DEEPSLATE || done[I(x, y, z)]) continue;
        const same = (xx, yy, zz) => g[I(xx, yy, zz)] === c && !done[I(xx, yy, zz)];
        let x2 = x;
        while (x2 + 1 < SX && same(x2 + 1, y, z)) x2++;
        const dx = x2 - x + 1;
        let z2 = z;
        growZ: while (z2 + 1 < SZ && dx * (z2 - z + 2) <= MAX_FILL) {
          for (let xx = x; xx <= x2; xx++) if (!same(xx, y, z2 + 1)) break growZ;
          z2++;
        }
        const dz = z2 - z + 1;
        let y2 = y;
        growY: while (y2 + 1 < SY && dx * dz * (y2 - y + 2) <= MAX_FILL) {
          for (let zz = z; zz <= z2; zz++) for (let xx = x; xx <= x2; xx++) if (!same(xx, y2 + 1, zz)) break growY;
          y2++;
        }
        for (let yy = y; yy <= y2; yy++) for (let zz = z; zz <= z2; zz++) for (let xx = x; xx <= x2; xx++) done[I(xx, yy, zz)] = 1;
        boxes[CLASS_NAMES[c]] = (boxes[CLASS_NAMES[c]] ?? 0) + 1;
        commands.push(`fill ${wx(x)} ${wy(y)} ${wz(z)} ${wx(x2)} ${wy(y2)} ${wz(z2)} ${BLOCK[c]}`);
      }
    }
  }
  return { commands, boxes, size: [SX, SY, SZ] };
}

/** Построить арену на сервере: forceload, ожидание загрузки, команды, метка конца; ошибки /fill — из лога. */
export async function buildArena(server, world, origin) {
  const t0 = Date.now();
  const [X0, Y0, Z0] = origin;
  const x1 = X0 - 1;
  const z1 = Z0 - 1;
  const x2 = X0 + world.sx;
  const z2 = Z0 + world.sz;
  server.command(`forceload add ${x1} ${z1} ${x2} ${z2}`);
  const probes = [
    [x1, z1],
    [x2, z1],
    [x1, z2],
    [x2, z2],
    [(x1 + x2) >> 1, (z1 + z2) >> 1],
  ];
  const loaded = await untilAsync(async () => {
    for (const [x, z] of probes) {
      const r = await server.query(`execute if loaded ${x} ${Y0} ${z}`, /Test (passed|failed)/, 3000);
      if (r?.m[1] !== "passed") return false;
    }
    return true;
  }, 30000, 250);
  if (!loaded) throw new Error("арена: чанки не загрузились за 30 с");
  const { commands, boxes, size } = arenaCommands(world, origin);
  const from = server.lines.length;
  for (const c of commands) server.command(c);
  const nonce = randomBytes(4).toString("hex");
  const end = await server.query(`say arena-${nonce}`, new RegExp(`arena-${nonce}`), 180000);
  if (!end) throw new Error("арена: сервер не дошёл до метки за 180 с");
  const errors = server.lines.slice(from, end.index).filter((l) => /not loaded|Too many blocks|Unknown block|Incorrect argument|Expected|Invalid|Unknown or incomplete/.test(l.line));
  const filled = server.lines.slice(from, end.index).filter((l) => /Successfully filled/.test(l.line)).length;
  return { commands: commands.length, boxes, size, filled, errors: errors.map((l) => l.line), ms: Date.now() - t0 };
}

/** Сверка арены глазами клиента: класс каждой клетки (и оболочки) против симулятора. */
export function compareArena(bot, world, origin) {
  const [X0, Y0, Z0] = origin;
  const V = bot.entity.position.constructor;
  const pos = new V(0, 0, 0);
  const types = new Map();
  let cells = 0;
  let mismatches = 0;
  let unloaded = 0;
  const examples = [];
  for (let y = -1; y <= world.sy; y++) {
    for (let z = -1; z <= world.sz; z++) {
      for (let x = -1; x <= world.sx; x++) {
        const want = world.inBounds(x, y, z) ? world.get(x, y, z) : BEDROCK;
        pos.x = X0 + x;
        pos.y = Y0 + y;
        pos.z = Z0 + z;
        const sid = bot.world.getBlockStateId(pos);
        cells++;
        if (sid === undefined || sid === null) {
          unloaded++;
          continue;
        }
        let t = types.get(sid);
        if (t === undefined) {
          const b = bot.blockAt(pos);
          t = blockType(b && { name: b.name, shapes: b.shapes, hardness: b.hardness });
          types.set(sid, t);
        }
        if (t !== want) {
          mismatches++;
          if (examples.length < 5) examples.push({ x, y, z, want: CLASS_NAMES[want], got: CLASS_NAMES[t] });
        }
      }
    }
  }
  return { cells, mismatches, unloaded, examples };
}

// ---------------------------------------------------------------------------------------------- снаряжение

const ITEM_ID = { wool: "white_wool", steak: "cooked_beef" };
const POTION = { potion_healing_2: "strong_healing", potion_regeneration_2: "strong_regeneration", potion_slow_falling: "slow_falling" };
/** Порядок как в хотбаре мока (SimBot): лук, кирка, камень, шерсть, снежки, еда, лечение; остальное — в инвентарь. */
const ORDER = ["cobbled_deepslate", "wool", "snowball", "steak", "golden_carrot", "potion_healing_2", "arrow", "golden_apple", "enchanted_golden_apple", "potion_regeneration_2", "potion_slow_falling", "bread", "deepslate_bricks"];

function ench(pairs) {
  const f = pairs.filter(([, l]) => l > 0);
  return f.length ? `[minecraft:enchantments={levels:{${f.map(([n, l]) => `"minecraft:${n}":${l}`).join(",")}}}]` : "";
}

/** Команды снаряжения по loadout симулятора (броня — как раскладывает мок: Защита поровну, остаток — нагруднику). */
export function loadoutCommands(lo, player) {
  const cmds = [`clear ${player}`];
  const per = Math.floor(lo.protection / 4);
  for (const [slot, part] of [
    ["head", "helmet"],
    ["chest", "chestplate"],
    ["legs", "leggings"],
    ["feet", "boots"],
  ]) {
    const e = [["protection", per + (part === "chestplate" ? lo.protection - per * 4 : 0)]];
    if (part === "boots") e.push(["feather_falling", lo.featherFalling]);
    cmds.push(`item replace entity ${player} armor.${slot} with minecraft:${lo.armorName}_${part}${ench(e)}`);
  }
  cmds.push(`give ${player} minecraft:bow${ench([["power", lo.bow.power], ["infinity", lo.bow.infinity ? 1 : 0]])} 1`);
  cmds.push(`give ${player} minecraft:${lo.pickaxe.tier}_pickaxe${ench([["efficiency", lo.pickaxe.efficiency]])} 1`);
  const keys = Object.keys(lo.items).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  for (const k of keys) {
    const n = lo.items[k];
    if (!(n > 0)) continue;
    const id = POTION[k] ? `minecraft:potion[minecraft:potion_contents={potion:"minecraft:${POTION[k]}"}]` : `minecraft:${ITEM_ID[k] ?? k}`;
    cmds.push(`give ${player} ${id} ${n}`);
  }
  if (lo.totems > 0) cmds.push(`item replace entity ${player} weapon.offhand with minecraft:totem_of_undying`);
  if (lo.totems > 1) cmds.push(`give ${player} minecraft:totem_of_undying ${lo.totems - 1}`);
  return cmds;
}

/** Расхождения снаряжения бота с loadout симулятора (пусто — совпало). */
export function loadoutDiff(bot, lo) {
  const got = readLoadout(bot);
  const diff = [];
  for (const k of ["tier", "armorName", "protection", "featherFalling", "totems"]) if (JSON.stringify(got[k]) !== JSON.stringify(lo[k])) diff.push({ k, got: got[k], want: lo[k] });
  if (JSON.stringify(got.bow) !== JSON.stringify(lo.bow)) diff.push({ k: "bow", got: got.bow, want: lo.bow });
  if (JSON.stringify(got.pickaxe) !== JSON.stringify(lo.pickaxe)) diff.push({ k: "pickaxe", got: got.pickaxe, want: lo.pickaxe });
  for (const k of new Set([...Object.keys(lo.items), ...Object.keys(got.items)])) if ((lo.items[k] ?? 0) !== (got.items[k] ?? 0)) diff.push({ k: `items.${k}`, got: got.items[k] ?? 0, want: lo.items[k] ?? 0 });
  return diff;
}

// ---------------------------------------------------------------------------------------------- бой

const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const toWorld = (site, snap) => (site && snap ? site.map((v, i) => v + snap.origin[i]) : null);

/** Эталон: тот же сид в симуляторе через тот же фасад и мок Mineflayer в тех же мировых координатах. */
const heldName = (bot) => (bot.heldItem ? (simItem(bot.heldItem) ?? bot.heldItem.name) : null);

/** Адаптер с журналом приказов броска снежка (контроллер решил бросить; в каком состоянии был адаптер). */
function loggedAdapter(olog) {
  return (b, o) => {
    const ad = new WardenAdapter(b, o);
    const apply = ad.apply.bind(ad);
    ad.apply = (a) => {
      if (a?.throwSnowball) olog.throwOrders.push({ t: ad.t, using: ad.using?.kind ?? null, delay: ad.throwDelay, held: heldName(b), snowballs: countInventory(b).snowball ?? 0 });
      return apply(a);
    };
    return ad;
  };
}

/** Журнал activateItem (предмет в руке в момент вызова) и deactivateItem на время боя; возвращает отмену. */
function logUses(bot, olog, tick) {
  const own = { act: Object.hasOwn(bot, "activateItem"), deact: Object.hasOwn(bot, "deactivateItem") };
  const act = bot.activateItem;
  const deact = bot.deactivateItem;
  bot.activateItem = function (...args) {
    olog.uses.push({ t: tick(), held: heldName(bot) });
    return act.apply(this, args);
  };
  bot.deactivateItem = function (...args) {
    olog.releases++;
    return deact.apply(this, args);
  };
  return () => {
    if (own.act) bot.activateItem = act;
    else delete bot.activateItem;
    if (own.deact) bot.deactivateItem = deact;
    else delete bot.deactivateItem;
  };
}

/** Сводка журнала: вызовы activateItem по предмету, приказы броска. */
function usesSummary(olog) {
  const byItem = {};
  for (const u of olog.uses) byItem[u.held ?? "none"] = (byItem[u.held ?? "none"] ?? 0) + 1;
  return { activate: byItem, releases: olog.releases, throwOrders: olog.throwOrders.slice(0, 12), throwOrderCount: olog.throwOrders.length };
}

export async function simReference(seed, origin, params, engine) {
  const bot = new SimBot({ seed, offset: origin });
  const olog = { throwOrders: [], uses: [], releases: 0 };
  const tactic = new WardenTactic(bot, { engine, warmup: "none", params, adapterFactory: loggedAdapter(olog) });
  const unlog = logUses(bot, olog, () => bot.tickNo);
  // злость глазами клиента — как в живом журнале: метаданные Вардена (синхронизация раз в 20 тиков), отсчёт с начала боя
  let st = 0;
  let angrySeen = null;
  const onSimTick = () => {
    st++;
    if (angrySeen === null && (bot.entities[WARDEN_ENTITY_ID]?.metadata?.[META.wardenAnger] ?? 0) >= WARDEN.angerAngry) angrySeen = st;
  };
  bot.on("physicsTick", onSimTick);
  await tactic.prepare(); // иначе engage ждёт подготовку, а первые тики SimBot проходят без тактики
  const fight = tactic.engage();
  while (await bot.tick());
  const r = await fight;
  unlog();
  bot.removeListener("physicsTick", onSimTick);
  const ep = bot.ep;
  const s = ep.stats;
  return {
    outcome: r.outcome,
    ticks: r.ticks,
    plan: { type: r.plan?.type, site: toWorld(r.plan?.site, r.snapshot), candidates: r.plan?.candidates, shots: r.plan?.shots },
    phases: r.phases,
    arrowsShot: s.arrowsShot,
    arrowsHit: s.arrowsHit,
    snowballs: s.snowballs,
    blocksPlaced: Object.values(s.blocksPlaced).reduce((a, b) => a + b, 0),
    blocksBroken: s.blocksBroken,
    damageTaken: Object.values(ep.state.stats.damageTaken).reduce((a, b) => a + b, 0),
    booms: ep.warden.stats.booms,
    boomHits: ep.warden.stats.boomHits,
    melees: ep.warden.stats.melees,
    firstAngryTick: angrySeen,
    firstAngryServerTick: s.firstAngryTick,
    used: r.used,
    uses: usesSummary(olog),
    timing: r.timing,
  };
}

/**
 * Живой бой одного сида на работающем сервере с подключённым ботом.
 * @param {object} o
 * @param {Paper} o.server @param {object} o.bot бот Mineflayer @param {string} o.seed
 * @param {number[]} o.origin мировая точка клетки (0,0,0) арены
 * @param {Array} [o.feed] лента сообщений моста (warden.state — взгляд сервера)
 * @param {number} [o.maxTicks] предел боя
 * @param {"js"|"wasm"} [o.engine] движок тактики; по умолчанию — какой у WardenTactic
 * @param {(line: string) => void} [o.log]
 */
export async function runLiveFight({ server, bot, seed, origin, feed = null, maxTicks = 6000, params, engine, log = console.log }) {
  const ep = new Episode({ seed });
  const world = ep.arena.world;
  const lo = ep.loadout;
  const out = { seed, tier: ep.tier, difficulty: ep.difficulty, origin, arena: { size: [world.sx, world.sy, world.sz], meta: ep.arena.meta } };
  const olog = { throwOrders: [], uses: [], releases: 0 };
  const tactic = new WardenTactic(bot, { engine, params, maxTicks, adapterFactory: loggedAdapter(olog) });
  out.engine = tactic.engine;
  out.prepare = await tactic.prepare();
  out.potionWire = potionWireCheck(bot); // true — клиент разбирает зелья 1.21.1 (patchMinecraftData до createBot)
  for (const c of FIGHT_GAMERULES) server.command(c);
  server.command(`difficulty ${ep.difficulty}`);

  out.build = await buildArena(server, world, origin);
  log(`  арена ${seed}: ${out.build.commands} команд, ${out.build.filled} /fill за ${out.build.ms} мс, ошибок ${out.build.errors.length}`);
  const [X0, Y0, Z0] = origin;
  const [bx, by, bz] = ep.arena.bot;
  server.command(`tp ${BOT} ${X0 + bx} ${Y0 + by} ${Z0 + bz} 0 0`);
  await until(() => bot.entity.position.distanceTo({ x: X0 + bx, y: Y0 + by, z: Z0 + bz }) < 0.5, 10000);
  const V = bot.entity.position.constructor;
  const cols = [];
  for (let x = X0 - 1; x <= X0 + world.sx + 15; x += 16) for (let z = Z0 - 1; z <= Z0 + world.sz + 15; z += 16) cols.push(new V(Math.min(x, X0 + world.sx), 0, Math.min(z, Z0 + world.sz)));
  const chunksOk = await until(() => cols.every((p) => bot.world.getColumnAt(p)), 30000, 100);
  out.compare = compareArena(bot, world, origin);
  log(`  сверка арены глазами бота: ${out.compare.cells} клеток, расхождений ${out.compare.mismatches}, не загружено ${out.compare.unloaded}${chunksOk ? "" : " (чанки не дождались)"}`);

  // как в начале эпизода симулятора: без эффектов, здоровье и сытость полные
  for (const c of [`effect clear ${BOT}`, `effect give ${BOT} minecraft:instant_health 1 10 true`, `effect give ${BOT} minecraft:saturation 1 20 true`]) server.command(c);
  for (const c of loadoutCommands(lo, BOT)) server.command(c);
  await until(() => loadoutDiff(bot, lo).length === 0, 5000, 100);
  out.loadoutDiff = loadoutDiff(bot, lo);
  await until(() => bot.health >= 20 && bot.food >= 20, 5000, 100);
  out.startHealth = bot.health;
  out.startFood = bot.food;

  // Варден как из вопилки: поза EMERGING 134 тика (глух и неуязвим), таймер закапывания 1200
  const [wx, wy, wz] = ep.arena.warden;
  const spawnAt = Date.now();
  server.command(
    `summon minecraft:warden ${X0 + wx} ${Y0 + wy} ${Z0 + wz} {Brain:{memories:{"minecraft:is_emerging":{value:{},ttl:${WARDEN.emergeTicks}L},"minecraft:dig_cooldown":{value:{},ttl:${WARDEN.digCooldown}L}}}}`,
  );
  const W = await until(() => Object.values(bot.entities).find((e) => e.name === "warden" && e.position.distanceTo({ x: X0 + wx, y: Y0 + wy, z: Z0 + wz }) < 1.5), 5000, 10);
  if (!W) throw new Error("Варден не появился у бота");
  out.spawnSeenMs = Date.now() - spawnAt;
  const emerging = await until(() => poseOf(W.metadata?.[META.pose]) === "emerging", 1000, 10);
  out.emergingSeen = !!emerging;

  // журнал по тикам: что видит клиент
  const trace = { hp: [], anger: [], poses: {}, tendrils: 0, charges: 0, damage: [], firstAngry: null, digging: false, maxDist: 0, minDist: Infinity, snowballs: [], arrows: 0 };
  let t = 0;
  let lastHp = W.metadata?.[META.health] ?? 500;
  let lastBotHp = bot.health;
  let wEnt = W;
  const onTick = () => {
    t++;
    const e = bot.entities[W.id] ?? null;
    if (e) wEnt = e;
    const md = wEnt.metadata ?? [];
    const hp = md[META.health];
    if (typeof hp === "number" && hp < lastHp) trace.hp.push({ t, hp: r1(hp), dmg: r1(lastHp - hp) });
    if (typeof hp === "number") lastHp = hp;
    const anger = md[META.wardenAnger] ?? 0;
    if (trace.firstAngry === null && anger >= WARDEN.angerAngry) trace.firstAngry = t;
    if (t % 20 === 0) trace.anger.push(anger);
    const pose = poseOf(md[META.pose]);
    trace.poses[pose] = (trace.poses[pose] ?? 0) + 1;
    if (pose === "digging") trace.digging = true;
    if (e) {
      const d = e.position.distanceTo(bot.entity.position);
      trace.maxDist = Math.max(trace.maxDist, d);
      trace.minDist = Math.min(trace.minDist, d);
    }
    if (bot.health < lastBotHp) trace.damage.push({ t, from: r1(lastBotHp), to: r1(bot.health) });
    lastBotHp = bot.health;
  };
  const onStatus = (p) => {
    if (p.entityId !== W.id) return;
    if (p.entityStatus === ENTITY_EVENT.tendrils) trace.tendrils++;
    else if (p.entityStatus === ENTITY_EVENT.sonicCharge) trace.charges++;
  };
  // снаряды бота глазами клиента: снежки и стрелы, появившиеся в 3 блоках от него
  const onSpawn = (e) => {
    if (e.position.distanceTo(bot.entity.position) > 3) return;
    if (e.name === "snowball") trace.snowballs.push({ t, at: [r1(e.position.x), r1(e.position.y), r1(e.position.z)] });
    else if (e.name === "arrow") trace.arrows++;
  };
  bot.on("physicsTick", onTick);
  bot.on("entitySpawn", onSpawn);
  bot._client.on("entity_status", onStatus);
  const unlog = logUses(bot, olog, () => t);
  const feedFrom = feed ? feed.length : 0;
  const tStart = Date.now();
  const r = await tactic.engage({ warden: W, maxTicks });
  const wallS = (Date.now() - tStart) / 1000;
  unlog();
  bot.removeListener("physicsTick", onTick);
  bot.removeListener("entitySpawn", onSpawn);
  bot._client.removeListener("entity_status", onStatus);
  const wsAll = feed ? feed.slice(feedFrom).filter((x) => x.m.t === "warden.state") : [];
  const ws = wsAll.map((x) => x.m.d);
  const serverAnger = ws.filter((d) => d.present).map((d) => d.anger ?? 0);
  // злость на сервере (warden.state — 20 Гц рядом с Варденом, без синхронизации раз в 20 тиков): тик ≈ (приход − старт) / 50 мс
  const angryMsg = wsAll.find((x) => x.m.d.present && (x.m.d.anger ?? 0) >= WARDEN.angerAngry);
  const serverFirstAngryTick = angryMsg ? Math.round((angryMsg.at - tStart) / 50) : null;
  out.live = {
    outcome: r.outcome,
    reason: r.reason,
    ticks: r.ticks,
    wallS: r1(wallS),
    plan: { type: r.plan?.type, site: toWorld(r.plan?.site, r.snapshot), candidates: r.plan?.candidates, shots: r.plan?.shots, events: r.plan },
    phases: r.phases,
    used: r.used,
    gained: r.gained,
    uses: usesSummary(olog),
    arrowsSeen: trace.arrows,
    snowballsSeen: trace.snowballs,
    hits: trace.hp.length,
    wardenHp: r1(r.warden.hp),
    damageTaken: r1(trace.damage.reduce((a, d) => a + (d.from - d.to), 0)),
    damage: trace.damage,
    botHp: r1(r.bot.hp),
    tendrils: trace.tendrils,
    charges: trace.charges,
    firstAngryTick: trace.firstAngry,
    poses: trace.poses,
    dug: trace.digging,
    distance: { min: r1(trace.minDist), max: r1(trace.maxDist) },
    outOfView: r.outOfView,
    angerEverySecond: trace.anger,
    serverWardenStates: ws.length,
    serverMaxAnger: serverAnger.length ? Math.max(...serverAnger) : null,
    serverFirstAngryTick,
    timing: r.timing,
    snapshot: r.snapshot,
    adapter: r.adapter,
    hpTrace: trace.hp,
  };
  out.sim = await simReference(seed, origin, tactic.params, engine);
  out.divergence = {
    sameOutcome: out.live.outcome === out.sim.outcome,
    samePlanType: out.live.plan.type === out.sim.plan.type,
    samePlanSite: JSON.stringify(out.live.plan.site) === JSON.stringify(out.sim.plan.site),
    killTicks: { live: out.live.outcome === "win" ? out.live.ticks : null, sim: out.sim.outcome === "win" ? out.sim.ticks : null },
    killRatio: out.live.outcome === "win" && out.sim.outcome === "win" ? Math.round((out.live.ticks / out.sim.ticks) * 100) / 100 : null,
    shots: { live: out.live.plan.shots, sim: out.sim.plan.shots },
    arrows: { live: out.live.arrowsSeen, sim: out.sim.arrowsShot },
    snowballs: { live: out.live.snowballsSeen.length, sim: out.sim.snowballs },
    activate: { live: out.live.uses.activate, sim: out.sim.uses.activate },
    hits: { live: out.live.hits, sim: out.sim.arrowsHit },
    damage: { live: out.live.damageTaken, sim: out.sim.damageTaken },
    firstAngry: { live: out.live.firstAngryTick, sim: out.sim.firstAngryTick, liveServer: out.live.serverFirstAngryTick, simServer: out.sim.firstAngryServerTick },
    phaseTicks: Object.fromEntries(["verify", "goto", "build", "engage"].map((p) => [p, { live: out.live.phases.find((x) => x.phase === p)?.tick ?? null, sim: out.sim.phases.find((x) => x.phase === p)?.tick ?? null }])),
  };
  // уборка: Вардена нет, бот без снаряжения, сложность обычная, чанки отпущены
  server.command("kill @e[type=minecraft:warden]");
  server.command(`clear ${BOT}`);
  server.command("difficulty normal");
  server.command(`forceload remove ${X0 - 1} ${Z0 - 1} ${X0 + world.sx} ${Z0 + world.sz}`);
  return out;
}

// ---------------------------------------------------------------------------------------------- CLI

async function main() {
  const args = process.argv.slice(2);
  const opt = (n) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : null;
  };
  if (!args.includes("--accept-eula")) {
    console.error("Тест запускает сервер Minecraft: нужен флаг --accept-eula (согласие с https://aka.ms/MinecraftEULA).");
    process.exit(2);
  }
  const seeds = (opt("seeds") ?? DEFAULT_SEEDS.join(",")).split(",").filter(Boolean);
  const engine = opt("engine") ?? undefined;
  const keep = args.includes("--keep");
  const jsonOut = opt("json");
  const paper = await paperBuild();
  const plugin = pluginJar();
  const mcPort = await freePort();
  let bridgePort = await freePort();
  while (bridgePort === mcPort) bridgePort = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "maincraft-warden-live-"));
  prepareServer(dir, { mcPort, bridgePort, plugin, motd: "maincraft warden-live", viewDistance: 8 });
  const secret = randomBytes(48).toString("base64url");
  const server = new Paper(dir);
  process.on("exit", () => {
    if (server.proc && !server.exit) server.proc.kill("SIGKILL");
  });
  const t0 = Date.now();
  const fights = [];
  let bot = null;
  let tool = null;
  let exit;
  const feed = [];
  try {
    console.log(`Paper ${VERSION}-${BUILD}, плагин ${basename(plugin)}, сиды ${seeds.join(", ")}`);
    server.start({ jar: paper.jar, repo: paper.dir, env: { ...process.env, LANG: "C.UTF-8", MAINCRAFT_BRIDGE_SECRET: secret } });
    const listen = await server.waitLine(/(ws:\/\/127\.0\.0\.1:\d+\/\S+) \(mc-bridge\/1\)/, { timeoutMs: 240000 });
    const done = listen && (await server.waitLine(/Done \(([\d.,]+)s\)!/, { timeoutMs: 240000 }));
    if (!listen || !done) throw new Error("сервер не запустился");
    for (const c of [...FIGHT_GAMERULES, "gamerule doDaylightCycle false", "gamerule doWeatherCycle false", "gamerule announceAdvancements false", "gamerule spawnRadius 0"]) server.command(c);
    const exp = Math.floor(Date.now() / 1000) + 3600;
    tool = new BridgeClient({ url: listen.m[1], token: issueToken(secret, { role: "tool", exp }), role: "tool", onMessage: (m) => feed.push({ at: Date.now(), m }) });
    tool.start();
    bot = await connectBot(mcPort, { spawns: [], gone: [], chat: [] });
    for (let i = 0; i < seeds.length; i++) {
      console.log(`бой ${i + 1}/${seeds.length}: ${seeds[i]}`);
      const f = await runLiveFight({ server, bot, seed: seeds[i], origin: [1000 + i * 256, 0, 1000], feed, engine });
      fights.push(f);
      const L = f.live;
      const S = f.sim;
      console.log(
        `  живой (${f.engine}): ${L.outcome} за ${L.ticks} тиков (${L.wallS} с), план ${L.plan.type}, попаданий ${L.hits}, урон боту ${L.damageTaken}, p99 тика ${L.timing?.p99} мс | симулятор: ${S.outcome} за ${S.ticks}, план ${S.plan.type}, попаданий ${S.arrowsHit}, урон ${S.damageTaken}`,
      );
      if (!bot.entity || bot.health <= 0) await sleep(2000); // респаун
    }
  } catch (e) {
    console.error(e?.stack ?? String(e));
  } finally {
    if (bot) {
      const ended = new Promise((r) => bot.once("end", r));
      bot.quit();
      await within(ended, 3000);
    }
    tool?.stop();
    exit = await server.stop();
    if (!keep) rmSync(dir, { recursive: true, force: true });
    else console.log(`каталог сервера: ${dir}`);
  }
  const pluginWarn = server.lines.filter((l) => (/\[MaincraftBridge\]/.test(l.line) && /\b(WARN|ERROR)\b/.test(l.line)) || /at maincraft\.bridge\./.test(l.line)).map((l) => l.line);
  const report = { paper: `${VERSION}-${BUILD}`, plugin: basename(plugin), seeds, totalS: Math.round((Date.now() - t0) / 100) / 10, exit, pluginWarn, fights };
  if (jsonOut) writeFileSync(resolve(jsonOut), `${JSON.stringify(report, null, 2)}\n`);
  const wins = fights.filter((f) => f.live.outcome === "win").length;
  console.log(`итог: побед ${wins}/${seeds.length}, сервер остановлен с кодом ${exit?.code}, за ${report.totalS} с`);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await main();
  process.exitCode = report.fights.length === report.seeds.length && report.exit?.code === 0 ? 0 : 1;
}
