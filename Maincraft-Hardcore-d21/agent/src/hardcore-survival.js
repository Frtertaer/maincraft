/**
 * Single-life guard. Only observes the Mineflayer client: no commands, map
 * files, world seeds or external inference. A failed recovery is an
 * observation, not an instruction to keep doing the same thing indefinitely.
 */
import { inNether, netherWalk } from "./hardcore-primitives.js";
import { markTurn } from "./hardcore-stall.js";
import { RecoveryMemory, milestones, snapshot, advanced, recoveryContext } from "./hardcore-memory.js";
import { setTimeout as sleep } from "node:timers/promises";
import pkgPathfinder from "mineflayer-pathfinder";
export { RecoveryMemory };

const cardinal = [[1,0], [0,1], [-1,0], [0,-1]];
const hazards = new Set(["lava", "fire", "soul_fire", "cactus", "powder_snow",
  "magma_block", "campfire", "soul_campfire", "sweet_berry_bush", "pointed_dripstone", "wither_rose"]);
const stable = b => b?.boundingBox === "block" && !hazards.has(b.name) &&
  !/(_fence|_wall|_fence_gate|_trapdoor|_door)$/.test(b.name);
const clear = b => b?.boundingBox === "empty" && !hazards.has(b.name) && b.name !== "water";
const bodyFits = (bot,p) => stable(bot.blockAt(p.offset(0,-1,0))) &&
  clear(bot.blockAt(p)) && clear(bot.blockAt(p.offset(0,1,0)));
const foodPoints = new Map(Object.entries({
  cooked_beef:8, cooked_porkchop:8, cooked_mutton:6, cooked_chicken:6, cooked_salmon:6,
  cooked_cod:5, cooked_rabbit:5, baked_potato:5, bread:5, golden_carrot:6, apple:4,
  pumpkin_pie:8, mushroom_stew:6, rabbit_stew:10, beetroot_soup:6, beef:3, porkchop:3,
  carrot:3, melon_slice:2, sweet_berries:2, glow_berries:2, cod:2, salmon:2,
  mutton:2, rabbit:3, beetroot:1, potato:1, dried_kelp:1
}));
const emergencyFood = /^(enchanted_)?golden_apple$/;
const stock = b => b.inventory.items().reduce((s,i)=>s+(foodPoints.get(i.name)||0)*i.count,0);
const provisionGoal = 12; // Hunger points in inventory, not the current bar.
const earlyPhases = new Set(["wood","stone","iron","diamond","portal"]);
const mobDanger = new Set(["zombie","zombie_villager","drowned","husk","skeleton",
  "stray","spider","wither_skeleton","cave_spider","pillager","blaze","magma_cube",
  "piglin_brute","hoglin","witch","vindicator"]);

function awaitingFrame(bot, phase, state) {
  if (phase!=="portal" || bot.game.dimension!=="overworld" || state?.frame || state?.portal)
    return false;
  const stacks=bot.inventory.items();
  return stacks.some(i=>i.name==="flint_and_steel"||i.name==="fire_charge") &&
    stacks.reduce((sum,i)=>sum+(i.name==="obsidian"?i.count:0),0)>=10;
}

export function chooseFood(items, food, health) {
  const special = items.find(i => emergencyFood.test(i.name)) || null;
  if (health <= 6 && special) return special;
  if (food >= 20 || (food > 16 && health >= 20)) return null;
  const candidates = items.filter(i => foodPoints.has(i.name));
  // Minimize waste while refilling as many missing points as possible.
  const value = i => 2 * Math.min(foodPoints.get(i.name), 20-food) - foodPoints.get(i.name);
  return candidates.sort((a,b) => value(b)-value(a))[0] || (food <= 6 ? special : null);
}

function unsafeDig(bot, target) {
  const p = target?.position;
  const me = bot.entity?.position;
  if (!me || !p) return false;
  const above = bot.blockAt(p.offset(0,1,0));
  if (above?.name === "lava" || /^(red_sand|sand|gravel|.*_concrete_powder|.*anvil|dragon_egg)$/.test(above?.name)) return true;
  if (cardinal.some(([x,z]) => bot.blockAt(p.offset(x,0,z))?.name === "lava")) return true;
  // Protect the player's support footprint, not just the centre of its feet.
  if (Math.abs(me.x-p.x-0.5) < 0.8 && Math.abs(me.z-p.z-0.5) < 0.8 &&
      me.y > p.y && me.y-p.y < 1.6) return !stable(bot.blockAt(p.offset(0,-1,0)));
  return false;
}

