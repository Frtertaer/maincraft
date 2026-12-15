/**
 * A tiny contextual bandit for player-level recovery choices. It learns only
 * counts; an explicit directory opts into transfer across sequential trials.
 */
import fs from "node:fs";
import path from "node:path";
import minecraftData from "minecraft-data";

const validDimensions = new Set(["overworld","the_nether","the_end","unknown"]);
const validBiomes = new Set(["unknown",...Object.keys(minecraftData("1.21.1").biomesByName)]);
const validHazards = new Set(["water","lava","low_health","hungry","confined","open","unknown"]);
const strategies = new Set(["pickup","sidestep","explore","pocket"]);
const emptyContext = "unknown:unknown:unknown";

export const milestones = new Map([
  ["wood", /(_log|_stem|_planks|pickaxe|crafting_table|stick)$/],
  ["stone", /(cobblestone|cobbled_deepslate|stone_pickaxe|stone_axe|furnace)$/],
  ["iron", /^(raw_iron|iron_ore|deepslate_iron_ore|iron_ingot|iron_pickaxe|coal|charcoal|furnace)$/],
  ["diamond", /^diamond($|_pickaxe)/],
  ["portal", /^(obsidian|flint|flint_and_steel|fire_charge|diamond_pickaxe|water_bucket|lava_bucket)$/],
  ["blaze", /^blaze_(powder|rod)$/], ["nether", /^(obsidian|flint_and_steel)$/],
  ["pearls", /^ender_(pearl|eye)$/], ["eyes", /^ender_eye$/], ["stronghold", /^ender_eye$/]
]);


// Portal preparation delegates to phaseIron. Keep the highest useful stock,
// refined stock, and vessel stage for this client only. Already satisfied
// requirements credit their cost so spending an ingot cannot reset the bar.
const portalBest=new WeakMap();
function portalMetal(bot,inventory,items) {
  let raw=0, ingots=0, bucket=false;
  for (const i of inventory) {
    if (i.name==="iron_ingot") ingots+=i.count;
    if (["raw_iron","iron_ore","deepslate_iron_ore"].includes(i.name)) raw+=i.count;
    if (i.name==="bucket" && i.count>0) bucket=true;
  }
  const vessel=bucket || items.get("water_bucket")>0 || items.get("obsidian")>=10;
  const igniter=items.get("flint_and_steel")>0 || items.get("fire_charge")>0;
  const paid=(vessel?3:0)+(igniter?1:0);
  const old=portalBest.get(bot) || [0,0,0];
  const next=[Math.min(4,paid+ingots+raw),Math.min(4,paid+ingots),Number(vessel)]
    .map((n,i)=>Math.max(n,old[i]));
  portalBest.set(bot,next);
  return next;
}

export function snapshot(bot, phase, state) {
  const items = new Map();
  const inventory=bot.inventory.items();
  for (const i of inventory) {
    if (milestones.get(phase)?.test(i.name)) items.set(i.name, (items.get(i.name)||0)+i.count);
  }
  const result={phase, dim:bot.game?.dimension, items, pos:bot.entity.position.floored()};
  if (phase==="portal" && result.dim==="overworld" && !state?.frame && !state?.portal)
    result.metal=portalMetal(bot,inventory,items);
  return result;
}

export function advanced(before, after) {
  if (before.dim !== after.dim) return true;
  if (before.phase !== after.phase) {
    const order = [...milestones.keys(), "end", "dragon", "clear"];
    return order.indexOf(after.phase) > order.indexOf(before.phase);
  }
  if (before.metal && after.metal?.some((n,i)=>n>before.metal[i])) return true;
  for (const [name,n] of after.items) if (n > (before.items.get(name)||0)) return true;
  return false;
}

export function recoveryContext(bot, confined) {
  const dim = String(bot.game?.dimension).replace(/^minecraft:/,"").replace(/^nether$/,"the_nether");
  const biome = bot.blockAt(bot.entity.position.floored(),false)?.biome?.name;
  const hazard = bot.entity.isInLava ? "lava" : bot.entity.isInWater ? "water" :
    bot.health<=8 ? "low_health" : bot.food<=8 ? "hungry" : confined ? "confined" : "open";
  return [validDimensions.has(dim) ? dim : "unknown",
          validBiomes.has(biome) ? biome : "unknown", hazard].join(":");
}

function validKey(key) {
  const [phase,action,dim,biome,hazard,...other]=key.split(":");
  return other.length===0 && milestones.has(phase) && strategies.has(action) &&
    validDimensions.has(dim) && validBiomes.has(biome) && validHazards.has(hazard);
}

function optInFile() {
  const dir=process.env.HARDCORE_MEMORY_DIR?.trim();
  return dir ? path.resolve(dir,"hardcore-recovery-v2.json") : null;
}

export class RecoveryMemory {
  constructor(file = optInFile(), log = () => {}) {
    this.file = file;
    this.log = log;
    this.counts = new Map();
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const [key,v] of Object.entries(raw)) {
        if (!validKey(key) || !Number.isSafeInteger(v?.trials) || v.trials < 1 ||
            v.trials > 1e7 || !Number.isSafeInteger(v?.wins) || v.wins < 0 || v.wins > v.trials) continue;
        this.counts.set(key,{trials:v.trials,wins:v.wins});
      }
    } catch (e) { if (e.code !== "ENOENT") log("[guard] ignoring unreadable recovery memory"); }
  }

  score(phase, action, context=emptyContext) {
    const {wins,trials} = this.counts.get([phase,action,context].join(":")) || {wins:0,trials:0};
    // Beta(1,1) posterior mean + modest exploration bonus.
    return (wins+1)/(trials+2) + 0.18/Math.sqrt(trials+1);
  }

  observe(phase, action, won, context=emptyContext) {
    const key = [phase,action,context].join(":");
    if (!validKey(key)) return;
    const prev = this.counts.get(key) || {wins:0,trials:0};
    this.counts.set(key,{trials:prev.trials+1,wins:prev.wins+(won?1:0)});
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file),{recursive:true});
      const tmp = this.file+"."+process.pid+".tmp";
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.counts))+"\n", {mode:0o600});
      fs.renameSync(tmp,this.file);
    } catch (e) { this.log("[guard] memory remains in-process: "+e.code); }
  }
}
