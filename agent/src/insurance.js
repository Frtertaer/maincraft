// Insurance architecture: progress must survive a death, and risky work must
// wait until the bot can afford to lose it. Four pieces, all pure where
// possible so selftest can pin them:
//   - capital ledger: what every stash chest holds → phase by capital, not pocket
//   - risk governor: one danger score from time/light/mobs/hp/armor/heatmap
//   - strategy ledger: per (goal, site) failure budget → relocate / switch method
//   - readiness gates: checklists before dimension jumps
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOGS = path.resolve(__dirname, "../../logs");
const LEDGER_FILE = path.join(LOGS, "ledger.json");
const STRATEGY_FILE = path.join(LOGS, "strategy.json");

export const PHASE_ORDER = [
  "wood", "stone", "iron", "food_armor", "diamond", "portal", "nether",
  "blaze", "pearls", "eyes", "stronghold", "end", "dragon", "clear",
];
export const phaseRank = (p) => {
  const i = PHASE_ORDER.indexOf(p);
  return i < 0 ? 0 : i;
};

function readJson(file, dflt) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return dflt;
  }
}
function writeJson(file, v) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(v));
  } catch { /* best-effort */ }
}
const sameWorld = (bot, e) => {
  const sp = bot?.spawnPoint;
  return !sp || e.sx == null || Math.hypot(e.sx - sp.x, e.sz - sp.z) < 32;
};

// ---------- capital ledger ----------

export function itemsToMap(items) {
  const m = {};
  for (const i of items || []) if (i?.name) m[i.name] = (m[i.name] || 0) + (i.count || 0);
  return m;
}

// Pocket items that must never go into a stash chest. Surplus cobble and
// diorite still deposit. Wooden tools are not the main set: a stone or iron
// tool already in the bag makes the wooden copy junk, and that junk may leave.
const NEVER_DEPOSIT_EXACT = new Set([
  "bread", "baked_potato", "golden_carrot", "golden_apple", "enchanted_golden_apple",
  "apple", "carrot", "potato", "poisonous_potato", "beetroot", "melon_slice",
  "sweet_berries", "glow_berries", "dried_kelp", "cookie", "pumpkin_pie",
  "honey_bottle", "chorus_fruit", "mushroom_stew", "rabbit_stew", "beetroot_soup",
  "suspicious_stew", "beef", "porkchop", "mutton", "chicken", "rabbit", "cod",
  "salmon", "tropical_fish", "rotten_flesh", "kelp", "wheat", "hay_block",
  "coal", "charcoal", "coal_block", "coal_ore", "deepslate_coal_ore",
  "torch", "soul_torch", "furnace", "blast_furnace", "smoker", "crafting_table",
  "iron_ingot", "raw_iron", "iron_ore", "deepslate_iron_ore", "iron_nugget", "iron_block",
  "stone_pickaxe", "stone_sword", "stone_axe", "stone_shovel", "stone_hoe",
  "iron_pickaxe", "iron_sword", "iron_axe", "iron_shovel", "iron_hoe",
  // flint is the lighter's other half — a stash keep of 16 still lets a
  // gravel-mined surplus into the chest and out of the portal craft
  "flint",
  "flint_and_steel",
  "fire_charge",
]);

export function neverDeposit(name) {
  if (!name) return false;
  if (NEVER_DEPOSIT_EXACT.has(name)) return true;
  if (/^cooked_/.test(name)) return true;
  if (/(_log|_wood|_planks|_stem|_hyphae)$/.test(name)) return true;
  return false;
}

// Hunger points restored, not item count. Poison foods are absent on purpose:
// they do not count toward the mine gate.
export const FOOD_NUTRITION = {
  apple: 4, baked_potato: 5, beef: 3, beetroot: 1, beetroot_soup: 6, bread: 5,
  carrot: 3, chicken: 2, chorus_fruit: 4, cod: 2, cooked_beef: 8, cooked_chicken: 6,
  cooked_cod: 5, cooked_mutton: 6, cooked_porkchop: 8, cooked_rabbit: 5,
  cooked_salmon: 6, cookie: 2, dried_kelp: 1, enchanted_golden_apple: 4,
  golden_apple: 4, golden_carrot: 6, honey_bottle: 6, melon_slice: 2,
  mushroom_stew: 6, mutton: 2, porkchop: 3, potato: 1, pumpkin_pie: 8, rabbit: 3,
  rabbit_stew: 10, rotten_flesh: 4, salmon: 2, suspicious_stew: 6, sweet_berries: 2,
  glow_berries: 2, tropical_fish: 1,
};

export function foodNutrition(items) {
  if (!items) return 0;
  if (Array.isArray(items)) {
    let n = 0;
    for (const it of items) n += (FOOD_NUTRITION[it?.name] || 0) * (it?.count || 0);
    return n;
  }
  let n = 0;
  for (const [name, count] of Object.entries(items)) n += (FOOD_NUTRITION[name] || 0) * (Number(count) || 0);
  return n;
}

export const DESCEND_MIN_HP = 16;
export const DESCEND_MIN_NUTRITION = 16;

export function descentReady(hp, nutrition) {
  return Number(hp) >= DESCEND_MIN_HP && Number(nutrition) >= DESCEND_MIN_NUTRITION;
}

