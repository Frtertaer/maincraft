/**
 * Local combat reflex — ~50ms loop, no LLM.
 * PvE focus: kite creepers, shield vs projectiles, equip weapon, crit/sprint-hit, eat, multi-threat priority.
 */
import pkgPathfinder from "mineflayer-pathfinder";
import { isHostileMobName } from "./world.js";
import {
  selectNearestCombatTarget,
  equipBestWeapon,
  equipBestShield,
  pickBestFood,
} from "./actions.js";
import { bossCombatTick, isBossMobName, mobName as bossMobName } from "./boss-combat.js";

const { goals } = pkgPathfinder;

// Mineflayer does not retain the server's damage registry after login.
// Bind before spawn; missing type data disables the extra response.
const contactState = new WeakMap();
export function observeMobDamage(bot) {
  const state = {dead:new WeakSet()};
  contactState.set(bot,state);
  const registry = p => {
    if (p.id === "minecraft:damage_type") {
      state.epoch = {};
      const types = p.entries?.map(e => e.key) || [];
      const id = types.indexOf("minecraft:mob_attack");
      state.type = id === types.lastIndexOf("minecraft:mob_attack") ? id : -1;
      const arrow = types.indexOf("minecraft:arrow");
      state.arrow = arrow === types.lastIndexOf("minecraft:arrow") ? arrow : -1;
    }
  };
  const dead = e => { if (e) state.dead.add(e); };
  bot._client.on("registry_data",registry);
  bot.on("entityDead",dead);
  return () => {
    bot._client.off("registry_data",registry);
    bot.off("entityDead",dead);
    contactState.delete(bot);
  };
}

function liveMob(b,e,uuid) {
  if (!uuid || e.uuid !== uuid || !e.position || !e.isValid || b.entities[e.id] !== e ||
      contactState.get(b)?.dead.has(e) || !b.blockAt(e.position)) return false;
  const keys = b.registry.entitiesByName[e.name]?.metadataKeys;
  const hp = e.metadata?.[keys?.indexOf("health")];
  return (hp == null || hp > 0) && !(e.metadata?.[keys?.indexOf("shared_flags")] & 32);
}

const DEFAULTS = {
  enabled: true,
  intervalMs: 40,
  engageDistance: 48,
  meleeDistance: 3.15,
  maxDistance: 80,
  cooldownMs: 520,
  fleeAtHealth: 4,
  eatBelowHealth: 14,
  eatBelowFood: 16,
  autoEngageHostiles: true,
  attackAllLiving: false,
  allowPlayers: false,
  holdMsAfterHit: 8000,
  equipEveryMs: 2500,
  shieldVsProjectile: true,
  kiteCreeperDistance: 5.5,
  prioritizeExploders: true,
  strafe: true,
  jumpCrit: true,
  sprintHit: true,
};

/** Never auto-farm these even in attackAllLiving (armor stands / display junk). */
const NEVER_ATTACK = new Set([
  "item",
  "experience_orb",
  "xp_orb",
  "arrow",
  "spectral_arrow",
  "trident",
  "area_effect_cloud",
  "armor_stand",
  "item_frame",
  "glow_item_frame",
  "painting",
  "minecart",
  "chest_minecart",
  "hopper_minecart",
  "tnt_minecart",
  "furnace_minecart",
  "boat",
  "chest_boat",
  "falling_block",
  "tnt",
  "firework_rocket",
  "snowball",
  "egg",
  "ender_pearl",
  "eye_of_ender",
  "potion",
  "llama_spit",
  "shulker_bullet",
  "wither_skull",
  "dragon_fireball",
  "small_fireball",
  "fireball",
  "evoker_fangs",
  "marker",
  "text_display",
  "block_display",
  "item_display",
  "interaction",
]);

/** Higher = kill first */
const THREAT_WEIGHT = {
  creeper: 100,
  charged_creeper: 120,
  skeleton: 80,
  stray: 80,
  bogged: 80,
  wither_skeleton: 85,
  pillager: 75,
  witch: 70,
  blaze: 90,
  ghast: 70,
  phantom: 65,
  drowned: 55,
  guardian: 70,
  elder_guardian: 90,
  enderman: 60,
  spider: 50,
  cave_spider: 65,
  zombie: 40,
  husk: 40,
  zombie_villager: 40,
  zombified_piglin: 45,
  piglin_brute: 75,
  hoglin: 70,
  ravager: 95,
  vindicator: 80,
  evoker: 85,
  vex: 70,
  warden: 150,
  wither: 140,
  ender_dragon: 130,
  silverfish: 30,
  endermite: 30,
  slime: 35,
  magma_cube: 40,
  shulker: 60,
};