function visible(bot, e) {
  const from = bot.entity.position.offset(0,1.55,0);
  const delta = e.position.offset(0,Math.min(1,(e.height||1)/2),0).minus(from);
  const range = delta.norm();
  return range < 0.1 || !bot.world?.raycast?.(from, delta.unit(), range);
}

// Keep an already started native bite private to the survival turn when
// the library completes on a same-slot stack gain rather than eating.
async function starvationBite(guard,phase,meal) {
  const b=guard.bot,c=b._client,actor=b.entity,world=b.world;
  const slot=b.quickBarSlot+36;
  const status=()=>guard.active() && !guard.emergency && b.isAlive===true &&
    b.entity===actor && b.world===world && b._client===c && b.game.dimension==="overworld" &&
    b.quickBarSlot+36===slot && !b.currentWindow && !b.inventory.selectedItem &&
    !b.pathfinder?.goal && !b.targetDigBlock && b.heldItem?.name===meal.name;
  if (b.version!=="1.21.1" || !["wood","stone","iron"].includes(phase) ||
      b.food!==0 || b.health>4 || !["bread","carrot","apple"].includes(meal.name) || b.heldItem!==meal ||
      meal.components?.length!==0 || meal.removedComponents?.length!==0 ||
      typeof c?.on!=="function" || typeof c?.off!=="function" || b.usingHeldItem ||
      actor.onGround!==true || actor.isInWater || actor.isInLava || meal.count<2 ||
      actor.velocity?.x!==0 || actor.velocity?.z!==0 || b.jumpQueued!==false ||
      ["forward","back","left","right","jump","sprint","sneak"].some(k=>b.getControlState(k)) ||
      b.inventory.slots[slot]!==meal || !status()) return null;
  const initialCount=meal.count;
  let wake,ended=false,expired=false,seenFood=false,spent=false,grew=false,finished=false,knownCount=initialCount;
  const plain=item=>item?.type===meal.type && item.name===meal.name &&
    item.components?.length===0 && item.removedComponents?.length===0;
  const expectedFood=foodPoints.get(meal.name);
  const notify=()=>{const ready=wake;wake=null;ready?.();};
  const end=()=>{ended=true;notify();};
  const current=()=>!ended && finished && seenFood && spent && status() &&
    b.food===expectedFood && b.inventory.slots[slot]?.count===knownCount-1;
  const match=()=>{if(current()) notify();};
  const health=data=>{
    if (!(data.health>0) || !status()) return end();
    seenFood=finished && data.food===expectedFood;
    match();
  };
  const slotUpdate=data=>{
    if (data.windowId!==0 || !status()) return;
    if (data.slot!==undefined && data.slot!==slot) return;
    if (data.items!==undefined && (!Array.isArray(data.items) || data.items.length!==46)) return;
    const here=b.inventory.slots[slot];
    if (!plain(here) || !Number.isInteger(here.count)) return end();
    if (here.count>knownCount) {
      grew=true;knownCount=here.count;finished=false;seenFood=false;spent=false;
    } else spent=finished && here.count===knownCount-1;
    match();
  };
  const tick=()=>{if(!status()) end();};
  const packets=["open_window","open_horse_window","close_window","respawn"];
  const wrongHand=p=>{if(p.slot+36!==slot) end();};
  const held=item=>{if (!plain(item) || b.quickBarSlot+36!==slot) end();};
  const finish=p=>{
    if (!ended && grew && p.entityId===actor.id && p.entityStatus===9 && status()) finished=true;
  };
  const events=["game","death","end","forcedMove"];
  for (const k of packets) c.on(k,end);
  for (const k of events) b.on(k,end);
  c.on("held_item_slot",wrongHand);c.on("entity_status",finish);
  c.on("set_slot",slotUpdate);c.on("window_items",slotUpdate);c.on("update_health",health);
  b.on("physicsTick",tick);
  b.on("heldItemChanged",held);
  const timer=setTimeout(()=>{expired=true;notify();},2500); // Never extend Mineflayer's existing consume deadline.
  try {
    await b.consume();
    if (!grew) return b.food>0 || (b.heldItem?.count||0)<initialCount;
    while (!ended && !expired && status()) {
      if (current()) return true;
      await new Promise(r=>{wake=r;});
    }
    return false;
  } finally {
    clearTimeout(timer);
    b.off("physicsTick",tick);
    b.off("heldItemChanged",held);
    c.off("held_item_slot",wrongHand);c.off("entity_status",finish);
    c.off("set_slot",slotUpdate);c.off("window_items",slotUpdate);c.off("update_health",health);
    for (const k of packets) c.off(k,end);
    for (const k of events) b.off(k,end);
  }
}