// Gate for the in-burrow night descent (sealNightHole's hold loop). Run
// 025842 sat 593s "holding sealed" (49% of the run) after a ~20s smelt
// because the only descent branch lived in the corridor-pocket hold the
// 1x1 night seal never reaches. Looser than descentReady's 16/16: the
// intact seal overhead is the safety a raw surface descent lacks, so
// 14hp + 8 carried nutrition pts + the SPLIT_1 kit (pick + blade +
// furnace) is enough to spend the night mining under it.
export function nightDescentReady(items, hp) {
  const has = (re) => (items || []).some((i) => re.test(String(i?.name || "")));
  return (
    Number(hp) >= 14 &&
    has(/_pickaxe$/) &&
    has(/(_sword|_axe)$/) &&
    has(/^furnace$/) &&
    foodNutrition(items) >= 8
  );
}

// First iron out of the furnace is a shield. Then a bucket, then the pick,
// then armor, then the lighter — portal prep needs flint_and_steel (1 ingot
// + 1 flint) and a stone sword already covers melee, so the blade is last.
export function ironCraftPlan(items) {
  const c = (n) => Number(items?.[n] || 0);
  const has = (...ns) => ns.some((n) => c(n) > 0);
  const ingots = c("iron_ingot");
  if (!has("shield")) return { next: "shield", need: 1, ingots };
  if (!has("bucket", "water_bucket", "lava_bucket")) return { next: "bucket", need: 3, ingots };
  if (!has("iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe")) return { next: "pick", need: 3, ingots };
  const armor = [
    ["iron_chestplate", 8],
    ["iron_leggings", 7],
    ["iron_helmet", 5],
    ["iron_boots", 4],
  ];
  for (const [name, cost] of armor) {
    if (!has(name)) return { next: "armor", piece: name, need: cost, ingots };
  }
  // fire_charge ignites a portal too — treat it as the lighter already owned
  if (!has("flint_and_steel", "fire_charge")) return { next: "flint_and_steel", need: 1, ingots };
  if (!has("iron_sword", "diamond_sword", "netherite_sword")) return { next: "sword", need: 2, ingots };
  return { next: "done", need: 0, ingots };
}

// Wood the furnace may not eat. Pending iron crafts are paid out of the wood
// stock BEFORE fuel gets any: the shield is 6 same-type planks and the
// pick/sword need sticks (2 planks -> 4 sticks). Underground there are no
// logs to rebuy a burned reserve with, so burning through this line is a
// wedge, not a shortcut.
export function ironWoodReserve(items) {
  const c = (n) => Number(items?.[n] || 0);
  const has = (...ns) => ns.some((n) => c(n) > 0);
  let planks = has("shield") ? 0 : 6;
  let stickNeed = 0;
  if (!has("iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe")) stickNeed += 2;
  if (!has("iron_sword", "diamond_sword", "netherite_sword")) stickNeed += 1;
  const sticks = Math.min(c("stick"), stickNeed);
  // planks stand in for the sticks the bag does not have yet
  planks += Math.ceil(Math.max(0, stickNeed - c("stick")) / 4) * 2;
  return { planks, sticks };
}

// Fuel for the iron smelt in strict order coal > charcoal > premium
// burnables > planks > logs > sticks. Wood fuels report a burnable count
// AFTER ironWoodReserve is held back — a stack the pending crafts still
// need is not fuel, so the caller gets null and goes hunting coal/logs
// instead of smelting through the shield's planks.
export function ironFuelPick(items, reserve = null) {
  const r = reserve || { planks: 0, sticks: 0 };
  const list = (Array.isArray(items)
    ? items
    : Object.entries(items || {}).map(([name, count]) => ({ name, count }))
  ).filter((i) => i && i.name);
  // same burn values the furnace uses — the batch is sized from these, so a
  // mismatch breaks the fuel math
  const capOf = (n) =>
    /lava_bucket$/.test(n) ? 100
    : /coal_block$/.test(n) ? 80
    : /dried_kelp_block$/.test(n) ? 20
    : /blaze_rod$/.test(n) ? 12
    : /^(coal|charcoal)$/.test(n) ? 8
    : /(?:_log|_wood|_planks)$/.test(n) ? 1.5
    : /stick$/.test(n) ? 0.5
    : /bamboo$/.test(n) ? 0.25
    : 0;
  const tierOf = (n) =>
    n === "coal" ? 0
    : n === "charcoal" ? 1
    : capOf(n) > 1.5 ? 2
    : /_planks$/.test(n) ? 3
    : /(?:_log|_wood)$/.test(n) ? 4
    : capOf(n) > 0 ? 5
    : -1;
  // the reserve sits in the BIGGEST stacks first: the shield wants 6
  // same-type planks, so the burnable wood must come off the small stacks
  // or the dominant pool gets split below 6-of-a-kind
  const plankKeep = new Map();
  {
    let left = r.planks;
    const ps = list.filter((i) => /_planks$/.test(i.name)).sort((a, b) => (b.count || 0) - (a.count || 0));
    for (const it of ps) {
      const keep = Math.min(it.count || 0, left);
      plankKeep.set(it, keep);
      left -= keep;
      if (left <= 0) break;
    }
  }
  const usableOf = (i, t) => {
    if (t === 3) return Math.max(0, (i.count || 0) - (plankKeep.get(i) || 0));
    if (i.name === "stick") return Math.max(0, (i.count || 0) - r.sticks);
    return Math.max(0, i.count || 0);
  };
  // smeltItems burns the FIRST stack of the chosen name, so size by that
  // stack — sizing by a later bigger stack makes the furnace ask for fuel
  // the picked stack cannot give ("not enough fuel" on every retry)
  const seen = new Set();
  let best = null;
  for (const it of list) {
    if (seen.has(it.name)) continue;
    seen.add(it.name);
    const t = tierOf(it.name);
    if (t < 0) continue;
    const usable = usableOf(it, t);
    const smelts = Math.floor(capOf(it.name) * usable + 1e-9);
    if (smelts < 1) continue;
    if (!best || t < best.tier || (t === best.tier && smelts > best.smelts)) {
      best = { name: it.name, usable, tier: t, smelts };
    }
  }
  return best ? { name: best.name, count: best.usable, cap: capOf(best.name) } : null;
}