const RANGED = new Set([
  "skeleton",
  "stray",
  "bogged",
  "pillager",
  "blaze",
  "ghast",
  "witch",
  "piglin",
  "wither_skeleton",
]);

const EXPLODER = new Set(["creeper"]);

export class CombatReflex {
  constructor({ bot, cfg = {}, log = console.log }) {
    this.bot = bot;
    this.log = log;
    this.cfg = { ...DEFAULTS, ...(cfg.combat || {}) };
    this.running = false;
    this._timer = null;
    this._lastHitAt = 0;
    this._lastEquipAt = 0;
    this._lastEatAt = 0;
    this._engagedUntil = 0;
    this._lockedId = null;
    this._blocking = false;
    this._strafeDir = 1;
    this._strafeFlipAt = 0;
    this._stats = {
      ticks: 0,
      hits: 0,
      engages: 0,
      flees: 0,
      kites: 0,
      blocks: 0,
      eats: 0,
      kills: 0,
      lastTickMs: 0,
      maxTickMs: 0,
      sumTickMs: 0,
      lastTarget: null,
    };
    this.mode = this.cfg.mode || "auto";
    this._onEntityGone = null;
    this._onHurt = null;
    this._bossState = {};
  }

  getBossState() {
    return { ...this._bossState };
  }

  getStats() {
    const n = Math.max(1, this._stats.ticks);
    return {
      ...this._stats,
      avgTickMs: Number((this._stats.sumTickMs / n).toFixed(2)),
      intervalMs: this.cfg.intervalMs,
      mode: this.mode,
      enabled: this.cfg.enabled,
      blocking: this._blocking,
      lockedId: this._lockedId,
      boss: this._bossState,
    };
  }

  setMode(mode) {
    const allowed = ["auto", "hold", "off"];
    if (!allowed.includes(mode)) throw new Error(`combat mode must be ${allowed.join("|")}`);
    this._contact = null;
    this._retreat = null;
    this.mode = mode;
    if (mode === "off") {
      this._lockedId = null;
      this._engagedUntil = 0;
      this._stopBlock();
      this._clearMotion();
    }
  }

  // The hardcore controller temporarily owns movement/hand controls for
  // a rescue or meal. This must not overwrite progression's combat mode.
  setSurvivalOverride(active) {
    if (!this.cfg.hardcoreGuard) return;
    // A temporary hand-off during lookAt/equip invalidates that decision,
    // even if the override is released before the promise resolves.
    if (active && this._retreat) this._retreat = {...this._retreat};
    this.survivalOverride = active;
    if (active) { this._contact = null; this._stopBlock(); }
  }

  // Called only after guard commits movement away from a nearby mob.
  // Retire both sources of pursuit; keep only the original defensive window.
  commitRetreat() {
    const b = this.bot, e = b.entities[this._lockedId];
    if (!this.cfg.hardcoreGuard || this.cfg.autoEngageHostiles || this.mode !== "auto" ||
        !this.survivalOverride || b.game?.dimension !== "overworld" || !(b.health > 0 && b.health <= 12) ||
        (this._lockedId == null && !this._engagedUntil) || (e && isBossMobName(this._mobName(e)))) return;
    this._retreat = e && {e, uuid:e.uuid, until:this._engagedUntil,
      shield:{moves:0, nextMove:0, uses:0}};
    this._lockedId = null;
    this._engagedUntil = 0;
  }

  setTargetVisibility(check) {
    if (!check) this._retreat = null;
    this._contact = null;
    if (this.cfg.hardcoreGuard) this.targetVisible = check;
  }

  engage(options = {}) {
    this._contact = null;
    const target = options.entity || this._pickBestThreat(options);
    if (!target) return false;
    this._retreat = null;
    this._lockedId = target.id;
    this._engagedUntil = Date.now() + (options.holdMs ?? this.cfg.holdMsAfterHit);
    this._stats.engages += 1;
    this._stats.lastTarget = this._mobName(target);
    return true;
  }