export class HardcoreSurvival {
  constructor({bot, combat, state, log = () => {}, memoryPath, now = Date.now}) {
    this.bot = bot;
    this.combat = combat;
    this.state = state;
    this.log = log;
    this.now = now;
    this.memory = new RecoveryMemory(memoryPath,log);
    this.running = false;
    this.dead = false;
    this.stale = 0;
    this.nextCheck = this.nextFood = this.nextForage = 0;
    this.recent = [];
    this.visited = new Set();
    this.portalCuts = new Set();
    this.dropCooldown = new Map();
    this.harvestCooldown = new Map();
    this.data = {rescues:0, vetoes:0, stalls:0, recoveries:0, improvements:0,
                 meals:0, forages:0, successfulForages:0, foodGained:0, armor:0, shieldHolds:0};
    this.onDeath = () => {this.dead = true; this.stop();};
    this.onEnd = () => this.stop();
    this.onTick = () => {
      if (!this.active() || this.now() < this.nextCheck) return;
      this.nextCheck = this.now()+125;
      try { this.watch(); } catch (e) { this.log("[guard] monitor: "+e.message); }
    };
  }

  active() {
    return this.running && !this.dead && !!this.bot.entity && this.bot.health > 0;
  }

  status() {
    const foodReserve=stock(this.bot);
    // Ask the normal supply planner *before* committing the obsidian. A
    // partially built frame is not disposable and must not trigger a detour.
    const needsProvisions=foodReserve<provisionGoal && awaitingFrame(this.bot,this.phase,this.state);
    return {active:this.active(),emergency:this.emergency||null,stalledSteps:this.stale,
      pendingRecovery:this.pending?.action||null,hp:this.bot.health,food:this.bot.food,
      oxygen:this.bot.oxygenLevel, foodPoints:foodReserve, needsProvisions,
      needsFood:needsProvisions || (this.bot.food<=16 && foodReserve===0)};
  }

  canDig(target) {
    return this.active() && !this.emergency && !!target?.position && !unsafeDig(this.bot,target);
  }

  start() {
    if (this.running || this.dead) return;
    this.running = true;
    const b = this.bot, m = b.pathfinder.movements;
    // collectblock otherwise replaces the profile on every call, disabling
    // both dontCreateFlow and dontMineUnderFallingBlock in the process.
    if (b.collectBlock) {
      this.originalCollect = b.collectBlock.movements;
      b.collectBlock.movements = null;
    }
    const fields = {allowParkour:false, maxDropDown:2, infiniteLiquidDropdownDistance:false,
                    dontCreateFlow:true, dontMineUnderFallingBlock:true};
    this.originalMovement = Object.fromEntries(Object.keys(fields).map(k=>[k,m[k]]));
    this.originalMovement.blocksToAvoid = m.blocksToAvoid;
    this.originalMovement.exclusionAreasStep = m.exclusionAreasStep;
    Object.assign(m, fields, {blocksToAvoid:new Set(m.blocksToAvoid)});
    // blocksToAvoid is checked only for passable blocks. A solid magma block
    // would otherwise be considered perfectly good floor by pathfinder.
    m.exclusionAreasStep = [...(m.exclusionAreasStep||[]), block => {
      if (!block?.position || hazards.has(block.name)) return 101;
      if (block.boundingBox !== "empty") return 0;
      const floor = b.blockAt(block.position.offset(0,-1,0),false);
      return hazards.has(floor?.name) ? 101 : 0;
    }];
    for (const name of hazards) {
      const id = b.registry.blocksByName[name]?.id;
      if (id !== undefined) m.blocksToAvoid.add(id);
    }
    this.movements = m;
    this.originalDig = b.dig;
    this.checkedDig = async (target,...args) => {
      if (!this.active()) throw Error("hardcore run inactive");
      if (!this.canDig(target)) {
        this.data.vetoes++;
        throw Error("unsafe dig: "+target?.name+" "+target?.position);
      }
      return this.originalDig.call(b,target,...args);
    };
    b.dig = this.checkedDig;
    this.combat?.setTargetVisibility?.(e=>!!e?.position && this.active() && visible(b,e));
    b.on("death",this.onDeath);
    b.on("end",this.onEnd);
    b.on("physicsTick",this.onTick);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    const b = this.bot;
    b.off("physicsTick",this.onTick);
    b.off("death",this.onDeath);
    b.off("end",this.onEnd);
    this.cancelRoute();
    this.release();
    this.combat?.setSurvivalOverride?.(false);
    this.combat?.setTargetVisibility?.(null);
    // An external interruption or a network drop is not a failed choice.
    if (this.pending && this.dead) this.reward(false);
    this.pending = null;
    Object.assign(this.movements,this.originalMovement);
    if (b.collectBlock) b.collectBlock.movements = this.originalCollect;
    if (b.dig === this.checkedDig) b.dig = this.originalDig;
  }