export function ledgerLoad(bot) {
  const a = readJson(LEDGER_FILE, []);
  return (Array.isArray(a) ? a : []).filter((e) => e && Number.isFinite(e.x) && sameWorld(bot, e));
}

export function ledgerRecord(bot, pos, items) {
  if (!pos) return;
  const all = readJson(LEDGER_FILE, []);
  const list = (Array.isArray(all) ? all : []).filter(
    (e) => !(e && Math.abs(e.x - pos.x) < 1 && Math.abs(e.y - pos.y) < 1 && Math.abs(e.z - pos.z) < 1)
  );
  const map = itemsToMap(items);
  if (Object.keys(map).length) {
    const sp = bot?.spawnPoint;
    list.push({
      x: pos.x, y: pos.y, z: pos.z,
      dim: String(bot?.game?.dimension || ""),
      sx: sp?.x ?? null, sz: sp?.z ?? null,
      items: map, t: Date.now(),
    });
  }
  writeJson(LEDGER_FILE, list.slice(-64));
}

export function ledgerTotals(entries, from = null, maxDist = 300, dim = null) {
  const m = {};
  for (const e of entries || []) {
    if (dim && e.dim && !String(e.dim).includes(dim) && !String(dim).includes(e.dim)) continue;
    if (from && Math.hypot(e.x - from.x, e.z - from.z) > maxDist) continue;
    for (const [k, v] of Object.entries(e.items || {})) m[k] = (m[k] || 0) + v;
  }
  return m;
}

export function mergeMaps(...maps) {
  const m = {};
  for (const x of maps) for (const [k, v] of Object.entries(x || {})) m[k] = (m[k] || 0) + v;
  return m;
}