  start() {
    if (this.running || !this.cfg.enabled) return;
    this.running = true;

    this._onHurt = (entity) => {
      if (!this.running || this.mode === "off" || this.survivalOverride) return;
      // During a retreat a generic hurt animation must not re-arm pursuit.
      if (entity === this.bot.entity && !this._retreat) {
        this.engage({ holdMs: this.cfg.holdMsAfterHit * 2 });
        void this._tryEat(true);
      }
    };
    this.bot.on("entityHurt", this._onHurt);

    const b = this.bot;
    if (this.cfg.hardcoreGuard && contactState.has(b)) {
      // Runs after Mineflayer has resolved entityHurt and the normal lock.
      const reset = () => { this._contact = null; this._retreat = null; };
      const receive = p => {
        if (p.entityId !== b.entity?.id) return;
        this._contact = null;
        const id = p.sourceCauseId;
        if (this._retreat) {
          const e = b.entities[id - 1], registry = contactState.get(b);
          if (!registry || this.survivalOverride || !b.isAlive || !(p.sourceTypeId >= 0) || p.sourcePosition ||
              !e || !liveMob(b,e,e.uuid) || !this._isHostile(e) || !this.targetVisible?.(e)) return;
          const direct = id === p.sourceDirectId && p.sourceTypeId === registry.type &&
            e.position.distanceTo(b.entity.position) <= this.cfg.meleeDistance;
          const arrow = p.sourceTypeId === registry.arrow && ["skeleton","stray","bogged"].includes(e.name) &&
            ["arrow","spectral_arrow"].includes(b.entities[p.sourceDirectId - 1]?.name);
          if (direct || arrow) {
            if (b.health > 12 && !b.pathfinder?.goal && !b.targetDigBlock && !b.currentWindow)
              this.engage({entity:e,holdMs:this.cfg.holdMsAfterHit * 2});
            else this._retreat = {...this._retreat,e,uuid:e.uuid,until:Date.now()+this.cfg.holdMsAfterHit*2};
          }
          return;
        }
        if (!Number.isSafeInteger(id) || id < 1 || id !== p.sourceDirectId || p.sourcePosition ||
            !(p.sourceTypeId >= 0) || p.sourceTypeId !== contactState.get(b)?.type) return;
        const e = b.entities[id - 1], lock = b.entities[this._lockedId];
        if (!e || !lock || e.id !== id - 1) return;
        const c = {e, lock, at:Date.now(), uuid:e.uuid, archer:lock.uuid, epoch:contactState.get(b).epoch};
        if (this._contactAim(c)) this._contact = c;
      };
      const boundaries = ["death","respawn","spawn","end"];
      for (const event of boundaries) b.on(event,reset);
      b._client.on("damage_event",receive);
      this._stopContact = () => {
        reset();
        for (const event of boundaries) b.off(event,reset);
        b._client.off("damage_event",receive);
      };
    }

    this._onEntityGone = (entity) => {
      if (!entity || entity.id !== this._lockedId) return;
      if (this._isHostile(entity)) {
        this._stats.kills += 1;
        this.log(`[combat] kill? target gone id=${entity.id} name=${this._mobName(entity)}`);
      }
      this._lockedId = null;
    };
    this.bot.on("entityGone", this._onEntityGone);

    const tick = async () => {
      if (!this.running) return;
      const t0 = performance.now();
      try {
        await this._tick();
      } catch (err) {
        this.log(`[combat] tick error: ${err?.message || err}`);
      }
      const dt = performance.now() - t0;
      this._stats.ticks += 1;
      this._stats.lastTickMs = Number(dt.toFixed(2));
      this._stats.sumTickMs += dt;
      if (dt > this._stats.maxTickMs) this._stats.maxTickMs = Number(dt.toFixed(2));
      if (this.running) this._timer = setTimeout(tick, this.cfg.intervalMs);
    };
    tick();
  }

  stop() {
    this.running = false;
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    if (this._onHurt) this.bot.removeListener("entityHurt", this._onHurt);
    this._stopContact?.();
    this._retreat = null;
    if (this._onEntityGone) this.bot.removeListener("entityGone", this._onEntityGone);
    this._stopBlock();
    this._clearMotion();
    try {
      this.bot.pathfinder?.setGoal(null);
    } catch {
      /* ignore */
    }
  }

  _mobName(entity) {
    return String(entity?.name || entity?.displayName || entity?.username || "unknown")
      .toLowerCase()
      .replaceAll(" ", "_");
  }