  stats() { return {...this.data, stale:this.stale, transfer:!!this.memory.file, experience:Object.fromEntries(this.memory.counts)}; }

  cancelRoute() {
    const b = this.bot;
    this.tracked = null;
    if (b.pathfinder?.goal) b.pathfinder.setGoal(null);
    if (b.targetDigBlock) b.stopDigging();
  }

  release() {
    if (!this.emergency) return;
    this.releaseShield();
    this.bot.clearControlStates();
    this.emergency = null;
    this.combat?.setSurvivalOverride?.(!!this.eating);
  }

  releaseShield() {
    if (!this.shieldRaised) return;
    this.shieldRaised=false;
    this.bot.deactivateItem();
  }

  // Surface laterally if a low ceiling blocks a vertical ascent. Likewise
  // head for a loaded shore instead of jumping in place in open lava.
  swimExit(fluid) {
    const b = this.bot, p = b.entity.position.floored();
    let best;
    for (const [x,z] of cardinal) for (let d=1;d<=8;d++) {
      const at = p.offset(d*x,0,d*z);
      const feet = b.blockAt(at), head = b.blockAt(at.offset(0,1,0));
      const passable = q => q?.name===fluid || clear(q);
      if (bodyFits(b,at) || bodyFits(b,at.offset(0,1,0)) ||
          (feet?.name==="water" && clear(head))) {
        if (!best || d < best.d) best={x,z,d};
        break;
      }
      if (!passable(feet) || !passable(head)) break;
    }
    return best;
  }

  // Never run blindly into unloaded chunks or off a cliff. For immediate
  // escapes prefer a level, clear two-block runway pointing away from danger.
  runway(threat,others=[]) {
    const b = this.bot, p = b.entity.position.floored();
    let best;
    const origin=p.offset(0.5,0,0.5);
    // Do not exchange one immediate threat for a closer second one.
    const unsafe = spot => others.some(e=>spot.distanceTo(e.position)<3.5 &&
      spot.distanceTo(e.position)<origin.distanceTo(e.position));
    for (const [x,z] of cardinal) {
      for (const dy of [0,1,-1]) {
        const next = p.offset(x,dy,z);
        if (!bodyFits(b,next)) continue;
        if (dy>0 && !clear(b.blockAt(p.offset(0,2,0)))) continue;
        const centre=next.offset(0.5,0,0.5);
        const gain = threat ? centre.distanceTo(threat.position) - origin.distanceTo(threat.position) : 1;
        if (gain < 0.05 || unsafe(centre)) continue;
        const extra = bodyFits(b,next.offset(x,0,z)) && !unsafe(centre.offset(x,0,z));
        const score = gain+(extra ? 0.4 : 0)-Math.abs(dy)*0.1;
        if (!best || score > best.score) best = {x,z,dy,extra,score};
        break;
      }
    }
    return best;
  }