// Exactly the detectPhase ladder, over a name→count map so the same rules
// can run on pocket, on chests, or on both (capital).
export function phaseFromItems(m, dim = "", dragonPresent = false, extra = null) {
  const c = (n) => (typeof n === "function"
    ? Object.entries(m).filter(([k]) => n(k)).reduce((s, [, v]) => s + v, 0)
    : m[n] || 0);
  const has = (names) => names.some((n) => (m[n] || 0) > 0);
  const d = String(dim || "");
  // The exit fountain's portal blocks are the only proof the dragon is dead.
  // An unloaded dragon is still the fight — calling that "clear" walks the
  // bot off the island looking for a portal that does not exist yet.
  const exitPortal = !!(extra && extra.exitPortal);
  if (/end/i.test(d)) {
    if (dragonPresent) return "dragon";
    return exitPortal ? "clear" : "dragon";
  }
  if (/nether/i.test(d)) {
    // eyes already crafted count toward BOTH stocks — powder spent crafting
    // and pearls spent bartering must not send a finished kit back to the
    // fortress, and a 12-eye pocket without loose pearls is still "eyes"
    if (blazeStockReady(c("blaze_rod"), c("blaze_powder"), c("ender_eye"))) {
      return c("ender_pearl") + c("ender_eye") >= 12 ? "eyes" : "pearls";
    }
    return "blaze";
  }
  // thrown eyes shatter (~20%): a run that lost 2 of 12 must stay in the
  // stronghold/eyes nodes, not fall back to the overworld ladder
  const eyes = c("ender_eye");
  const pearls = c("ender_pearl");
  const powder = c("blaze_rod") * 2 + c("blaze_powder");
  if (eyes >= 12 || (eyes >= 8 && pearls === 0)) return "stronghold";
  if (pearls + eyes >= 12 && powder + eyes >= 12) return "eyes";
  // the same 14-stock as the nether node — 6 bare rods is a finished frame
  // with zero margin, so a short kit routes back through "nether" instead
  if (eyes > 0 || powder + eyes >= 14) return "pearls";
  if (c("obsidian") >= 10 && has(["flint_and_steel", "fire_charge"])) return "nether";
  // Skip the descent entirely when portal material is already in hand: a
  // pick that can harvest obsidian, the ten frame blocks themselves, or a
  // lit portal standing in the world (extra.standingPortal — detectPhase
  // passes it the same way the End's exit fountain is passed).
  if (has(["diamond_pickaxe", "netherite_pickaxe"]) || c("obsidian") >= 10 || (extra && extra.standingPortal)) return "portal";
  // three loose diamonds + an iron pick become the pick inside portal prep
  if (c("diamond") >= 3 && has(["iron_pickaxe", "diamond_pickaxe"])) return "portal";
  // The only recorded clear-run died in the diamond shaft (y≈-37, food 6, no
  // sword). The shield+bucket+pick kit is what makes the descent survivable,
  // so it waits until ironCraftPlan is past its first three crafts (shield →
  // bucket → pick; whatever remains is armor/lighter/sword or done). With the
  // kit and no diamond pick/3 diamonds/10 obsidian yet, the diamond run is
  // the reliable fallback — the lava-mold route deadlocks when no site exists.
  const ironKitStep = ironCraftPlan(m).next;
  const ironKitReady = ironKitStep === "armor" || ironKitStep === "flint_and_steel" || ironKitStep === "sword" || ironKitStep === "done";
  if (ironKitReady && has(["iron_pickaxe"])) return "diamond";
  // Kit not descent-ready but a bucket (or its three ingots) is already in
  // the bag — a lava-lake portal needs a bucket, not a diamond pick, so the
  // surface trek stays open instead of forcing an unshielded descent.
  const buckets = c("bucket") + c("water_bucket") + c("lava_bucket");
  if (has(["iron_pickaxe", "netherite_pickaxe"]) && (buckets > 0 || c("obsidian") > 0 || c("iron_ingot") >= 3)) return "portal";
  if (has(["iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"])) return "iron";
  const picks = Object.keys(m).filter((k) => k.includes("pickaxe") && m[k] > 0);
  // A lone stone pick is not the iron gate: 5 cobble on tools used to flip
  // the phase with no furnace and no reserve, and the mine entry then ran a
  // food crisis it could never cook out of. Stay in stone until the whole
  // surface kit exists — pick + blade + furnace + 8 spare cobble.
  if (picks.some((k) => /^stone_pickaxe$/.test(k))) {
    const blade = has(["stone_sword", "stone_axe", "iron_sword", "iron_axe", "diamond_sword", "diamond_axe"]);
    const cobble = c((k) => /^(cobblestone|cobbled_deepslate|blackstone)$/.test(k));
    if (blade && c("furnace") >= 1 && cobble >= 8) return "iron";
    return "stone";
  }
  if (c("iron_ingot") > 0 || c("raw_iron") > 0) return "iron";
  if (picks.length) return "stone";
  return "wood";
}

// Capital phase only counts the overworld ladder (chests sit in the
// overworld); dimension phases stay pocket-driven.
export function capitalGap(invMap, chestMap) {
  const pocket = phaseFromItems(invMap);
  const capital = phaseFromItems(mergeMaps(invMap, chestMap));
  return { pocket, capital, gap: phaseRank(capital) - phaseRank(pocket) };
}

// ---------- risk governor ----------

const RANGED = /skeleton|stray|bogged|pillager|witch|drowned|blaze|ghast|shulker|phantom/;
const NEUTRAL_BY_DAY = /spider/;
export const RISK_LEVELS = ["safe", "low", "mid", "high"];

export function armorPoints(items) {
  const pts = {
    leather_helmet: 1, leather_chestplate: 3, leather_leggings: 2, leather_boots: 1,
    golden_helmet: 2, golden_chestplate: 5, golden_leggings: 3, golden_boots: 1,
    chainmail_helmet: 2, chainmail_chestplate: 5, chainmail_leggings: 4, chainmail_boots: 1,
    iron_helmet: 2, iron_chestplate: 6, iron_leggings: 5, iron_boots: 2,
    diamond_helmet: 3, diamond_chestplate: 8, diamond_leggings: 6, diamond_boots: 3,
    netherite_helmet: 3, netherite_chestplate: 8, netherite_leggings: 6, netherite_boots: 3,
  };
  let s = 0;
  for (const i of items || []) if (i && pts[i.name]) s += pts[i.name];
  return Math.min(20, s);
}

export const isNightTod = (tod) => tod != null && tod >= 12541 && tod < 23460;