  _isHostile(entity) {
    if (!entity) return false;
    if (entity.type === "player" || entity.username) {
      return this.cfg.allowPlayers === true && entity.username !== this.bot.username;
    }
    const name = this._mobName(entity);
    if (NEVER_ATTACK.has(name)) return false;
    if (this.cfg.hardcoreGuard && ["enderman","piglin","zombified_piglin"].includes(name)) return false;
    if (isBossMobName(name)) return true;
    if (entity.kind === "Hostile mobs") return true;
    // berserk: cows, sheep, villagers, iron golems — anything living/mob
    if (this.cfg.attackAllLiving === true) {
      if (entity.type === "mob" || entity.kind === "Passive mobs" || entity.kind === "Neutral mobs") {
        return true;
      }
      // some versions tag farm animals without kind
      if (/^(cow|mooshroom|sheep|pig|chicken|rabbit|horse|donkey|mule|llama|trader_llama|cat|wolf|fox|goat|frog|tadpole|axolotl|sniffer|camel|panda|parrot|bee|turtle|dolphin|cod|salmon|tropical_fish|pufferfish|squid|glow_squid|bat|allay|villager|wandering_trader|iron_golem|snow_golem|strider|hoglin|piglin|zombified_piglin)$/i.test(name)) {
        return true;
      }
    }
    // piglin neutral until provoked — treat brute as hostile always
    if (name === "piglin" || name === "zombified_piglin") {
      return this.cfg.attackAllLiving === true;
    }
    return isHostileMobName(name);
  }

  _threatScore(entity, dist) {
    const name = this._mobName(entity);
    let base = THREAT_WEIGHT[name] || (this._isHostile(entity) ? 40 : 0);
    if (isBossMobName(name)) base += 200;
    if (EXPLODER.has(name) && dist < 6) base += 80;
    if (RANGED.has(name) && dist < 14) base += 25;
    // closer = more urgent
    base += Math.max(0, 20 - dist);
    return base;
  }

  _pickBestThreat(options = {}) {
    const bot = this.bot;
    if (!bot?.entity) return null;
    // Bosses: look farther
    let maxD = options.maxDistance ?? this.cfg.engageDistance;
    const anyBoss = Object.values(bot.entities || {}).some(
      (e) => e && e !== bot.entity && isBossMobName(this._mobName(e))
    );
    if (anyBoss) maxD = Math.max(maxD, 80);
    const hostiles = Object.values(bot.entities || {}).filter(
      (e) => e && e.position && e !== bot.entity && (this._isHostile(e) || isBossMobName(this._mobName(e)))
    );
    let best = null;
    let bestScore = -Infinity;
    for (const e of hostiles) {
      if (options.name && this._mobName(e) !== String(options.name).toLowerCase()) continue;
      const d = e.position.distanceTo(bot.entity.position);
      if (!Number.isFinite(d) || d > maxD) continue;
      if (this.targetVisible && !this.targetVisible(e)) continue;
      const score = this._threatScore(e, d);
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  _clearMotion() {
    try {
      const bot = this.bot;
      for (const s of ["forward", "back", "left", "right", "sprint", "jump", "sneak"]) {
        bot.setControlState(s, false);
      }
    } catch {
      /* ignore */
    }
  }

  _stopBlock() {
    if (!this._blocking) return;
    try {
      this.bot.deactivateItem();
    } catch {
      /* ignore */
    }
    this._blocking = false;
  }

  async _ensureGear(force = false, target = null) {
    const now = Date.now();
    if (!force && now - this._lastEquipAt < this.cfg.equipEveryMs) return;
    this._lastEquipAt = now;
    try {
      await equipBestWeapon(this.bot);
      const name = target ? this._mobName(target) : "";
      // Enderman: do NOT wear pumpkin — it makes them ignore us and never close for melee.
      // Look-at-feet + water + aggressive chase instead.
      // Prefer shield vs axe raiders / ranged; keep totem if no shield
      const needShield =
        !name ||
        RANGED.has(name) ||
        name === "vindicator" ||
        name === "ravager" ||
        name === "piglin_brute" ||
        EXPLODER.has(name);
      if (needShield) {
        await equipBestShield(this.bot);
      } else {
        const totem = this.bot.inventory.items().find((i) => i.name === "totem_of_undying");
        if (totem) {
          try {
            await this.bot.equip(totem, "off-hand");
          } catch {
            await equipBestShield(this.bot);
          }
        } else {
          await equipBestShield(this.bot);
        }
      }
    } catch {
      /* inventory race */
    }
  }

  async _tryEat(force = false) {
    if (this.cfg.hardcoreGuard) return false;
    const bot = this.bot;
    const now = Date.now();
    if (now - this._lastEatAt < 2500 && !force) return false;
    const hp = Number(bot.health);
    const food = Number(bot.food);
    if (!force && hp > this.cfg.eatBelowHealth && food > this.cfg.eatBelowFood) return false;
    const item = pickBestFood(bot);
    if (!item) return false;
    this._lastEatAt = now;
    this._stopBlock();
    this._clearMotion();
    try {
      bot.pathfinder?.setGoal(null);
      await bot.equip(item, "hand");
      await bot.consume();
      this._stats.eats += 1;
      await equipBestWeapon(bot);
      return true;
    } catch {
      return false;
    }
  }

  async _startBlock() {
    if (this._blocking) return;
    const bot = this.bot;
    const shield =
      bot.inventory.slots[45] || // offhand slot index often 45
      bot.inventory.items().find((i) => i.name === "shield");
    if (!shield && !bot.inventory.items().some((i) => i.name === "shield")) return;
    try {
      if (!bot.inventory.slots[45] || bot.inventory.slots[45].name !== "shield") {
        await equipBestShield(bot);
      }
      bot.activateItem(true); // off-hand
      this._blocking = true;
      this._stats.blocks += 1;
    } catch {
      try {
        bot.activateItem(false);
        this._blocking = true;
      } catch {
        /* no shield */
      }
    }
  }

  _shouldBlock(target, dist) {
    if (!this.cfg.shieldVsProjectile || !target) return false;
    const name = this._mobName(target);
    if (RANGED.has(name) && dist > 2.5 && dist < 16) return true;
    if (EXPLODER.has(name) && dist < 4) return true;
    // incoming projectiles near bot
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position) continue;
      const n = this._mobName(e);
      if (n === "arrow" || n === "spectral_arrow" || n === "small_fireball" || n === "fireball") {
        if (e.position.distanceTo(this.bot.entity.position) < 8) return true;
      }
    }
    return false;
  }