  watch() {
    const b = this.bot, me = b.entity, p = me.position, pf = b.pathfinder;
    const drowning = me.isInWater && b.oxygenLevel < 14 &&
      b.blockAt(p.offset(0,1.55,0).floored())?.name === "water";
    const burning = me.isInLava || b.blockAt(p.floored())?.name === "lava";
    const threats = burning || drowning ? [] : Object.values(b.entities).filter(e =>
      e?.position && e.isValid !== false && (e.name==="creeper" || mobDanger.has(e.name)) &&
      p.distanceTo(e.position)<(e.name==="creeper" ? 5 : 4) && visible(b,e))
      .sort((a,c)=>Number(c.name==="creeper")-Number(a.name==="creeper") ||
        p.distanceTo(a.position)-p.distanceTo(c.position));
    const threat = threats.find(e=>e.name==="creeper" || b.health<=12);
    let escape = (burning || threat) && this.runway(threat,threats.slice(1));
    const brace = !escape && threat?.name==="creeper" &&
      p.distanceTo(threat.position)<=3.25 && b.inventory.slots[45]?.name==="shield";
    if (burning && !escape) escape = this.swimExit("lava");
    if (drowning && b.blockAt(p.offset(0,2,0).floored())?.boundingBox==="block")
      escape = this.swimExit("water");
    if (burning || drowning || escape || brace) {
      const kind = drowning ? "air" : burning ? "lava" : threat.name;
      if (!this.emergency) {
        this.data.rescues++;
        this.log("[guard] emergency "+kind);
        this.combat?.setSurvivalOverride?.(true);
        if (b.usingHeldItem) b.deactivateItem();
      }
      this.emergency = kind;
      this.cancelRoute();
      b.clearControlStates();
      if (brace) {
        const delta=threat.position.minus(p);
        void b.look(Math.atan2(-delta.x,-delta.z),0,true).catch(()=>{});
        if (!this.shieldRaised) {
          b.activateItem(true);
          this.shieldRaised=true;
          this.data.shieldHolds++;
        }
        return;
      }
      this.releaseShield();
      if (escape) {
        void b.look(Math.atan2(-escape.x,-escape.z),0,true).catch(()=>{});
        b.setControlState("forward",true);
        b.setControlState("sprint",!!escape.extra && b.food > 6);
        if (threat) this.combat?.commitRetreat?.();
      }
      if (burning || drowning || escape?.dy > 0) b.setControlState("jump",true);
      return;
    }
    this.release();
    if (!pf.goal || b.targetDigBlock || b.currentWindow || pf.isBuilding?.()) {
      this.tracked = null;
    } else if (this.tracked?.goal !== pf.goal || this.tracked.pos.distanceTo(p)>1.5) {
      this.tracked = {goal:pf.goal, pos:p.clone(), since:this.now()};
    } else if (this.now() - this.tracked.since > 9000) {
      const reason = pf.goal.constructor.name + " at " + p.floored();
      this.cancelRoute();
      this.data.stalls++;
      this.log("[guard] stalled route cancelled "+reason);
    }
  }

  async navigate(target, range, timeoutMs=5500) {
    const goal = new pkgPathfinder.goals.GoalNear(target.x,target.y,target.z,range);
    const run=()=>this.follow(goal,timeoutMs);
    return inNether(this.bot.game?.dimension)
      ? netherWalk(this.bot,this.state,run,false,{target,goal}) : run();
  }

  async follow(goal,timeoutMs) {
    const b = this.bot, pf = b.pathfinder;
    if (!this.active() || this.emergency) return false;
    let timer;
    const exact=typeof pf.gotoExact==="function";
    try {
      if (exact) await pf.gotoExact(goal,timeoutMs);
      else await Promise.race([
        pf.goto(goal),
        new Promise(resolve=>{ timer=setTimeout(resolve, timeoutMs); })
      ]);
      // pathfinder.goto can resolve an empty noPath result; check physically.
      const reached=this.active() && !this.emergency && goal.isEnd(b.entity.position.floored());
      if (!reached) markTurn(b,"blocked");
      return reached;
    } catch { markTurn(b,"blocked"); return false; }
    finally {
      clearTimeout(timer);
      if (!exact && pf.goal === goal) pf.setGoal(null);
    }
  }

  drop(predicate, maxDist=8) {
    const b = this.bot;
    for (const [id,until] of this.dropCooldown)
      if (until<=this.now() || !b.entities[id]) this.dropCooldown.delete(id);
    return Object.values(b.entities)
      .filter(e=>e?.name==="item" && e.position && e.isValid!==false &&
        !this.dropCooldown.has(e.id) && e.position.distanceTo(b.entity.position)<=maxDist &&
        predicate(e.getDroppedItem?.()?.name || "") && visible(b,e))
      .sort((a,c)=>a.position.distanceTo(b.entity.position)-c.position.distanceTo(b.entity.position))[0];
  }

  async gear() {
    const b = this.bot;
    const quality = ["leather","golden","chainmail","iron","diamond","netherite"];
    const score = i => quality.indexOf(i?.name?.split("_")[0]);
    for (const [part,slot,dest] of [["chestplate",6,"torso"],["leggings",7,"legs"],["helmet",5,"head"],["boots",8,"feet"]]) {
      if (!this.active() || this.emergency) return;
      const best = b.inventory.items().filter(i=>i.name.endsWith("_"+part)).sort((a,c)=>score(c)-score(a))[0];
      if (!best || score(best) <= score(b.inventory.slots[slot])) continue;
      await b.equip(best,dest);
      if (b.inventory.slots[slot]?.name === best.name) this.data.armor++;
    }
    const shield = b.inventory.items().find(i=>i.name==="shield");
    if (this.active() && !this.emergency && shield && !b.inventory.slots[45] &&
        !this.combat?.ownsRetreatShield?.()) {
      await b.equip(shield,"off-hand");
      if (b.inventory.slots[45]?.name==="shield") this.data.armor++;
    }
  }