// ctx: { tod, surface, hostiles:[{name,d}], hp, food, armor, weapon, shield, heat }
export function assessRisk(ctx) {
  const reasons = [];
  let danger = 0;
  const armor = ctx.armor || 0;
  const mitig = 1 - Math.min(0.6, armor / 20 * 0.6) - (ctx.shield ? 0.1 : 0);
  const night = isNightTod(ctx.tod);
  if (night && ctx.surface !== false) {
    const v = armor >= 10 ? 0.12 : 0.35;
    danger += v;
    reasons.push("night");
  }
  let mob = 0;
  for (const h of ctx.hostiles || []) {
    const n = String(h.name || "");
    if (NEUTRAL_BY_DAY.test(n) && !night) continue;
    const d = Math.max(1, h.d || 99);
    let w = 0;
    if (/creeper/.test(n)) w = d < 6 ? 0.45 : d < 12 ? 0.15 : 0;
    else if (RANGED.test(n)) w = d < 24 ? 0.18 : 0;
    else w = d < 6 ? 0.16 : d < 14 ? 0.08 : 0;
    mob += w;
  }
  if (mob > 0) {
    danger += Math.min(0.6, mob) * mitig;
    reasons.push(`mobs${(ctx.hostiles || []).length}`);
  }
  if (ctx.hp != null) {
    if (ctx.hp <= 6) { danger += 0.4; reasons.push("hp-crit"); }
    else if (ctx.hp <= 12) { danger += 0.15; reasons.push("hp-low"); }
  }
  if (ctx.food != null && ctx.food <= 6) { danger += 0.12; reasons.push("hungry"); }
  if (!ctx.weapon) {
    danger += 0.08;
    reasons.push("unarmed");
    const close = (ctx.hostiles || []).some((h) => {
      const n = String(h.name || "");
      if (NEUTRAL_BY_DAY.test(n) && !night) return false;
      return (h.d || 99) < 12;
    });
    if (close) {
      danger += 0.35;
      reasons.push("unarmed-close");
    }
  }
  if (ctx.heat) {
    danger += Math.min(0.35, ctx.heat * 0.1);
    reasons.push(`heat${ctx.heat}`);
  }
  danger = Math.max(0, Math.min(1, danger));
  const level = danger < 0.25 ? "safe" : danger < 0.45 ? "low" : danger < 0.65 ? "mid" : "high";
  return { danger: Math.round(danger * 100) / 100, level, reasons };
}

// deaths near a point inside a recency window — the heatmap term
export function deathHeat(pts, pos, radius = 24, windowMs = 2 * 3600e3, now = Date.now()) {
  if (!pos) return 0;
  let n = 0;
  for (const p of pts || []) {
    if (!p || !Number.isFinite(p.x)) continue;
    if (p.t && now - p.t > windowMs) continue;
    if (Math.hypot(p.x - pos.x, p.z - pos.z) <= radius) n += 1;
  }
  return n;
}

// ---------- strategy ledger ----------

export const siteKey = (pos, cell = 48) =>
  pos ? `${Math.floor(pos.x / cell)},${Math.floor(pos.z / cell)}` : "?";

export function strategyLoad(bot) {
  const s = readJson(STRATEGY_FILE, {});
  const sp = bot?.spawnPoint;
  if (sp && s.sx != null && Math.hypot(s.sx - sp.x, s.sz - sp.z) >= 32) return { sx: sp.x, sz: sp.z, rec: {}, deaths: [] };
  return {
    sx: s.sx ?? sp?.x ?? null,
    sz: s.sz ?? sp?.z ?? null,
    rec: s.rec || {},
    deaths: Array.isArray(s.deaths) ? s.deaths : [],
  };
}
// long-lived kill rings: >=min ledger deaths within r of each other. The
// 30-min death-zone TTL is right for walking around but wrong for a bed
// anchor — the -208,74 bed was claimed 10min after the zone expired and
// pinned every respawn into the same ring
export function deathClusters(deaths, r = 48, min = 2) {
  const pts = (deaths || []).filter((d) => d && Number.isFinite(d.x) && Number.isFinite(d.z));
  const out = [];
  for (const d of pts) {
    const near = pts.filter((o) => Math.hypot(o.x - d.x, o.z - d.z) < r);
    if (near.length < min) continue;
    const c = { x: near.reduce((a, o) => a + o.x, 0) / near.length, z: near.reduce((a, o) => a + o.z, 0) / near.length, n: near.length };
    if (!out.some((o) => Math.hypot(o.x - c.x, o.z - c.z) < r / 2)) out.push(c);
  }
  return out;
}

export function strategySave(s) {
  writeJson(STRATEGY_FILE, s);
}

// outcome: "ok" | "death" | "timeout" | "fail"
export function strategyRecord(s, goal, method, site, outcome, now = Date.now()) {
  const k = `${goal}|${method}|${site}`;
  const r = s.rec[k] || (s.rec[k] = { ok: 0, death: 0, fail: 0, t: 0 });
  if (outcome === "ok") r.ok += 1;
  else if (outcome === "death") r.death += 1;
  else r.fail += 1;
  r.t = now;
  return r;
}

// a site is spent for a goal once deaths outweigh progress: 3 deaths with
// no success there, or 6 fails. This is what stops "15 deaths in one spot".
export function siteSpent(s, goal, site) {
  let death = 0, fail = 0, ok = 0;
  for (const [k, r] of Object.entries(s.rec || {})) {
    const [g, , st] = k.split("|");
    if (g !== goal || st !== site) continue;
    death += r.death; fail += r.fail; ok += r.ok;
  }
  return death >= 3 + ok * 2 || fail >= 6 + ok * 3;
}

// expected-cost pick: base cost × (1 + penalty per recorded failure),
// skipping methods whose preconditions fail
export function pickMethod(s, goal, methods) {
  let best = null;
  for (const m of methods) {
    if (m.available === false) continue;
    let death = 0, fail = 0, ok = 0;
    for (const [k, r] of Object.entries(s?.rec || {})) {
      const [g, meth] = k.split("|");
      if (g !== goal || meth !== m.name) continue;
      death += r.death; fail += r.fail; ok += r.ok;
    }
    const cost = (m.cost || 1) * (1 + death * 0.8 + fail * 0.3) / (1 + ok * 0.5);
    if (!best || cost < best.cost) best = { name: m.name, cost };
  }
  return best;
}