  _kiteAway(fromEntity) {
    const bot = this.bot;
    try {
      bot.pathfinder?.setGoal(null);
      const dx = bot.entity.position.x - fromEntity.position.x;
      const dz = bot.entity.position.z - fromEntity.position.z;
      const yaw = Math.atan2(-dx, -dz);
      bot.entity.yaw = yaw;
      bot.setControlState("back", true);
      bot.setControlState("sprint", true);
      bot.setControlState("jump", true);
      this._stats.kites += 1;
      setTimeout(() => {
        try {
          bot.setControlState("back", false);
          bot.setControlState("jump", false);
        } catch {
          /* ignore */
        }
      }, 350);
    } catch {
      /* ignore */
    }
  }

  _strafeAround(target) {
    if (!this.cfg.strafe) return;
    const bot = this.bot;
    const now = Date.now();
    if (now > this._strafeFlipAt) {
      this._strafeDir *= -1;
      this._strafeFlipAt = now + 400 + Math.floor(Math.random() * 300);
    }
    try {
      bot.setControlState("left", this._strafeDir < 0);
      bot.setControlState("right", this._strafeDir > 0);
      bot.setControlState("forward", true);
      if (this.cfg.sprintHit) bot.setControlState("sprint", true);
    } catch {
      /* ignore */
    }
  }

  async _splashWaterNear(target) {
    const bot = this.bot;
    const bucket = bot.inventory.items().find((i) => i.name === "water_bucket");
    if (!bucket) return;
    try {
      await bot.equip(bucket, "hand");
      const feet = bot.entity.position.offset(0, -1, 0).floored();
      const ref = bot.blockAt(feet) || bot.blockAt(bot.entity.position.floored());
      if (ref) {
        // place water on adjacent solid if possible
        await bot.lookAt(target.position.offset(0, 0.1, 0), true);
        bot.activateItem();
        this._stats.kites += 1;
      }
      await equipBestWeapon(bot);
    } catch {
      try {
        await equipBestWeapon(bot);
      } catch {
        /* ignore */
      }
    }
  }

  _contactAim(c) {
    const b = this.bot, {e,lock} = c, now = Date.now();
    if (!this.running || !this.cfg.enabled || this.mode === "off" || this.survivalOverride ||
        contactState.get(b)?.epoch !== c.epoch || !b.isAlive || !(b.health > 12) || b.game?.dimension !== "overworld" ||
        !b.entity?.position || b.entity.isInLava || b.blockAt(b.entity.position)?.name === "lava" ||
        b.pathfinder?.goal || b.targetDigBlock || b.usingHeldItem || b.currentWindow || this._blocking ||
        b.inventory.slots[45]?.name === "shield" || b.inventory.items().some(i => i.name === "shield") ||
        now < c.at || now - c.at > 250 || now - this._lastHitAt < this.cfg.cooldownMs ||
        this._lockedId !== lock.id || !["skeleton","stray","bogged"].includes(lock.name) ||
        !["zombie","husk","zombie_villager","spider","cave_spider"].includes(e.name) ||
        !liveMob(b,e,c.uuid) || !liveMob(b,lock,c.archer) || !this._isHostile(e) ||
        lock.position.distanceTo(b.entity.position) <= this.cfg.meleeDistance ||
        e.position.distanceTo(b.entity.position) > this.cfg.meleeDistance ||
        !b.world?.raycast || !this.targetVisible?.(e) || this._pickBestThreat() !== lock) return;
    return this._reachableAim(e);
  }