  async forage() {
    const b = this.bot, p = b.entity.position;
    for (const [key,until] of this.harvestCooldown)
      if (until<=this.now()) this.harvestCooldown.delete(key);
    const drop = this.drop(name=>foodPoints.has(name),12);
    if (drop) {
      this.dropCooldown.set(drop.id,this.now()+25000);
      return this.navigate(drop.position.floored(),0);
    }
    const crops = ["carrots","potatoes","melon","beetroots","sweet_berry_bush"];
    const ids = crops.map(n=>b.registry.blocksByName[n]?.id).filter(Number.isInteger);
    if (ids.length && b.findBlocks) {
      for (const pos of b.findBlocks({matching:ids,maxDistance:10,count:10})) {
        const key=pos.toString();
        if (this.harvestCooldown.has(key)) continue;
        const block = b.blockAt(pos);
        if (!block || !b.canSeeBlock(block)) continue;
        const age = Number(block.getProperties().age);
        const threshold = block.name==="beetroots" ? 3 : block.name==="sweet_berry_bush" ? 2 : 7;
        if (block.name!=="melon" && !(age>=threshold)) continue;
        this.harvestCooldown.set(key,this.now()+25000);
        if (!await this.navigate(pos,2)) return true;
        const live = b.blockAt(pos);
        if (!this.active() || this.emergency || live?.name!==block.name ||
            !b.canSeeBlock(live) || !b.canDigBlock(live)) return true;
        if (live.name!=="melon" && !(Number(live.getProperties().age)>=threshold)) return true;
        if (live.name === "sweet_berry_bush") await b.activateBlock(live);
        else await b.dig(live);
        await sleep(350);
        const food = this.drop(name=>foodPoints.has(name),4);
        if (food && this.active()) await this.navigate(food.position.floored(),0,2200);
        return true;
      }
    }
    const animal = Object.values(b.entities).filter(e=>e?.isValid!==false &&
      /^(cow|sheep|pig|mooshroom)$/.test(e?.name) && e.position && e.position.distanceTo(p)<14 &&
      !this.harvestCooldown.has(e.id) && e.height>0.75 && visible(b,e))
      .sort((a,c)=>a.position.distanceTo(p)-c.position.distanceTo(p))[0];
    if (!animal) return false;
    this.harvestCooldown.set(animal.id,this.now()+18000);
    const tool = b.inventory.items().find(i=>/_(axe|sword)$/.test(i.name)) ||
      b.inventory.items().find(i=>i.name.endsWith("_pickaxe"));
    if (tool) await b.equip(tool,"hand");
    const limit=this.now()+11000;
    for (let n=0; n<12 && this.now()<limit && this.active() && !this.emergency && animal.isValid!==false; n++) {
      if (animal.position.distanceTo(b.entity.position)>2.8 && !await this.navigate(animal.position.floored(),2,2600)) break;
      if (!this.active() || this.emergency || animal.isValid===false) break;
      if (animal.position.distanceTo(b.entity.position)>2.95 || !visible(b,animal)) continue;
      await b.lookAt(animal.position.offset(0,0.6,0),true);
      if (!this.active() || this.emergency) break;
      b.attack(animal);
      await sleep(tool?.name.endsWith("_axe") ? 1250 : tool ? 850 : 550);
    }
    const food = this.drop(name=>foodPoints.has(name),6);
    if (food && this.active()) await this.navigate(food.position.floored(),0,2400);
    return true;
  }

  // In an enclosed shaft, there may be no walkable waypoint or visible
  // drop. Carve a single two-block pocket rather than digging underneath.
  pocketSafe(q) {
    const b=this.bot;
    if (!stable(b.blockAt(q.offset(0,-1,0)))) return false;
    let solid=false;
    for (const pos of [q.offset(0,1,0),q]) {
      const block=b.blockAt(pos);
      if (clear(block)) continue;
      if (!block?.diggable || !this.canDig(block) ||
          !/^(?:dirt|grass_block|stone|granite|diorite|andesite|tuff|cobblestone|deepslate|cobbled_deepslate)$/.test(block.name))
        return false;
      if ([[0,1,0],...cardinal.map(([x,z])=>[x,0,z])].some(d=>{
        const n=b.blockAt(pos.offset(...d)); return !n || n.name==="water" || hazards.has(n.name);
      })) return false;
      solid=true;
    }
    return solid;
  }