// ---------- readiness gates ----------

export function readiness(goal, m, armor) {
  const c = (re) => Object.entries(m).filter(([k]) => re.test(k)).reduce((s, [, v]) => s + v, 0);
  const missing = [];
  const need = (cond, what) => { if (!cond) missing.push(what); };
  const food = c(/^(bread|cooked_\w+|baked_potato|golden_carrot|apple|carrot|melon_slice|pumpkin_pie|cookie)$/);
  const blocks = c(/^(cobblestone|cobbled_deepslate|dirt|netherrack|blackstone|stone|deepslate|andesite|diorite|granite|tuff|stone_bricks|end_stone)$/);
  const sword = c(/_(sword|axe)$/) > 0;
  const pick = c(/^(iron|diamond|netherite)_pickaxe$/) > 0;
  if (goal === "nether") {
    need(armor >= 7, "armor>=7");
    need(sword, "weapon");
    need(pick, "iron+pickaxe");
    need(food >= 10, "food>=10");
    need(blocks >= 32, "blocks>=32");
    need(c(/^golden_(helmet|chestplate|leggings|boots)$/) > 0 || c(/^gold_ingot$/) >= 5, "gold armor piece");
  } else if (goal === "end") {
    need(c(/^ender_eye$/) >= 2, "eyes>=2 spare");
    need(armor >= 10, "armor>=10");
    need(sword, "weapon");
    need(food >= 16, "food>=16");
    need(blocks >= 64, "blocks>=64");
    need((c(/^bow$/) > 0 && c(/^arrow$/) >= 32) || c(/_bed$/) >= 4, "bow+32 arrows or 4 beds");
  }
  return { ready: missing.length === 0, missing };
}

// ---------- stronghold triangulation ----------

// Two eye throws from separated points → stronghold xz. Rays nearly
// parallel (<~3°) or crossing behind a thrower are rejected: they put the
// estimate thousands of blocks off.
export function intersectRays(r1, r2) {
  if (!r1 || !r2) return null;
  const det = -r1.dx * r2.dz + r2.dx * r1.dz;
  if (Math.abs(det) < 0.05) return null;
  const bx = r2.x - r1.x;
  const bz = r2.z - r1.z;
  const t1 = (-bx * r2.dz + r2.dx * bz) / det;
  const t2 = (r1.dx * bz - r1.dz * bx) / det;
  if (t1 <= 0 || t2 <= 0) return null;
  return { x: r1.x + r1.dx * t1, z: r1.z + r1.dz * t1, t1, t2 };
}

// side step for the second throw: perpendicular to the first ray
export function perpendicularPoint(r, dist = 100) {
  return { x: r.x - r.dz * dist, z: r.z + r.dx * dist };
}

// point `dist` along a ray's own bearing — the "walk toward the target" leg
export function rayPoint(r, dist = 100) {
  return { x: r.x + r.dx * dist, z: r.z + r.dz * dist };
}

// How many eyes the kit should end at: the frame takes ≤12, triangulation
// throws cost a few (80% recovered), and the end gate wants 2 spares — but
// never more than the pearl stock can actually convert into eyes.
export function eyeCraftTarget(eyes, pearls, cap = 14) {
  const target = Math.min(cap, Math.max(0, eyes || 0) + Math.max(0, pearls || 0));
  return { target, powderNeed: Math.max(0, target - (eyes || 0)) };
}