  _reachableAim(e) {
    const b = this.bot;
    const eye = b.entity.position.offset(0,b.entity.eyeHeight,0);
    const aim = e.position.offset(0,Math.max(0.4,e.height*0.55),0);
    const ray = aim.minus(eye), d = ray.norm();
    if (d > 0 && d <= 3 && b.blockAt(eye) && b.blockAt(aim) &&
        !b.world.raycast(eye,ray.unit(),d)) return aim;
  }

  // Ordinary gear selection must not retry a transfer owned by this retreat.
  ownsRetreatShield() {
    const c = this._retreat;
    return !!c && (c.shield.moves > 0 ||
      this._shouldBlock(c.e,c.e.position.distanceTo(this.bot.entity.position)));
  }

  // No goal or movement writes. A shield or a target that actually closed
  // the gap can still be handled; revalidate after every asynchronous action.
  async _defend(c) {
    const b = this.bot, {e,uuid,until} = c;
    const owner = () => this.running && this._retreat === c && !this.survivalOverride &&
      b.isAlive && b.game.dimension === "overworld";
    const valid = () => owner() && Date.now() < until && liveMob(b,e,uuid) && this.targetVisible?.(e);
    const free = () => !b.targetDigBlock && !b.currentWindow && !b.usingHeldItem;
    const shield = () => b.inventory.slots[45]?.name === "shield";
    const block = () => this._shouldBlock(e,e.position.distanceTo(b.entity.position));
    // With an empty main hand Mineflayer can leave usingHeldItem set on
    // offhand rollback. Release only this episode's own, now absent shield.
    if (this._blocking && c.shield.last && b.usingHeldItem && owner() &&
        !b.heldItem && (!b.inventory.slots[45] || b.inventory.slots[45].name === "totem_of_undying")) {
      // A passive totem cannot be in use. Defer cleanup while the UI or dig owns the hand.
      if (b.currentWindow || b.targetDigBlock) return;
      this._stopBlock(); // the archer may already have disappeared
    }
    if (this._blocking && (!shield() || b.usingHeldItem === false)) this._blocking = false;
    if (!valid()) {
      this._retreat = null;
      this._stopBlock();
      return;
    }
    if (block() && (shield() || b.inventory.items().some(i => i.name === "shield"))) {
      if (!this._blocking && free()) {
        // The local inventory predicts clicks. Recheck on the next combat
        // tick for a correction; absence of a correction is NOT server proof.
        // Count attempts before issuing them, even on errors or late rollback.
        const q = c.shield;
        if (!shield()) {
          // As in guard.gear(), never displace a totem or another offhand item.
          if (b.inventory.slots[45] || q.moves >= 2 || Date.now() < q.nextMove) return;
          q.moves++;
          q.nextMove = Date.now()+500;
          await equipBestShield(b);
          return;
        }
        // Already equipped: never wait for the transfer cooldown.
        // Reserve one final activation for a *different* already equipped
        // item after a late correction. Never reset the transfer budget.
        const item = b.inventory.slots[45];
        if (q.uses < 2 || (q.uses === 2 && item !== q.last)) {
          q.uses++;
          q.last = item;
          await this._startBlock();
        }
      }
      return;
    }
    this._stopBlock();
    const aim = () => valid() && free() && !b.pathfinder?.goal && !EXPLODER.has(e.name) &&
      !b.entity.isInLava && b.blockAt(b.entity.position)?.name !== "lava" &&
      Date.now()-this._lastHitAt >= this.cfg.cooldownMs && b.world?.raycast &&
      !EXPLODER.has(this._mobName(this._pickBestThreat({maxDistance:6}))) &&
      e.position.distanceTo(b.entity.position) <= this.cfg.meleeDistance && this._reachableAim(e);
    const point = aim();
    if (!point) return;
    await b.lookAt(point,true);
    const current = aim();
    if (current && point.equals(current)) {
      b.attack(e);
      this._lastHitAt = Date.now();
      this._stats.hits++;
    }
  }