  async openPocket(q) {
    const b=this.bot;
    if (!this.pocketSafe(q)) return false;
    for (const pos of [q.offset(0,1,0),q]) {
      const block=b.blockAt(pos);
      if (clear(block)) continue;
      if (!this.canDig(block) || !b.canSeeBlock(block) || !b.canDigBlock(block)) return false;
      try {
        await b.tool.equipForBlock(block,{requireHarvest:true});
        if (!block.canHarvest(b.heldItem?.type??null) || !this.pocketSafe(q)) return false;
        await b.dig(block);
      } catch { return false; }
    }
    return bodyFits(b,q) && this.navigate(q,0,3200);
  }

  context() {
    const p = this.bot.entity.position.floored();
    return recoveryContext(this.bot, !cardinal.some(([x,z])=>bodyFits(this.bot,p.offset(x,0,z))));
  }

  options(phase,context=this.context()) {
    const b = this.bot, p = b.entity.position.floored();
    const actions = [];
    const drop = this.drop(name=>milestones.get(phase).test(name));
    if (drop) actions.push({action:"pickup",id:drop.id,pos:drop.position.floored(),range:0});
    if (["stone","iron","diamond"].includes(phase)) {
      const novelty = q => Math.min(20,...this.recent.map(v=>v.distanceTo(q)));
      const pocket = cardinal.map(([x,z])=>p.offset(x,0,z))
        .filter(q=>this.pocketSafe(q)).sort((a,c)=>novelty(c)-novelty(a))[0];
      if (pocket) actions.push({action:"pocket",pos:pocket});
    }
    for (const [name,n] of [["sidestep",3],["explore",9]]) {
      const spots = [];
      for (const [x,z] of cardinal) for (const dy of [0,-1,1,-2,2]) {
        const q = p.offset(n*x,dy,n*z);
        if (!bodyFits(b,q)) continue;
        const novelty = Math.min(20,...this.recent.map(v=>v.distanceTo(q)));
        spots.push({q,novelty});
        break;
      }
      spots.sort((a,c)=>c.novelty-a.novelty);
      if (spots.length) actions.push({action:name,pos:spots[0].q,range:1});
    }
    return actions.sort((a,c)=>this.memory.score(phase,c.action,context)-this.memory.score(phase,a.action,context));
  }

  reward(won) {
    const {before, action, context} = this.pending;
    this.memory.observe(before.phase,action,won,context);
    if (won) this.data.improvements++;
    this.log("[guard] "+before.phase+":"+action+" progress="+won);
    this.pending = null;
  }

  async recover(phase) {
    const context = this.context();
    const choice = this.options(phase,context)[0];
    this.stale = 0;
    if (!choice) return false;
    const {action,pos,range} = choice;
    this.recent.push(this.bot.entity.position.clone(),pos);
    if (this.recent.length>16) this.recent.splice(0,2);
    this.data.recoveries++;
    this.pending = {action,context,before:snapshot(this.bot,phase,this.state)};
    if (action==="pickup") this.dropCooldown.set(choice.id,this.now()+45000);
    const reached = action==="pocket" ? await this.openPocket(pos) : await this.navigate(pos,range);
    if (reached && (action==="pickup"||action==="pocket")) await sleep(350);
    if (!this.pending || !this.active()) return true;
    this.log("[guard] "+phase+" recovery="+action+" reached="+reached);
    if (!reached && inNether(this.pending.before.dim) && this.pending.before.dim!==this.bot.game.dimension) this.reward(false);
    else if (advanced(this.pending.before,snapshot(this.bot,phase,this.state))) this.reward(true);
    else if (!reached) this.reward(false);
    return true;
  }