// Portal-room corridor sweep: which candidate block position to walk next.
// Least-visited 8m cell wins, distance breaks ties — the old uniform-random
// brick pick re-chose the entry room indefinitely. `visits` is a
// {cellKey: count} map the caller mutates; pure so selftest pins the ordering.
export function roomScanTarget(cands, visits, from, cell = 8) {
  const key = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  let best = null;
  let bestScore = Infinity;
  for (const c of cands || []) {
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
    const v = visits?.[key(c.x, c.z)] || 0;
    const d = from ? Math.hypot(c.x - from.x, c.z - from.z) : 0;
    const score = v * 1000 + d;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

// ---------- structure memory ----------
// Found structures (fortress, bastion, stronghold fix) outlive death and
// restart: the corpse-run kit walks straight back instead of re-scouting.
const SITES_FILE = path.join(LOGS, "sites.json");
export function sitesLoad(bot, kind) {
  const a = readJson(SITES_FILE, []);
  return (Array.isArray(a) ? a : []).filter((e) => e && e.kind === kind && sameWorld(bot, e));
}
export function sitesAdd(bot, kind, pos) {
  if (!pos) return;
  const a = readJson(SITES_FILE, []);
  const list = Array.isArray(a) ? a : [];
  if (list.some((e) => e.kind === kind && Math.hypot(e.x - pos.x, e.z - pos.z) < 48)) return;
  const sp = bot?.spawnPoint;
  list.push({ kind, x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z), sx: sp?.x ?? null, sz: sp?.z ?? null, t: Date.now() });
  writeJson(SITES_FILE, list.slice(-100));
}

// Systematic scouting: spokes around an origin at growing radius instead of
// random 40-block hops (random walk covers area ~√t; spokes cover it ~t).
export function sweepTarget(origin, k, leg = 48, spokes = 8) {
  const ring = Math.floor(k / spokes) + 1;
  const ang = ((k % spokes) / spokes) * Math.PI * 2 + (ring % 2 ? 0 : Math.PI / spokes);
  return { x: Math.round(origin.x + Math.cos(ang) * ring * leg * 1.5), z: Math.round(origin.z + Math.sin(ang) * ring * leg * 1.5) };
}

// ---------- legitimate endgame routing ----------
// Fortress brickwork, the blaze-spawner room, and the wart farm. Bastions
// are blackstone, so this set does not pull the bot into a piglin base.
export function fortressKind(name) {
  const n = String(name || "");
  // 1.21 names the mob cage plain "spawner" — blaze_spawner/mob_spawner are
  // the older aliases persisted sites may still carry. Kind is "spawner" for
  // all of them; WHICH mob lives inside needs the block's entity data.
  if (/^(spawner|blaze_spawner|mob_spawner)$/.test(n)) return "spawner";
  if (n === "nether_wart" || /^nether_brick/.test(n) || n === "nether_bricks") return "fortress";
  return null;
}

// Warped forest = endermen (pearls, any time). Crimson forest = piglins
// (gold barter). Nether wart BLOCK is the crimson tree crown, not the
// fortress crop (that one is nether_wart).
export function netherBiomeSteer(name) {
  const n = String(name || "");
  if (n === "warped_nylium" || /^warped_/.test(n)) return "enderman";
  if (n === "nether_wart_block" || n === "crimson_nylium" || /^crimson_/.test(n)) return "piglin";
  return null;
}

// 1.13+ eye is a boolean block state. Pre-flattening metadata stored the
// eye in bit 0x4. A filled frame must not eat another eye.
export function frameHasEye(block) {
  if (!block || block.name !== "end_portal_frame") return false;
  const props = block.stateProperties || block.getProperties?.() || {};
  // 1.13+ state wins over legacy metadata. A live 1.21 frame can still
  // carry a numeric metadata that would look "filled" on its own.
  if ("eye" in props) return props.eye === true || props.eye === "true" || props.eye === 1 || props.eye === "1";
  const meta = block.metadata;
  if (typeof meta === "number" && meta >= 4) return true;
  return false;
}
export function frameNeedsEye(block) {
  return !!block && block.name === "end_portal_frame" && !frameHasEye(block);
}

// One predicate for "the fortress is done": ~7 rods bank 14+ powder — the
// 12-eye frame plus margin for thrown eyes that shatter (~20%) and the rod
// that lands in lava. Rods count at their 2:1 powder yield; eyes already
// crafted are spent powder. The phase ladder and the in-nether intent must
// agree on this number or they fight over when to leave.
export function blazeStockReady(rods, powder, eyes = 0) {
  return eyes >= 12 || rods * 2 + powder + eyes >= 14;
}

// The spawner block entity names its mob three ways across versions:
// SpawnData.entity.id (1.20.5+), bare SpawnData.id (older), or the first
// SpawnPotentials entry. Tagged (unsimplified) NBT wraps the string in
// { value } — without the unwrap the id reads "[object Object]", which is
// truthy and non-"blaze", so a real blaze cage would be rejected AND the
// brickwork fallback skipped. "" means the chunk never sent the entity.
export function spawnerEntityId(be) {
  const raw = be?.SpawnData?.entity?.id ?? be?.SpawnData?.id ?? be?.SpawnPotentials?.[0]?.data?.entity?.id ?? "";
  return String(typeof raw === "object" && raw !== null ? raw.value ?? "" : raw);
}

export function blazeIntent(ctx) {
  if (blazeStockReady(ctx.rods || 0, ctx.powder || 0, ctx.eyes || 0)) return "enough";
  if (ctx.blazeNear) return "fight";
  if (ctx.spawnerNear) return "camp_spawner";
  if (ctx.fortressNear) return "enter_fortress";
  return "sweep";
}

// Pearls are bought (piglin barter) or hunted (enderman). No commands.
// Nuggets from nether gold ore craft 9:1 into the ingot barter wants.
export function pearlIntent(ctx) {
  const pearls = (ctx.pearls || 0) + (ctx.eyes || 0);
  if (pearls >= 12) return "enough";
  if (ctx.endermanNear && ((ctx.armor || 0) >= 7 || (ctx.health || 0) >= 16)) return "hunt";
  const nether = /nether/i.test(ctx.dim || "");
  const ingots = (ctx.gold || 0) + Math.floor((ctx.nuggets || 0) / 9);
  // loose nuggets convert before either plan prices them in: gold 1-3 plus
  // nuggets used to barter-route forever, never affording the gold piece
  if (nether && (ctx.nuggets || 0) >= 9 && (ctx.gold || 0) < (ctx.helmet ? 1 : 4)) return "craft_ingot";
  // any gold armor piece pacifies piglins; golden_boots is cheapest at 4 —
  // bartering without one just feeds a hostile mob
  if (nether && ingots >= 1 && (ctx.helmet || ingots >= 4)) {
    return ctx.piglinNear ? "barter" : "find_piglin";
  }
  if (nether && ctx.warpedNear) return "seek_enderman";
  // can't barter (no gold) or can't pacify (<4 toward boots): dig for it
  if (nether && ingots < (ctx.helmet ? 1 : 4)) return "mine_gold";
  if (nether && ctx.crimsonNear && ingots >= 1) return "find_piglin";
  if (!nether && ctx.night && (ctx.armor || 0) < 7) return "shelter";
  if (!nether && ctx.night) return "scout_night";
  return "scout";
}

// What the dragon kit can be crafted from the pocket right now.
// Sticks are reserved for the bow before arrows are planned.
// Beds need 3 wool of ONE colour plus 3 planks.
export function bedCraftFromWool(m) {
  let best = null;
  for (const [k, v] of Object.entries(m || {})) {
    if (!/_wool$/.test(k)) continue;
    if (!best || v > best.count) best = { wool: k, count: v, bed: k.replace(/_wool$/, "_bed") };
  }
  if (!best || best.count < 3) return null;
  const planks = Object.entries(m).filter(([k]) => /_planks$/.test(k)).reduce((s, [, v]) => s + v, 0);
  const haveBeds = Object.entries(m).filter(([k]) => /_bed$/.test(k)).reduce((s, [, v]) => s + v, 0);
  const can = Math.min(Math.floor(best.count / 3), Math.floor(planks / 3));
  const need = Math.max(0, 4 - haveBeds);
  if (can < 1 || need < 1) return null;
  return { item: best.bed, count: Math.min(can, need) };
}

export function endKitCrafts(m) {
  const out = [];
  const bow = (m.bow || 0) > 0;
  const arrows = m.arrow || 0;
  let sticks = m.stick || 0;
  const string = m.string || 0;
  const flint = m.flint || 0;
  const feather = m.feather || 0;
  if (!bow && string >= 3 && sticks >= 3) {
    out.push({ item: "bow", count: 1 });
    sticks -= 3;
  }
  const batches = Math.min(flint, sticks, feather);
  if ((bow || out.some((x) => x.item === "bow")) && arrows < 32 && batches >= 1) {
    out.push({ item: "arrow", count: Math.min(batches * 4, 32 - arrows) });
  }
  const bed = bedCraftFromWool(m);
  if (bed) out.push({ item: bed.item, count: bed.count });
  return out;
}

// --- Nether traversal safety, kept pure so selftest can pin them --------

// Blocks that burn or cut on contact — the cells a step may never occupy
// and the floors a bridge line may never hang over. Water is absent on
// purpose: a wet march costs time, lava costs the run.
export function hotBlockName(name) {
  return /^(lava|fire|soul_fire|magma_block)$/.test(String(name || ""));
}

// Nether mobs worth a reaction from movement code. ghast heads the list —
// its fireball is the block-breaker that turns a netherrack bridge leg
// over the lake into a lava death. piglin/zombified_piglin stay neutral:
// one swing pulls the whole herd, and gold already buys the peace.
const NETHER_HOSTILE_LIST = /^(ghast|hoglin|zoglin|piglin_brute|wither_skeleton|skeleton|magma_cube|blaze)$/;
export function netherHostile(name) {
  return NETHER_HOSTILE_LIST.test(String(name || ""));
}

// Classify the column a walker could occupy next, scanned top-down from
// feet level: "solid" the cell already has substance, "drop" open over a
// survivable floor inside depth, "hot" the landing burns (lava/fire/
// magma), "void" nothing lands inside depth. blockAt(x,y,z) is injected —
// bot.blockAt.bind(bot) in the field, a map lookup in tests — and unread
// cells count as air, so an unloaded chunk can't convict a ledge.
export function columnScan(blockAt, x, y, z, depth = 4) {
  for (let dy = 0; dy <= depth; dy++) {
    const name = String(blockAt(x, y - dy, z)?.name || "air");
    if (name === "fire" || name === "soul_fire") return "hot";
    if (/^(air|cave_air|void_air|short_grass|tall_grass|snow|vine)$/.test(name)) continue;
    if (name === "lava" || name === "magma_block") return "hot";
    return dy === 0 ? "solid" : "drop";
  }
  return "void";
}

// Line-of-sight for hostile reactions: entities load through walls, so a
// cave pack sealed behind stone would otherwise win every "nearest threat"
// scan (the stairwayUp seal-rotate softlock at y=17, and runs 073723/074734
// where the combat reflex ground four 10s hit-watches into the wall between
// it and "spider 23"). A cheap half-block segment ray from eye height to
// chest height — any full cube on the line means no shot and no swing.
// Unloaded cells count as air: an unread chunk can't convict a target.
// Shared by the combat reflex, boundedCombat, and the climb/burrow helpers.
export function hasLosTo(bot, targetPos) {
  const from = bot.entity?.position?.offset(0, 1.4, 0);
  if (!from || !targetPos) return false;
  const to = targetPos.offset(0, 1.0, 0);
  const d = to.minus(from);
  const len = d.norm();
  const steps = Math.ceil(len * 2);
  for (let i = 1; i < steps; i++) {
    const p = from.plus(d.scaled(i / steps)).floored();
    const b = bot.blockAt(p);
    if (b && b.boundingBox === "block") return false;
  }
  return true;
}