  async _meleeHit(target) {
    const bot = this.bot;
    const now = Date.now();
    const name = this._mobName(target);
    // Vindicator / raiders: shorter cooldown if diamond+ gear present
    let cd = this.cfg.cooldownMs;
    if (name === "vindicator" || name === "ravager") cd = Math.min(cd, 480);
    if (now - this._lastHitAt < cd) return;
    this._stopBlock();

    const aimY = Math.max(0.4, (target.height || 1.6) * 0.55);
    // enderman: look at feet only (pumpkin also helps)
    const aim = target.position.offset(0, name === "enderman" ? 0.05 : aimY, 0);

    try {
      if (this.cfg.jumpCrit && bot.entity.onGround && name !== "enderman") {
        bot.setControlState("jump", true);
        setTimeout(() => {
          try {
            bot.setControlState("jump", false);
          } catch {
            /* ignore */
          }
        }, 120);
      }
      // sprint-reset for knockback
      if (this.cfg.sprintHit) {
        bot.setControlState("sprint", false);
      }
      // enderman: never look at head
      if (name === "enderman") {
        await bot.lookAt(aim, true);
      } else {
        await bot.lookAt(aim, true);
      }
      await Promise.resolve(bot.attack(target));
      if (this.cfg.sprintHit) {
        bot.setControlState("sprint", true);
      }
      // hit-and-block vs heavy melee
      if (name === "vindicator" || name === "ravager" || name === "piglin_brute") {
        setTimeout(() => {
          void this._startBlock();
        }, 80);
      }
      this._lastHitAt = now;
      this._stats.hits += 1;
    } catch {
      /* swing failed */
    }
  }