  async beforeStep(phase) {
    if (!this.active() || this.emergency) return true;
    this.phase=phase;
    const b = this.bot;
    try {
      if (!b.currentWindow) {
        const meal = chooseFood(b.inventory.items(),b.food,b.health);
        if (meal && this.now()>=this.nextFood) {
          this.nextFood = this.now()+3000;
          const previous = b.food, count = meal.count;
          this.eating = true;
          this.combat?.setSurvivalOverride?.(true);
          const alreadyHeld=b.heldItem===meal;
          try {
            await b.equip(meal,"hand");
            if (!this.active() || this.emergency || b.heldItem?.name !== meal.name) return true;
            const verified=alreadyHeld ? await starvationBite(this,phase,meal) : null;
            if (verified===null) {
              await b.consume();
              if (b.food > previous || (b.heldItem?.count||0) < count) this.data.meals++;
            } else if (verified) this.data.meals++;
          } finally {
            this.eating = false;
            this.combat?.setSurvivalOverride?.(!!this.emergency);
          }
          return true;
        }
        await this.gear();
        const supply=stock(b);
        if (this.now()>=this.nextForage && b.game.dimension==="overworld" &&
            (b.food<=16 || earlyPhases.has(phase)) && supply<provisionGoal) {
          // A full bar at spawn says nothing about supplies for the mine.
          // Check often during early logging and resupply; avoid expensive
          // repeated scans in the same barren tunnel while well fed.
          this.nextForage = this.now()+(phase==="wood" || this.status().needsFood ? 3000 : 20000);
          if (await this.forage()) {
            this.data.forages++;
            const gained=Math.max(0,stock(b)-supply);
            this.data.foodGained+=gained;
            if (gained>0) this.data.successfulForages++;
            if (supply+gained<provisionGoal) this.nextForage=this.now()+3000;
            this.log("[guard] forage foodPoints +"+gained);
            return true;
          }
          // No target was visible. Recheck after a short walk rather than
          // walking past potential food for another twenty seconds.
          if (b.food<=16 && !supply) this.nextForage=this.now()+3000;
        }
        if (this.stale>=3 && !this.pending && milestones.has(phase) && await this.recover(phase)) return true;
      }
    } catch(e) {
      markTurn(b,"guardCaught");
      this.log("[guard] intervention: "+e.message);
    }
    if (!this.active() || this.emergency) return true;
    this.before = snapshot(b,phase,this.state);
    if (phase==="stronghold") {
      const room=this.state?.stronghold;
      this.before.lastEye=room?.bearings?.at(-1);
      this.before.inserted=room?.inserted ?? 0;
    }
    return false;
  }

  notePortalCut(frame,cut) {
    if (this.portalCutSafe(frame,cut)) this.before.portalCut={frame,cut};
  }

  // Check again at consumption: a correction or a hazard can arrive after
  // the server notified the cut and before the next guard tick.
  portalCutSafe(frame,cut) {
    const b=this.bot;
    if (!this.active() || b.isAlive===false || this.emergency || this.before?.phase!=="portal" ||
        this.before.dim!=="overworld" || b.game.dimension!=="overworld" || !frame ||
        this.state?.frame!==frame || this.state.portal || this.state.proof?.invalid ||
        this.state.proof?.deaths!==0 || frame.prepared || b.entity.onGround!==true ||
        b.entity.isInLava || b.entity.isInWater) return false;
    const here=b.entity.position.floored();
    return frame.stand?.equals(here) && bodyFits(b,here) && frame.clear.some(p=>p.equals(cut)) &&
      this.portalCuts.size<32 && !this.portalCuts.has(cut.toString()) &&
      ["air","cave_air","void_air"].includes(b.blockAt(cut)?.name);
  }

  afterStep(phase, step) {
    if (!this.active() || !this.before) return;
    const after = snapshot(this.bot,phase,this.state);
    // Traversal can take many steps without inventory gains. Count only
    // new cells, not movement oscillating between the same two positions.
    const key = s=>s.dim+":"+s.pos.toString();
    this.visited.add(key(this.before));
    const moving = !this.visited.has(key(after));
    this.visited.add(key(after));
    while (this.visited.size>128) this.visited.delete(this.visited.values().next().value);
    // A lost projectile can cost an eye without yielding any information.
    // Conversely a recovered eye leaves the inventory unchanged. Compare
    // the latest observation by identity: the bearing ring caps at eight.
    const room=this.state?.stronghold, last=room?.bearings?.at(-1);
    const eyeProgress = phase==="stronghold" && this.before.phase===phase && step?.ok===true &&
      ((last!=null && last!==this.before.lastEye) || (room?.inserted ?? 0)>this.before.inserted);
    if (this.pending) this.reward(advanced(this.pending.before,after) ||
      (["stronghold","blaze","nether","pearls"].includes(phase) && (moving || eyeProgress)));
    // An intentional mine retreat revisits known positions. Only a consumed
    // breadcrumb at the observed destination counts; never reward it as loot.
    const leg=step?.trailStep;
    const returning=step?.ok && leg && this.before.dim==="overworld" && after.dim==="overworld" &&
      leg.before>leg.left && leg.left>=0 && !this.before.pos.equals(after.pos) &&
      this.before.pos.equals(leg.from) && after.pos.equals(leg.to);
    // A real cut on the active site is work, not loot or a recovery reward.
    // Bound the allowance to one 4×4×2 chamber per attempt, even on replans.
    const receipt=this.before.portalCut;
    const clearing=step?.ok && receipt && receipt.cut===step.airAt && phase==="portal" &&
      this.portalCutSafe(receipt.frame,receipt.cut);
    if (clearing) this.portalCuts.add(receipt.cut.toString());
    this.stale = advanced(this.before,after) || moving || eyeProgress || returning || clearing ? 0 : this.stale+1;
    this.before = null;
  }
}