  async _tick() {
    if (this.mode === "off" || !this.cfg.enabled || this.survivalOverride) return;
    const bot = this.bot;
    if (!bot?.entity || bot.health == null) return;

    const now = Date.now();
    const hp = Number(bot.health);

    // Emergency flee only at very low HP after eat attempt
    if (hp <= this.cfg.fleeAtHealth) {
      await this._tryEat(true);
      if (Number(bot.health) <= this.cfg.fleeAtHealth) {
        if (this._lockedId != null) this._stats.flees += 1;
        this._lockedId = null;
        this._engagedUntil = 0;
        this._stopBlock();
        try {
          bot.pathfinder?.setGoal(null);
          bot.clearControlStates();
          bot.setControlState("back", true);
          bot.setControlState("sprint", true);
          setTimeout(() => {
            try {
              bot.setControlState("back", false);
              bot.setControlState("sprint", false);
            } catch {
              /* ignore */
            }
          }, 500);
        } catch {
          /* ignore */
        }
        return;
      }
    }

    if (hp <= this.cfg.eatBelowHealth || Number(bot.food) <= this.cfg.eatBelowFood) {
      // eat if not face-tanking (or force golden apple under heavy pressure)
      const near = this._pickBestThreat({ maxDistance: 3.5 });
      if (!near || hp <= 10) await this._tryEat(hp <= 10);
    }

    if (this._retreat) return this._defend(this._retreat);

    // gear refresh uses current lock for pumpkin/shield choice
    let target = this._lockedId != null ? bot.entities[this._lockedId] : null;
    if (!target || target.isValid === false || (this.targetVisible && !this.targetVisible(target))) {
      if (target && bot.pathfinder?.goal?.entity === target) bot.pathfinder.setGoal(null);
      this._lockedId = null;
      target = null;
    }
    if (!this.cfg.hardcoreGuard || target) void this._ensureGear(false, target);

    const engaged = now < this._engagedUntil || this.mode === "hold";
    if (!target && (engaged || (this.cfg.autoEngageHostiles && this.mode === "auto"))) {
      target = this._pickBestThreat();
      if (target) {
        this._lockedId = target.id;
        this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
        this._stats.engages += 1;
        this._stats.lastTarget = this._mobName(target);
      }
    } else if (target && this.cfg.prioritizeExploders) {
      // retarget creeper if closer bomb appears
      const bomb = this._pickBestThreat({ maxDistance: 8 });
      if (bomb && EXPLODER.has(this._mobName(bomb)) && bomb.id !== target.id) {
        const dBomb = bomb.position.distanceTo(bot.entity.position);
        const dCur = target.position.distanceTo(bot.entity.position);
        if (dBomb < dCur || dBomb < 5) {
          target = bomb;
          this._lockedId = bomb.id;
          this._stats.lastTarget = this._mobName(bomb);
        }
      }
    }

    if (!target) {
      this._stopBlock();
      return;
    }

    const dist = target.position.distanceTo(bot.entity.position);
    const tName = this._mobName(target);
    const bossRange = isBossMobName(tName) ? 96 : this.cfg.maxDistance + 6;
    if (!Number.isFinite(dist) || dist > bossRange) {
      this._lockedId = null;
      this._stopBlock();
      return;
    }

    if (dist <= this.cfg.engageDistance || isBossMobName(tName)) {
      this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
    }

    // Boss skills take over entirely
    if (isBossMobName(tName)) {
      this._stopBlock();
      try {
        const handled = await bossCombatTick(bot, target, this._bossState, this.log);
        if (handled) {
          this._stats.lastTarget = tName;
          return;
        }
      } catch (err) {
        this.log(`[combat] boss tick: ${err?.message || err}`);
      }
    }

    const name = tName;

    // Creeper kite
    if (EXPLODER.has(name) && dist < this.cfg.kiteCreeperDistance) {
      if (this.cfg.hardcoreGuard) {
        // Guard drives a terrain-checked escape; don't blindly jump backward.
        if (this._shouldBlock(target,dist)) await this._startBlock();
        return;
      }
      this._stopBlock();
      this._kiteAway(target);
      // still hit if slightly outside explosion sweet spot
      if (dist > 3.0 && dist < 4.8 && now - this._lastHitAt >= this.cfg.cooldownMs) {
        void this._meleeHit(target);
      }
      return;
    }

    const archer = this.cfg.hardcoreGuard && dist > this.cfg.meleeDistance &&
      ["skeleton","stray","bogged"].includes(name);
    // Keep an unrelated route, including another task's GoalFollow of this archer.
    // Shield handling below still runs in full.
    const keepRoute = archer && bot.pathfinder?.goal && bot.pathfinder.goal !== this._followGoal;
    const c = this._contact;
    if (c) {
      try {
        const aim = archer && this._contactAim(c);
        if (aim) {
          // No movement/hand-control writes; reject any stale decision after aiming.
          await bot.lookAt(aim,true);
          if (this._contact === c && this._contactAim(c)?.equals(aim)) {
            bot.attack(c.e);
            this._lastHitAt = Date.now();
            this._stats.hits++;
          }
          return;
        }
      } finally {
        if (this._contact === c) this._contact = null;
      }
    }

    // Shield vs ranged / heavy melee
    const heavyMelee = name === "vindicator" || name === "ravager" || name === "piglin_brute";
    if (this._shouldBlock(target, dist) || (heavyMelee && dist < 4.5 && now - this._lastHitAt < 200)) {
      void this._startBlock();
      if (!keepRoute && dist > this.cfg.meleeDistance) {
        try {
          bot.pathfinder.setGoal(new goals.GoalFollow(target, heavyMelee ? 2.4 : 2.0), true);
        } catch {
          /* ignore */
        }
      }
    } else if (!(heavyMelee && dist <= this.cfg.meleeDistance)) {
      this._stopBlock();
    }

    if (keepRoute) return;

    // Enderman: always hard-chase (teleports), water when in range, look only at feet
    if (name === "enderman") {
      this._engagedUntil = Math.max(this._engagedUntil, now + 15000);
      if (dist <= 5) void this._splashWaterNear(target);
      if (dist > this.cfg.meleeDistance) {
        try {
          bot.pathfinder.setGoal(new goals.GoalNear(target.position.x, target.position.y, target.position.z, 1), true);
          bot.setControlState("sprint", true);
          bot.setControlState("forward", true);
          bot.setControlState("jump", true);
        } catch {
          try {
            bot.pathfinder.setGoal(new goals.GoalFollow(target, 0.8), true);
          } catch {
            /* ignore */
          }
        }
        // swing if slightly out of range but line of sight
        if (dist < 4.2 && now - this._lastHitAt >= this.cfg.cooldownMs) {
          void this._meleeHit(target);
        }
        return;
      }
    }

    // Evoker: keep moving, never stand still for fangs
    if (name === "evoker") {
      this._strafeAround(target);
      if (dist < 3) this._kiteAway(target);
    }

    // Piglin brute: always shield between swings
    if (name === "piglin_brute" && dist < 5) {
      if (now - this._lastHitAt > 100) void this._startBlock();
    }

    if (dist > this.cfg.meleeDistance) {
      try {
        // ranged: close gap aggressively
        const range = RANGED.has(name) ? 1.8 : 2.2;
        this._followGoal = new goals.GoalFollow(target, range);
        bot.pathfinder.setGoal(this._followGoal, true);
        bot.setControlState("sprint", true);
      } catch {
        /* pathfinder not ready */
      }
      return;
    }

    // Melee range
    try {
      bot.pathfinder.setGoal(null);
    } catch {
      /* ignore */
    }

    this._strafeAround(target);
    void this._meleeHit(target);
  }
}
