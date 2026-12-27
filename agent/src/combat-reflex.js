/**
 * Local combat reflex — ~50ms loop, no LLM.
 * PvE focus: kite creepers, shield vs projectiles, equip weapon, crit/sprint-hit, eat, multi-threat priority.
 */
import pkgPathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { isHostileMobName, isAggroEnderman } from "./world.js";
import { columnScan, hasLosTo, hotBlockName, armorPoints } from "./insurance.js";
import {
  selectNearestCombatTarget,
  equipBestWeapon,
  equipBestShield,
  pickBestFood,
  huntWeaponDamage,
  dropLosWall,
  consumeFood,
} from "./actions.js";
import { bossCombatTick, isBossMobName, mobName as bossMobName } from "./boss-combat.js";
import { activateShieldOnce, controlStepToCell, deactivateShieldUse, isDryStandableCell, isEntityOnFire, isTouchingFire, isTouchingHot, touchingFireBlocks } from "./fire-utils.js";
import { cancelSteps } from "./stepctl.js";

const { goals } = pkgPathfinder;
const applyChaseMovements = (pf, mv) => { if (typeof pf?.setMovements === "function") pf.setMovements(mv); else pf.movements = mv; };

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
  kiteCreeperDistance: 7.5,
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
  // Nether neutrals. A first swing pulls the pack; piglin_brute stays hostile.
  "strider",
  "zombified_piglin",
]);

/** Mobs that kill an undergeared bot — never auto-engage without iron+
 * weaponry. Enderman especially: engaging it means looking at it, which
 * is exactly how a wooden-sword bot turns a neutral mob into a killer.
 * Silverfish/endermite are worse: every hit wakes the swarm out of the
 * infested stone around it, so a stone-sword "win" is a pack death.
 * Cave spiders envenom, phantoms can't be reached by a weak weapon. */
const OVERMATCHED = new Set(["enderman", "ravager", "vindicator", "evoker", "piglin_brute", "elder_guardian", "pillager", "silverfish", "endermite", "cave_spider", "phantom"]);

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
  piglin: 65,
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
]);

const EXPLODER = new Set(["creeper"]);

// m3a-aggro: zero-tolerance perimeter sweep. A hostile body is acquired and
// cleared before it lands the first hit — underground the sweep reaches 11m,
// on the open surface (lake shore, lava reconnaissance) 15m. Neutrals stay off
// the list: looking at an enderman is the aggro trigger, and a zombified piglin
// is a pack, not prey.
const SWEEP_RANGE_UNDERGROUND = 11;
const SWEEP_RANGE_SURFACE = 15;
const SWEEP_MIN_HP = 8;
const PHANTOM_DIVE_DIST = 14;
const PHANTOM_CIRCLING_DIST = 7.5;
const PHANTOM_DIVE_DY = 4.5;
const PHANTOM_COUNTER_RANGE = 4.5;
const PHANTOM_HOLD_MAX_MS = 2200;
const CREEPER_STRIKE_MIN = 2.4;
const CREEPER_STRIKE_MAX = 3.6;
const CREEPER_BACKOFF_DIST = 4.6;
const SWEEP_IGNORE = new Set([
  "enderman",
  "zombified_piglin",
  "iron_golem",
  "snow_golem",
  "villager",
  "wandering_trader",
  "player",
]);

// Drowned carrying a trident are a ranged threat: a thrown trident hits for
// 8 from ~16m and Paper reports mob equipment to every tracking client. The
// reflex used to treat only RANGED (skeleton/pillager/...) as ranged, while
// _isHostile dropped every drowned standing in water, so a pod could shoot a
// scouting bot down without a single shield tick (run 20261212 death
// @106,75,149: engages=0, blocks=0, hp 20 -> 0.5 in 3.5s).
const TRIDENT_REACT_RANGE = 16;
const TRIDENT_HOLD_RANGE = 18;
const TRIDENT_MARK_MS = 20000;

/** Nether ledge rule (run 100458: 22.9s swinging at a magma_cube >3.2m out
 * over a rim): on an edge these are shield work only past melee reach — a
 * chase walks the rim and the swing can't land. */
const EDGE_HOLD_REACH = 3.2;
const EDGE_HOLD_MOBS = new Set(["magma_cube", "zombified_piglin"]);

// Basalt-delta magma-cube cover (the -4,72,-8 death — the "escape" swam
// a lava seep): the fight is a plugged doorway or a held rim at ANY nether
// height, never a chase across the edge. Wall spend order — the blast-firm
// trio (nether-fortress's BLAST_FIRM isn't exported, so the list is
// duplicated here).
const MAGMA_TACTIC_Y = 0;
const MAGMA_WALL = ["cobbled_deepslate", "basalt", "blackstone"];
const NETHER_MELEE_THREATS = new Set(["piglin", "piglin_brute", "wither_skeleton", "hoglin", "zoglin", "magma_cube", "skeleton"]);
const PACK_MELEE_SKIP = new Set(["creeper", "charged_creeper", "phantom", "ghast", "blaze", "skeleton", "stray", "bogged", "witch", "pillager", "evoker", "vex", "shulker", "guardian", "elder_guardian", "enderman"]);
const NETHER_SHIELD_MELEE = new Set(["piglin_brute", "wither_skeleton", "hoglin", "zoglin", "magma_cube"]);
const NON_BLAZE_CONTACT_MELEE = new Set(["wither_skeleton", "piglin_brute", "hoglin", "zoglin", "magma_cube"]);
const ATTACK_BAN_CONTACT_MELEE = new Set([
  "piglin",
  "piglin_brute",
  "wither_skeleton",
  "hoglin",
  "zoglin",
  "magma_cube",
  "skeleton",
  "stray",
  "bogged",
  "zombie",
  "husk",
  "zombie_villager",
  "zombified_piglin",
  "spider",
  "cave_spider",
  "enderman",
  "vindicator",
  "ravager",
  "vex",
  "silverfish",
  "endermite",
  "slime",
  "warden",
]);
const NETHER_WALL_ORDER = ["cobbled_deepslate", "basalt", "blackstone", "cobblestone", "netherrack", "nether_bricks", "red_nether_bricks"];
const AGGRO_PIGLIN_CONTACT_D = 4.5;
const AGGRO_PIGLIN_CLEAR_D = 6.5;
const AGGRO_PIGLIN_IDLE_MS = 12000;

export class CombatReflex {
  constructor({ bot, cfg = {}, log = console.log }) {
    this.bot = bot;
    try {
      bot._combatReflexInstance = this;
    } catch {}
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
    this._edgeAt = 0;
    this._edge = false;
    this._wallAt = 0;
    this._fireExitUntil = 0;
    this._coverMoveUntil = 0;
    this._coverSteps = 0;
    this._phantomHoldSince = 0;
    this._phantomTrack = new Map();
    this._phantomContactAt = 0;
    this._lastShieldOffhandAt = 0;
    this._meleeRecoverUntilHp = 0;
    this._frontStepUntil = 0;
    this._blockSince = 0;
    this._cubeBusy = false;
    this._cubeCoverUntil = 0;
    this._magmaSneakOff = null;
    this._aggroPiglins = new Map();
    this._piglinSwingAt = new Map();
    this._stats = {
      ticks: 0,
      hits: 0,
      engages: 0,
      flees: 0,
      kites: 0,
      blocks: 0,
      eats: 0,
      kills: 0,
      sweeps: 0,
      lastTickMs: 0,
      maxTickMs: 0,
      sumTickMs: 0,
      lastTarget: null,
    };
    this.mode = this.cfg.mode || "auto";
    this._onEntityGone = null;
    this._onHurt = null;
    this._onEntitySwingArm = null;
    this._lastHurtAt = 0;
    this._tickInFlight = false;
    this._hitInFlight = false;
    this._creeperRetreatUntil = 0;
    this._creeperStrikes = 0;
    this._lastYawOwner = "none";
    this._lastYawDeltaDeg = 0;
    this._shieldUpAt = 0;
    this._shieldDropReason = "none";
    this._shieldQbs = Number.isFinite(Number(bot?.quickBarSlot)) ? Number(bot.quickBarSlot) : null;
    this._lastShieldRaiseAt = 0;
    this._lastShieldStopAt = 0;
    this._rangedDrowned = new Map();
    this._lastRangedAbortAt = 0;
    this._witherNoProgress = null;
    this._lastCombatHurtLogAt = 0;
    this._lastLoggedHurtAt = 0;
    this._bossState = { allowStickTp: false };
    this._installShieldInterruptObservers();
  }

  _installShieldInterruptObservers() {
    const bot = this.bot;
    if (!bot || typeof bot !== "object") return;
    let rec = bot._combatReflexShieldInterrupts;
    if (!rec || typeof rec !== "object") {
      rec = { attackAt: 0, placeAt: 0, consumeAt: 0, slot: null };
      try {
        bot._combatReflexShieldInterrupts = rec;
      } catch {
        return;
      }
    }
    const origEquip = bot.equip;
    if (typeof origEquip === "function" && origEquip._combatReflexShieldWrapped !== true) {
      const wrappedEquip = function (...args) {
        const prevSlot = Number.isFinite(Number(bot?.quickBarSlot)) ? Number(bot.quickBarSlot) : null;
        const itemName = String(args[0]?.name || args[0] || "unknown");
        const caller = String(args[2] || args[1]?.caller || "equip").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 40);
        const note = () => {
          try {
            const nextSlot = Number.isFinite(Number(bot?.quickBarSlot)) ? Number(bot.quickBarSlot) : null;
            if (prevSlot == null || nextSlot == null || nextSlot === prevSlot) return;
            rec.slot = {
              prevSlot,
              nextSlot,
              itemName: itemName.slice(0, 40),
              caller,
              at: Date.now(),
            };
          } catch {}
        };
        let out;
        try {
          out = origEquip.apply(this, args);
        } catch (err) {
          note();
          throw err;
        }
        if (out && typeof out.then === "function") {
          return out.then((value) => {
            note();
            return value;
          }, (err) => {
            note();
            throw err;
          });
        }
        note();
        return out;
      };
      wrappedEquip._combatReflexShieldWrapped = true;
      wrappedEquip._combatReflexShieldOriginal = origEquip;
      try { bot.equip = wrappedEquip; } catch {}
    }
    for (const [method, kind] of [["attack", "attack"], ["placeBlock", "place"], ["consume", "consume"]]) {
      const orig = bot[method];
      if (typeof orig !== "function" || orig._combatReflexShieldWrapped === true) continue;
      const wrapped = function (...args) {
        const mark = () => {
          try {
            rec[`${kind}At`] = Date.now();
            rec[`${kind}Caller`] = String(args?.[2] || args?.[1]?.caller || args?.[0]?.caller || kind).replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 40);
          } catch {}
        };
        if (kind !== "place") {
          mark();
          return orig.apply(this, args);
        }
        const shieldWasActive = bot?._shieldUseActive === true;
        const markConfirmed = (completed) => {
          if (completed === true || (shieldWasActive && bot?._shieldUseActive !== true)) mark();
        };
        let out;
        try {
          out = orig.apply(this, args);
        } catch (err) {
          markConfirmed(false);
          throw err;
        }
        if (out && typeof out.then === "function") {
          return out.then(
            (value) => {
              markConfirmed(true);
              return value;
            },
            (err) => {
              markConfirmed(false);
              throw err;
            }
          );
        }
        markConfirmed(true);
        return out;
      };
      wrapped._combatReflexShieldWrapped = true;
      wrapped._combatReflexShieldOriginal = orig;
      try {
        bot[method] = wrapped;
      } catch {}
    }
  }

  _resetShieldReadiness(reason = "interrupted") {
    this._shieldUpAt = 0;
    this._blockSince = 0;
    this._shieldDropReason = String(reason || "interrupted");
  }

  _shieldActionInterruptAt() {
    const bot = this.bot;
    const rec = bot?._combatReflexShieldInterrupts;
    const attackAt = Math.max(
      Number(rec?.attackAt || 0),
      Number(bot?._lastAttackAt || 0),
      Number(bot?._lastBotAttackAt || 0)
    );
    const placeAt = Math.max(
      Number(rec?.placeAt || 0),
      Number(bot?._lastPlaceAt || 0),
      Number(bot?._lastPlaceBlockAt || 0),
      Number(bot?._lastBlockPlaceAt || 0)
    );
    const consumeAt = Math.max(Number(rec?.consumeAt || 0), Number(bot?._lastConsumeAt || 0), Number(bot?._lastEatAt || 0));
    return { attackAt, placeAt, consumeAt };
  }

  _confirmedShieldInterruption(now = Date.now()) {
    const bot = this.bot;
    const qbs = Number(bot?.quickBarSlot);
    if (Number.isFinite(qbs) && Number.isFinite(Number(this._shieldQbs)) && qbs !== Number(this._shieldQbs)) {
      // m2b26: an off-hand block survives a main-hand slot swap (only a real
      // server-side stop or a main-hand shield counts as a drop).
      if (bot?.inventory?.slots?.[45]?.name === "shield" && bot?._shieldUseActive === true && bot?.usingHeldItem !== false) this._shieldQbs = qbs;
      else return "slotChange";
    }
    if (this._shieldCooldownActive(now)) return "cooldown";
    const raiseAt = Math.max(Number(this._shieldUpAt || 0), Number(this._blockSince || 0));
    const recentAfterRaise = (at, windowMs = 2500) => {
      const t = Number(at || 0);
      return Number.isFinite(t) && t > 0 && now - t <= windowMs && (!(raiseAt > 0) || t > raiseAt);
    };
    const actionAt = this._shieldActionInterruptAt();
    if (this._eatLockActive(now) || recentAfterRaise(actionAt.consumeAt)) return "eat";
    if (recentAfterRaise(actionAt.placeAt)) return "placeBlock";
    if (recentAfterRaise(actionAt.attackAt)) return "attack";
    if (bot?.usingHeldItem === false) {
      if (bot?._shieldUseActive !== true) return "useStopped";
      const hurtAt = Math.max(Number(bot?._lastHurtAt || 0), Number(this._lastHurtAt || 0));
      if (recentAfterRaise(hurtAt)) {
        const contact = this._hostileContactWithin(4.5);
        const fireTick = bot?.entity?.onFire === true || this._burning() === true;
        const mobHurtAt = Number(bot?._lastMobHurt?.at || 0);
        const attributed = !!(contact?.e?.id != null && bot?._lastMobHurt?.id === contact.e.id && recentAfterRaise(mobHurtAt));
        if (contact && (!fireTick || attributed)) return "freshHurt";
      }
    }
    return null;
  }

  _hostileContactWithin(maxDistance = 4.5) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      const hostile = this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || NETHER_MELEE_THREATS.has(name) || name === "blaze";
      if (!hostile) continue;
      const d = e.position.distanceTo(me);
      const dy = Math.abs(Number(e.position.y) - Number(me.y));
      if (!Number.isFinite(d) || d > maxDistance || dy > 3.0) continue;
      if (!best || d < best.d) best = { e, d, name };
    }
    return best;
  }

  _shieldThreat(radius = 4.5) {
    const me = this.bot?.entity?.position; if (!me) return null;
    let best = null;
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position || e === this.bot.entity || e.isValid === false || e.dead === true || Number(e.health ?? e.hp ?? 20) <= 0) continue;
      const name = this._mobName(e), d = e.position.distanceTo(me), dy = Math.abs(Number(e.position.y) - Number(me.y));
      if (!Number.isFinite(d) || d > radius || dy > 3.0 || EXPLODER.has(name) || isBossMobName(name) || NEVER_ATTACK.has(name)) continue;
      if (!this._botHasLos(e.position)) continue;
      if (name === "enderman" && !this._endermanAggro(e, d)) continue;
      if (name === "piglin" && !this._isHostile(e)) continue;
      if (!(this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || NETHER_MELEE_THREATS.has(name) || name === "blaze")) continue;
      if (!best || d < best.d) best = { e, d, name };
    }
    return best;
  }
  _shieldMeleeHold(radius = 4.5) {
    const bot = this.bot; if (!bot?.entity?.position || bot?.inventory?.slots?.[45]?.name !== "shield" || this._shieldCooldownActive()) return null;
    return this._shieldThreat(radius);
  }
  // m2b26 P0-1: nearest close ground melee (no phantom/exploder, with LOS).
  _groundMeleeContact(maxDistance = 4.5) {
    const bot = this.bot, me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true || Number(e.health ?? e.hp ?? 20) <= 0) continue;
      const name = this._mobName(e);
      if (name === "phantom" || EXPLODER.has(name) || isBossMobName(name) || NEVER_ATTACK.has(name)) continue;
      const d = e.position.distanceTo(me);
      if (!Number.isFinite(d) || d > maxDistance || Math.abs(Number(e.position.y) - Number(me.y)) > 2.4) continue;
      if (!this._botHasLos(e.position)) continue;
      if (name === "drowned" && !this._isHostile(e)) continue;
      if (name === "enderman" && !this._endermanAggro(e, d)) continue;
      if (name === "piglin" && !this._isHostile(e)) continue;
      if (!(this._isHostile(e) || NETHER_MELEE_THREATS.has(name) || isHostileMobName(name))) continue;
      if (!best || d < best.d) best = { e, name, d };
    }
    return best;
  }
  // m2b26 P0-3: no main-hand churn while the off-hand shield holds a close fight.
  _weaponSwapBlocked(now = Date.now()) {
    const bot = this.bot;
    if (!bot?.entity?.position) return false;
    const slotShield = bot.inventory?.slots?.[45]?.name === "shield";
    if (!slotShield && !this._hasShieldSpare()) return false;
    if (!this._blocking && bot._shieldUseActive !== true && !(slotShield && Number(bot?.health ?? 20) <= 12)) return false;
    const hold = this._shieldThreat(4.5) || this._groundMeleeContact(4.5);
    if (!hold) return false;
    if (Number(bot?.health ?? 20) <= 12 || this._divingPhantom()) return true;
    if (this._blocking && !this._shieldReady(now)) return true;
    if (/_sword|_axe|trident/.test(bot.heldItem?.name || "")) return true;
    return !(Number(hold.d ?? (hold.e?.position ? hold.e.position.distanceTo(bot.entity.position) : NaN)) <= this.cfg.meleeDistance);
  }
  _botHasLos(pos) { const bot = this.bot; if (!bot?.blockAt || !pos) return true; try { return hasLosTo(bot, pos); } catch { return true; } }
  _hasShieldSpare() { return (this.bot?.inventory?.items?.() || []).some((i) => i?.name === "shield"); }
  _reconcileBrokenShield() {
    const bot = this.bot; if (!bot || bot.inventory?.slots?.[45]?.name === "shield" || this._hasShieldSpare()) return false;
    if (!this._blocking && bot._shieldUseActive !== true && bot.usingHeldItem !== true) return false;
    if (this._blocking) this._stopBlock(); else deactivateShieldUse(bot); return true;
  }
  _threatStillLive(threat, radius = 4.5) {
    const e = threat?.e, me = this.bot?.entity?.position; if (!e?.position || e.isValid === false || (Number.isFinite(Number(e.hp)) && Number(e.hp) <= 0)) return false;
    try { return !!me && e.position.distanceTo(me) <= radius; } catch { return false; }
  }
  _wetName(b) { return /(?:^|:)(?:water|flowing_water|bubble_column|kelp|seagrass)$/.test(String(b?.name || "")); }
  _isInWater(bot = this.bot) {
    const e = bot?.entity, p = e?.position; if (!e || !p) return false;
    if (e.isInWater === true) return true;
    try { return this._wetName(bot.blockAt?.(p.floored())) || this._wetName(bot.blockAt?.(p.offset(0, 1.62, 0).floored())); } catch { return false; }
  }
  _isSubmerged(bot = this.bot) { const p = bot?.entity?.position; if (!p) return false; try { return this._wetName(bot.blockAt?.(p.offset(0, 1.62, 0).floored())); } catch { return false; } }
  async _ensureShieldOffhand(now = Date.now()) {
    const bot = this.bot; if (!bot) return false;
    if (bot.inventory?.slots?.[45]?.name === "shield") return true;
    if (this._shieldEquipInFlight || now < Number(this._shieldOffhandRetryAt || 0) || this._eatLockActive() || bot._placingTower) return false;
    const shield = (bot.inventory?.items?.() || []).find((i) => i?.name === "shield"); if (!shield) return false;
    const prevLock = bot._toolLock; this._shieldEquipInFlight = true; this._lastShieldOffhandAt = now;
    try { bot._toolLock = false; await bot.equip(shield, "off-hand"); if (bot.inventory?.slots?.[45]?.name !== "shield") return false; this._shieldOffhandRetryAt = 0; return true; }
    catch { this._shieldOffhandRetryAt = now + 1200; return false; } finally { bot._toolLock = prevLock; this._shieldEquipInFlight = false; }
  }
  _dryStrafeSafe(target = null) {
    const bot = this.bot, me = bot?.entity?.position; if (!me || !bot?.blockAt || this._isInWater(bot)) return true;
    const tp = target?.position; let ux = 0, uz = 0; if (tp) { const dx = Number(tp.x) - Number(me.x), dz = Number(tp.z) - Number(me.z), l = Math.hypot(dx, dz); if (Number.isFinite(l) && l > 1e-3) { ux = -dz / l; uz = dx / l; } }
    if (!ux && !uz) ux = 1;
    for (const s of [-1, 1]) for (const y of [0, 1]) { try { if (this._wetName(bot.blockAt(me.offset(ux * s, y, uz * s)))) return false; } catch { return true; } }
    return true;
  }
  _swimUpOut(threat = null) {
    const bot = this.bot, p = bot.entity.position;
    this._waterSwim = true;
    const at = (x, y, z) => bot.blockAt?.(new Vec3(x, y, z)), fx = Math.floor(p.x), fy = Math.floor(p.y), fz = Math.floor(p.z); let shore = null;
    // The roof cell is the one directly above the hitbox top (pos.y + 1.8):
    // at 45.2 that is Y=47, at 45.8 it is Y=48. Checking fy+2 missed a lid one
    // block higher and kept jumping into it.
    const roof = at(fx, Math.ceil(p.y + (Number(bot.entity.height) || 1.8)), fz);
    try { bot.setControlState("jump", !(roof && roof.boundingBox === "block" && !this._wetName(roof))); } catch {}
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const d = Math.hypot(dx, dz); if (shore && d >= shore.d) continue;
      for (const dy of [0, 1, -1]) { const f = at(fx + dx, fy + dy, fz + dz), h = at(fx + dx, fy + dy + 1, fz + dz), u = at(fx + dx, fy + dy - 1, fz + dz); if (f && h && u && f.boundingBox !== "block" && h.boundingBox !== "block" && u.boundingBox === "block" && !this._wetName(f) && !this._wetName(h) && !this._wetName(u)) { shore = { x: fx + dx, z: fz + dz, d }; break; } }
    }
    if (!shore) { if (threat) this._faceThreat(threat.e?.position || threat.position, threat.name); try { for (const k of ["forward", "back", "left", "right"]) bot.setControlState(k, false); } catch {} return; }
    this._faceThreat(new Vec3(shore.x + 0.5, p.y, shore.z + 0.5), "shore");
    try { bot.setControlState("forward", true); for (const k of ["back", "left", "right"]) bot.setControlState(k, false); this._waterForward = true; } catch {}
  }
  async _waterSurvivalTick(now = Date.now(), hp = Number(this.bot?.health ?? 20)) {
    const bot = this.bot; if (!bot?.entity) return false;
    if (bot._inShelter || bot._burrowActive) { try { bot._inShelter = false; bot._burrowActive = false; } catch {} }
    this._reconcileBrokenShield(); if (this._shieldCooldownActive(now) && this._blocking) this._stopBlock();
    const lowAirNow = () => this._isSubmerged(bot) || Number(bot?.oxygenLevel ?? 20) < 14;
    const eatThreat = this._eatLockActive(now) ? this._shieldThreat(4.5) : null;
    if (eatThreat && this._criticalEatInterrupt(eatThreat, now)) this._abortEatForMeleeDefense(eatThreat);
    let lowAir = lowAirNow(), threat = this._shieldThreat(4.5);
    const tridentHold = !!this._rangedDrownedThreat(TRIDENT_HOLD_RANGE, now);
    if (!threat && !lowAir && !this._blocking && !this._waterSwim && !tridentHold && hp > 12) return false;
    if (threat && !this._shieldCooldownActive(now)) {
      const wasLowAir = lowAir;
      if (bot.inventory?.slots?.[45]?.name === "shield") {
        if (!this._eatLockActive(now)) { if (threat.e?.position) this._faceThreat(threat.e.position, threat.name); await this._startBlock(); }
      } else if (this._hasShieldSpare()) {
        const got = await this._ensureShieldOffhand(now);
        if (this.mode === "off" || !this._preparedMutationValid() || !this._threatStillLive(threat, 4.5) || !got || bot.inventory?.slots?.[45]?.name !== "shield") { if (this._blocking) this._stopBlock(); return true; }
        const lowAfter = lowAirNow();
        if (lowAfter && !wasLowAir) { if (this._blocking) this._stopBlock(); this._swimUpOut(threat); return true; }
        lowAir = lowAfter;
        if (threat.e?.position) this._faceThreat(threat.e.position, threat.name);
        await this._startBlock();
        if (this.mode === "off" || !this._preparedMutationValid() || !this._threatStillLive(threat, 4.5)) { if (this._blocking) this._stopBlock(); return true; }
      }
    }
    const hpNow = Number(bot?.health ?? hp);
    if (threat && !lowAir && hpNow > 12 && Number(threat.d) <= this.cfg.meleeDistance && this._isArmed() && !this._eatLockActive(now)) {
      const hasShield = bot.inventory?.slots?.[45]?.name === "shield";
      if (!hasShield || (this._blocking && this._shieldReady(Date.now()))) { await this._meleeHit(threat.e, { plain: true, reblock: hasShield }); if (hasShield && !this._blocking && !this._shieldCooldownActive(Date.now()) && this._threatStillLive(threat, 4.5)) await this._startBlock(); }
    }
    if (!threat && !tridentHold && this._blocking) this._stopBlock();
    if (lowAir || (threat && hpNow <= 12) || (!threat && this._waterSwim)) this._swimUpOut(threat);
    return true;
  }

  getBossState() {
    return { ...this._bossState };
  }

  // True while the reflex owns movement fighting a normal mob — long-running
  // phase actions (staircases, collects) should yield instead of fighting the
  // reflex for the pathfinder. Boss mobs are excluded: boss phases drive the
  // fight themselves.
  shouldYield() {
    if (this.mode === "off" || !this.cfg.enabled) return false;
    const t = this._lockedId != null ? this.bot.entities[this._lockedId] : null;
    if (t && t.isValid !== false) return !isBossMobName(this._mobName(t));
    // Recently-engaged window: the reflex may be re-acquiring the same mob
    // between ticks — keep yielding so phase actions don't win the race.
    if (Date.now() < this._engagedUntil) return !isBossMobName(this._stats.lastTarget);
    return false;
  }

  // Approach-chase goal — skipped while a phase action owns the pathfinder
  // (_phaseMove), so reflex chasing can't stomp staircases/collects. Melee
  // hits, creeper kiting and low-hp flees still run: they don't chase.
  _restoreChaseMovements() {
    const pf = this.bot?.pathfinder, base = pf?._m2s1cBaseMovements; if (!base) return false;
    applyChaseMovements(pf, base); pf._m2s1cBaseMovements = null; pf._m2s1cCombatMovements = null; return true;
  }

  _chaseGoal(goal) {
    if (!this._preparedMutationValid()) return;
    const bot = this.bot, pf = bot.pathfinder;
    if (!goal) { this._restoreChaseMovements(); this._chaseAt = 0; if (!bot._phaseMove) try { pf.setGoal(null, true); } catch { /* pathfinder not ready */ } return; }
    if (bot._phaseMove) { this._restoreChaseMovements(); return; }
    this._chaseAt = Date.now();
    if (pf && typeof pf.setGoal === "function" && !pf._m2s1cGoalHook) {
      const setGoal = pf.setGoal.bind(pf);
      pf.setGoal = (g, d) => { if (g == null) this._restoreChaseMovements(); return setGoal(g, d); };
      pf._m2s1cGoalHook = true;
    }
    const mv = pf?.movements;
    if (mv && !pf._m2s1cBaseMovements && typeof mv === "object") try { const clone = Object.assign(Object.create(Object.getPrototypeOf(mv) || Object.prototype), mv); clone.canDig = false; pf._m2s1cBaseMovements = mv; pf._m2s1cCombatMovements = clone; applyChaseMovements(pf, clone); } catch {}
    try { pf.setGoal(goal, true); } catch { /* pathfinder not ready */ }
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
    this.mode = mode;
    if (mode === "off") {
      this._lockedId = null;
      this._engagedUntil = 0;
      this._stopBlock();
      this._clearMotion();
    }
  }

  setOwnershipControl(control) {
    this._ownershipControl = control || null;
    return this;
  }

  _clearPreparedFight() {
    this._fightOwnerToken = null;
    this._fightOwnerControl = null;
    this._fightTargetId = null;
  }

  fightOwner() {
    return this._fightOwnerToken || null;
  }

  assertFightOwner(token = this._fightOwnerToken) {
    if (!token || token !== this._fightOwnerToken) throw new Error("no prepared fight owner");
    const control = this._fightOwnerControl || this._ownershipControl;
    if (!control) throw new Error("prepared fight has no ownership control");
    return control.assertOwner(token);
  }

  validateFightOwner() {
    try {
      this.assertFightOwner();
      return true;
    } catch {
      return false;
    }
  }

  _preparedMutationValid() {
    if (!this._fightOwnerToken) return true;
    if (this.validateFightOwner()) return true;
    // Ownership lapses are terminal for the prepared engagement: clear the
    // fight lane instead of continuing it as an unowned kill-aura target.
    const targetId = this._fightTargetId;
    this._clearPreparedFight();
    if (targetId != null && this._lockedId === targetId) {
      this._lockedId = null;
      this._engagedUntil = 0;
    }
    return false;
  }

  releaseFight(token = null) {
    if (!this._fightOwnerToken) return false;
    if (token && token !== this._fightOwnerToken) return false;
    const targetId = this._fightTargetId;
    this._clearPreparedFight();
    if (targetId != null && this._lockedId === targetId) {
      this._lockedId = null;
      this._engagedUntil = 0;
    }
    return true;
  }

  engage(options = {}) {
    const target = options.entity || this._pickBestThreat(options);
    if (!target) return false;
    const ownerToken = options.ownerToken || options.owner || null;
    const ownerControl = options.control || this._ownershipControl || null;
    const prepared = ownerToken != null || options.prepared === true;
    if (prepared) {
      if (!ownerToken || !ownerControl || !ownerControl.isOwner(ownerToken)) {
        if (ownerToken && ownerToken === this._fightOwnerToken) this._clearPreparedFight();
        return false;
      }
      this._fightOwnerToken = ownerToken;
      this._fightOwnerControl = ownerControl;
      this._fightTargetId = target.id ?? null;
    } else if (this._fightTargetId != null && target.id !== this._fightTargetId) {
      this._clearPreparedFight();
    }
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
      if (!this.running || this.mode === "off") return;
      if (entity && entity !== this.bot.entity) {
        try {
          const name = this._mobName(entity);
          if (entity.id != null && entity.id === this._lockedId) {
            this.bot._combatReflexTargetHurtAt = Date.now();
            this.bot._combatReflexTargetHurt = { id: entity.id, name };
          }
        } catch {}
      }
      if (entity === this.bot.entity) {
        this._lastHurtAt = Date.now();
        // entityHurt does not name the attacker. A hurt tick with an enderman
        // already in reach is the only attribution available, and it must
        // outlive the generic 5s window: an enderman on a 4s cadence that
        // teleports between swings otherwise reads as "peaceful" mid-fight
        // (iter179 slot_1: killed while the scan still yielded to it).
        try {
          const me = this.bot?.entity?.position;
          if (me) {
            let hurtBy = null;
            let hurtD = 6;
            for (const e of Object.values(this.bot.entities || {})) {
              if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
              if (this._mobName(e) !== "enderman") continue;
              const d = e.position.distanceTo(me);
              if (Number.isFinite(d) && d <= hurtD) {
                hurtBy = e;
                hurtD = d;
              }
            }
            if (hurtBy) this.bot._lastMobHurt = { id: hurtBy.id, name: "enderman", at: this._lastHurtAt };
            let pigHurt = null;
            let pigD = AGGRO_PIGLIN_CONTACT_D;
            for (const e of Object.values(this.bot.entities || {})) {
              if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
              if (this._mobName(e) !== "piglin") continue;
              const d = e.position.distanceTo(me);
              const dy = Math.abs(Number(e.position.y) - Number(me.y));
              if (!Number.isFinite(d) || d > pigD || dy > 2.4) continue;
              pigHurt = e;
              pigD = d;
            }
            if (pigHurt) this._noteAggroPiglin(pigHurt, this._lastHurtAt, "hurt");
          }
        } catch { /* diagnostics only */ }
        try {
          this.bot._lastHurtAt = this._lastHurtAt;
          const trail = Array.isArray(this.bot._hurtTrail) ? this.bot._hurtTrail : [];
          trail.push(this._lastHurtAt);
          while (trail.length && this._lastHurtAt - trail[0] > 7000) trail.shift();
          while (trail.length > 16) trail.shift();
          this.bot._hurtTrail = trail;
        } catch { /* diagnostics only */ }
        this._logCombatHurt(this._lastHurtAt);
        // A drowned hit from outside melee reach is a trident throw (or a
        // pod of them). Mark the throwers, take the yaw and lock the shield
        // up before engage() runs; the next ticks keep them covered.
        const rangedDrowned = this._noteRangedDrownedHurt(this._lastHurtAt);
        if (rangedDrowned) {
          this._lockedId = rangedDrowned.id;
          this._engagedUntil = Math.max(this._engagedUntil, Date.now() + 3000);
          this._stats.lastTarget = "drowned";
          this._faceThreat(rangedDrowned.position, "drowned");
          void this._startBlock();
          this._interruptPhaseForTrident("ranged-hurt");
        }
        // fire ticks hurt every second — engaging on them turns a burn
        // into a blind chase across the lava that lit it
        if (!this._burning()) this.engage({ holdMs: this.cfg.holdMsAfterHit * 2 });
        if (!this._closeMeleeThreats(8).length && !this._closeVisibleBlaze(3.4)) void this._tryEat(true);
      }
    };
    this.bot.on("entityHurt", this._onHurt);

    this._onEntitySwingArm = (entity) => {
      if (!this.running || this.mode === "off") return;
      this._notePiglinSwingArm(entity);
    };
    this.bot.on("entitySwingArm", this._onEntitySwingArm);

    this._onEntityGone = (entity) => {
      try {
        if (entity?.id != null) this._aggroPiglins?.delete?.(entity.id);
      } catch {}
      if (!entity || entity.id !== this._lockedId) return;
      if (this._isHostile(entity)) {
        this._stats.kills += 1;
        this.log(`[combat] kill? target gone id=${entity.id} name=${this._mobName(entity)}`);
      }
      this._lockedId = null;
    };
    this.bot.on("entityGone", this._onEntityGone);

    const tick = () => {
      if (!this.running) return;
      const t0 = performance.now();
      try {
        void this._tick();
      } catch (err) {
        this.log(`[combat] tick error: ${err?.message || err}`);
      }
      const dt = performance.now() - t0;
      this._stats.ticks += 1;
      this._stats.lastTickMs = Number(dt.toFixed(2));
      this._stats.sumTickMs += dt;
      if (dt > this._stats.maxTickMs) this._stats.maxTickMs = Number(dt.toFixed(2));
      this._timer = setTimeout(tick, this.cfg.intervalMs);
    };
    tick();
  }

  stop() {
    this.running = false;
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    if (this._packEscapeTimer) clearTimeout(this._packEscapeTimer); this._packEscapeTimer = null;
    if (this._onHurt) this.bot.removeListener("entityHurt", this._onHurt);
    if (this._onEntitySwingArm) this.bot.removeListener("entitySwingArm", this._onEntitySwingArm);
    if (this._onEntityGone) this.bot.removeListener("entityGone", this._onEntityGone);
    this._stopBlock();
    this._clearMotion();
    try {
      if (!this.bot._phaseMove) this.bot.pathfinder?.setGoal(null);
    } catch {
      /* ignore */
    }
  }

  _nonBlazeMeleeContact(maxDistance = 4.0, maxDy = 2.2, now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me || !this._inNether()) return null;
    let best = null;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      const d = e.position.distanceTo(me);
      const dy = Math.abs(Number(e.position.y) - Number(me.y));
      if (!Number.isFinite(d) || d > maxDistance || dy > maxDy) continue;
      const piglinAggro = name === "piglin" && (this._isHostile(e) || this._aggroPiglinContact(e, d, now));
      const endermanAggro = name === "enderman" && isAggroEnderman(bot, e, d);
      if (!(NON_BLAZE_CONTACT_MELEE.has(name) || piglinAggro || endermanAggro)) continue;
      if (!best || d < best.d) best = { e, d, name };
    }
    return best;
  }

  _logCombatHurt(now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    const hurtAt = Math.max(Number(this._lastHurtAt || 0), Number(bot?._lastHurtAt || 0));
    if (!me || !(hurtAt > 0) || Number(this._lastLoggedHurtAt || 0) === hurtAt) return false;
    if (now - Number(this._lastCombatHurtLogAt || 0) < 800) return false;
    let threat = null;
    let threatD = Infinity;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      const hostile = this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || NETHER_MELEE_THREATS.has(name) || name === "blaze";
      if (!hostile) continue;
      const d = e.position.distanceTo(me);
      if (!Number.isFinite(d) || d > 10 || d >= threatD) continue;
      threat = { e, name, d };
      threatD = d;
    }
    if (!threat) return false;
    this._lastCombatHurtLogAt = now;
    this._lastLoggedHurtAt = hurtAt;
    this._shieldDropState(now);
    const num = (v, digits = 1) => Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : "?";
    const hp = Number(bot?.health);
    const shield = bot?._shieldUseActive === true ? 1 : 0;
    const offhand = bot?.inventory?.slots?.[45]?.name === "shield" ? 1 : 0;
    const using = bot?.usingHeldItem === true ? 1 : 0;
    const blk = this._blocking === true ? 1 : 0;
    const upAgeMs = Number.isFinite(Number(this._shieldUpAt)) && Number(this._shieldUpAt) > 0 ? Math.max(0, now - Number(this._shieldUpAt)) : 0;
    const yawDeltaDeg = Number.isFinite(Number(this._lastYawDeltaDeg)) ? Number(this._lastYawDeltaDeg).toFixed(1) : "0.0";
    const owner = String(this._lastYawOwner || "none").replace(/[^a-z0-9_:-]/gi, "_").slice(0, 32);
    const dropReason = String(this._shieldDropReason || "none").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 32);
    const rawSlotRec = bot?._combatReflexShieldInterrupts?.slot || null;
    const qbsNow = Number.isFinite(Number(bot?.quickBarSlot)) ? Number(bot.quickBarSlot) : null;
    const slotAt = Number(rawSlotRec?.at || 0);
    const slotFresh = Number.isFinite(slotAt) && slotAt > 0 && slotAt <= now + 100 && now - slotAt <= 2500;
    const slotMatches = !!rawSlotRec && (
      (qbsNow != null && Number(rawSlotRec.nextSlot) === qbsNow) ||
      (Number.isFinite(Number(this._shieldQbs)) && Number(rawSlotRec.prevSlot) === Number(this._shieldQbs))
    );
    const slotRec = dropReason === "slotChange" && slotFresh && slotMatches ? rawSlotRec : null;
    const slotDiag = dropReason === "slotChange" && slotRec
      ? ` prevSlot=${slotRec?.prevSlot ?? "?"} nextSlot=${slotRec?.nextSlot ?? (qbsNow ?? "?")} item=${String(slotRec?.itemName || bot?.heldItem?.name || "?").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 32)} caller=${String(slotRec?.caller || "unknown").replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 32)}`
      : "";
    this.log(`[combat-hurt] hp=${num(hp, 1)} threat=${threat.name}@${num(threat.d, 1)}m shield=${shield} offhand=${offhand} using=${using} blk=${blk} upAgeMs=${Math.round(upAgeMs)} dropReason=${dropReason}${slotDiag} yawOwner=${owner} yawDeltaDeg=${yawDeltaDeg}`);
    return true;
  }

  _mobName(entity) {
    return String(entity?.name || entity?.displayName || entity?.username || "unknown")
      .toLowerCase()
      .replaceAll(" ", "_");
  }

  _wearingGoldArmor() {
    const slots = this.bot?.inventory?.slots || [];
    return [5, 6, 7, 8].some((slot) => /^golden_(helmet|chestplate|leggings|boots)$/.test(slots[slot]?.name || ""));
  }

  _piglinBaby(entity) {
    if (entity?.baby === true || entity?.isBaby === true) return true;
    try {
      const ix = this.bot?.registry?.entitiesByName?.piglin?.metadataKeys?.indexOf("baby") ?? -1;
      if (ix >= 0) return !!entity?.metadata?.[ix];
    } catch {
      /* metadata layout is version-dependent */
    }
    return false;
  }

  _piglinProvoked(entity) {
    if (!entity?.position || !this.bot?.entity?.position) return false;
    if (Date.now() - (this._lastHurtAt || 0) > 6000) return false;
    return entity.position.distanceTo(this.bot.entity.position) <= 12;
  }

  _isHostile(entity) {
    if (!entity) return false;
    if (entity.type === "player" || entity.username) {
      return this.cfg.allowPlayers === true && entity.username !== this.bot.username;
    }
    const name = this._mobName(entity);
    if (NEVER_ATTACK.has(name)) return false;
    if (/^(cod|salmon|squid|glow_squid|tropical_fish|pufferfish)$/.test(name)) return false;
    if (name === "drowned") {
      const feet = this.bot.blockAt(entity.position.floored());
      if (/water|kelp|seagrass|bubble/.test(String(feet?.name || ""))) return false;
    }
    if (isBossMobName(name)) return true;
    if (name === "piglin_brute") return true;
    // piglin neutral until provoked — treat brute as hostile always.
    // Must run BEFORE the kind check: minecraft-data files zombified_piglin
    // under "Hostile mobs", so the kind test alone engaged every ZP on
    // sight — the world-spawn portal kept a pack angry and 13 respawns in
    // a row died to "zombified_piglin" the bot itself was provoking
    if (name === "piglin") {
      // Vanilla 1.21 rule: adults are hostile to a visitor wearing no gold;
      // one worn golden piece pacifies sight-aggro. A recent hurt event near
      // the piglin is defensive provocation, but an unpacified piglin is
      // never a first-strike barter target. Babies stay passive.
      if (this._piglinBaby(entity)) return false;
      return !this._wearingGoldArmor() || this._piglinProvoked(entity);
    }
    if (name === "zombified_piglin") return false;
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
    return isHostileMobName(name);
  }

  _threatScore(entity, dist) {
    const name = this._mobName(entity);
    let base = THREAT_WEIGHT[name] || (this._isHostile(entity) ? 40 : 0);
    if (isBossMobName(name)) base += 200;
    if (EXPLODER.has(name) && dist < 6) base += 80;
    if (RANGED.has(name) && dist < 14) base += 25;
    if (name === "drowned" && this._rangedDrownedEntity(entity) && dist <= TRIDENT_REACT_RANGE) base = Math.max(base, 78);
    // closer = more urgent
    base += Math.max(0, 20 - dist);
    return base;
  }

  _endermanAggro(entity, dist = Infinity) {
    // Shared definition (world.js) — the split5 melee-yield scan and this
    // reflex must agree, or the reflex ignores the enderman the scan is
    // already yielding to (iter179 slot_1: burn loop while lastTarget=piglin).
    return isAggroEnderman(this.bot, entity, dist, { maxDistance: 8, hurtWindowMs: 5000 });
  }

  // iter203: the enderman is not in NETHER_MELEE_THREATS, so the low-hp cover
  // scan and the pick gate must read it directly. Nearest already-aggro
  // enderman (contact/fresh hurt/angry) within maxDistance at a matching
  // height — a calm body at range does not count.
  _closeAggroEnderman(maxDistance = 6, maxDy = 3.5) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "enderman") continue;
      if (Math.abs(e.position.y - me.y) > maxDy) continue;
      const d = e.position.distanceTo(me);
      if (!Number.isFinite(d) || d > bestD) continue;
      if (!this._endermanAggro(e, d)) continue;
      best = e;
      bestD = d;
    }
    return best;
  }

  _aggroPiglinBox() {
    if (!(this._aggroPiglins instanceof Map)) this._aggroPiglins = new Map();
    return this._aggroPiglins;
  }

  _notePiglinSwingArm(entity, now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!entity?.position || !me || entity.id == null || this._mobName(entity) !== "piglin" || this._piglinBaby(entity)) return false;
    const d = entity.position.distanceTo(me);
    const dy = Math.abs(Number(entity.position.y) - Number(me.y));
    if (!Number.isFinite(d) || d > 3.4 || dy > 2.4) return false;
    const hurtByThis = bot?._lastMobHurt?.id === entity.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const hasYaw = entity.yaw != null && Number.isFinite(Number(entity.yaw));
    const dx = me.x - entity.position.x;
    const dz = me.z - entity.position.z;
    const dh = Math.hypot(dx, dz);
    if (hasYaw && dh > 1e-4) {
      const yaw = Number(entity.yaw);
      const cosAngle = (-Math.sin(yaw)) * (dx / dh) + (-Math.cos(yaw)) * (dz / dh);
      if (!(cosAngle >= 0.45)) return false;
    } else if (!(entity.id === this._lockedId || this._piglinProvoked(entity) || hurtByThis || this._blocking)) {
      return false;
    }
    if (!(this._piglinSwingAt instanceof Map)) this._piglinSwingAt = new Map();
    this._piglinSwingAt.set(entity.id, now);
    for (const [id, at] of this._piglinSwingAt) {
      if (now - Number(at || 0) > 4000) this._piglinSwingAt.delete(id);
    }
    return this._noteAggroPiglin(entity, now, "shield-block");
  }

  _noteAggroPiglin(e, now = Date.now(), reason = "contact") {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!e?.position || !me || e.id == null || this._mobName(e) !== "piglin" || this._piglinBaby(e)) return false;
    const d = e.position.distanceTo(me);
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    if (!Number.isFinite(d) || d > AGGRO_PIGLIN_CONTACT_D || dy > 2.4) return false;
    const hurtByThis = bot?._lastMobHurt?.id === e.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const provenShieldBlock = reason === "shield-block";
    if (!(hurtByThis || provenShieldBlock || this._isHostile(e) || e.kind === "Hostile mobs" || this._piglinProvoked(e))) return false;
    const box = this._aggroPiglinBox();
    const rec = box.get(e.id) || { firstAt: now };
    rec.at = now;
    rec.contactAt = now;
    rec.reason = String(reason || "contact").slice(0, 32);
    box.set(e.id, rec);
    while (box.size > 12) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [id, row] of box) {
        const at = Number(row?.contactAt || row?.at || 0);
        if (at < oldestAt) {
          oldestAt = at;
          oldestId = id;
        }
      }
      if (oldestId == null) break;
      box.delete(oldestId);
    }
    return true;
  }

  _pruneAggroPiglins(now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    const box = this._aggroPiglinBox();
    if (!me) {
      box.clear();
      return;
    }
    const byId = new Map();
    for (const ent of Object.values(bot?.entities || {})) {
      if (ent?.id != null) byId.set(ent.id, ent);
    }
    for (const [id, rec] of box) {
      const ent = byId.get(id) || null;
      const gone = !ent?.position || ent.isValid === false;
      const d = !gone ? ent.position.distanceTo(me) : Infinity;
      const dy = !gone ? Math.abs(Number(ent.position.y) - Number(me.y)) : Infinity;
      if (gone || !Number.isFinite(d) || d > AGGRO_PIGLIN_CLEAR_D || now - Number(rec?.contactAt || rec?.at || 0) > AGGRO_PIGLIN_IDLE_MS) {
        box.delete(id);
        continue;
      }
      if (d <= AGGRO_PIGLIN_CONTACT_D && dy <= 2.4) {
        rec.at = now;
        rec.contactAt = now;
      }
    }
  }

  _aggroPiglinContact(e, d, now = Date.now()) {
    const me = this.bot?.entity?.position;
    if (!e?.position || !me || e.id == null || this._mobName(e) !== "piglin") return false;
    this._pruneAggroPiglins(now);
    if (!this._aggroPiglinBox().has(e.id)) return false;
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    return d <= 3.4 && dy <= 2.0;
  }

  _attackBanContactWanted(e, d, now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!e?.position || !me || !Number.isFinite(d)) return false;
    const name = this._mobName(e);
    if (!ATTACK_BAN_CONTACT_MELEE.has(name)) return false;
    const hurtByThis = e?.id != null && bot?._lastMobHurt?.id === e.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const freshHurt = hurtByThis || (now - Number(bot?._lastHurtAt || 0) < 2500);
    const persistentPiglin = name === "piglin" && this._aggroPiglinContact(e, d, now);
    if (name === "piglin" && freshHurt) this._noteAggroPiglin(e, now, hurtByThis ? "mob-hurt" : "fresh-hurt");
    if (name === "piglin" && !freshHurt && !persistentPiglin) return false;
    if (!(this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || hurtByThis || persistentPiglin)) return false;
    const dy = Math.abs(Number(e.position.y) - Number(me.y));
    if (name === "piglin") return freshHurt || persistentPiglin;
    if (name === "wither_skeleton") return freshHurt || this._witherInContact(e, d);
    return freshHurt || (d <= 3.4 && dy <= 2.0);
  }

  _attackBanNonContact(e, d, now = Date.now()) {
    const bot = this.bot;
    if (e?.id == null) return false;
    const until = Number(bot?._attackBan?.get?.(e.id) || 0);
    if (!(until > now)) return false;
    return !this._attackBanContactWanted(e, d, now);
  }

  _witherFreshHurt(target, now = Date.now()) {
    const bot = this.bot;
    const hurtByThis = target?.id != null && bot?._lastMobHurt?.id === target.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const hurtAt = Math.max(Number(bot?._lastHurtAt || 0), Number(this._lastHurtAt || 0));
    return hurtByThis || (hurtAt > 0 && now - hurtAt < 2500);
  }

  _witherInContact(target, dist = null) {
    const me = this.bot?.entity?.position;
    if (!target?.position || !me) return false;
    let d = Number(dist);
    if (!Number.isFinite(d)) {
      try {
        d = target.position.distanceTo(me);
      } catch {
        d = NaN;
      }
    }
    if (!Number.isFinite(d)) return false;
    const dy = Math.abs(Number(target.position.y) - Number(me.y));
    return d <= 3.4 && dy <= 2.0;
  }

  _witherHitProgress(target, now = Date.now()) {
    const bot = this.bot;
    if (target?.id == null) return false;
    const hitAt = Number(bot?._combatReflexHitAt || 0);
    if (bot?._combatReflexHitTarget?.id === target.id && hitAt > 0 && now - hitAt < 4000) return true;
    const hurtAt = Number(bot?._combatReflexTargetHurtAt || 0);
    return bot?._combatReflexTargetHurt?.id === target.id && hurtAt > 0 && now - hurtAt < 4000;
  }

  _releaseWitherNonContact(target, dist, hp, now = Date.now()) {
    const bot = this.bot;
    if (!target?.position || target.id == null || !(Number(hp) >= 16) || !(Number.isFinite(dist) && dist > 3.15)) {
      this._witherNoProgress = null;
      return false;
    }
    if (this._witherFreshHurt(target, now) || this._witherHitProgress(target, now)) {
      this._witherNoProgress = null;
      return false;
    }
    const rec = this._witherNoProgress && typeof this._witherNoProgress === "object" ? this._witherNoProgress : null;
    if (!rec || rec.id !== target.id) {
      this._witherNoProgress = { id: target.id, since: now };
      return false;
    }
    if (now - Number(rec.since || now) < 4000) return false;
    bot._attackBan = bot._attackBan || new Map();
    bot._attackBan.set(target.id, now + 15000);
    this._witherNoProgress = null;
    if (this._lockedId === target.id) this._lockedId = null;
    this._engagedUntil = 0;
    if (bot?._combatInterruptTarget === "wither_skeleton") bot._combatInterruptUntil = 0;
    const dText = Number.isFinite(dist) ? dist.toFixed(1) : "?";
    this.log(`[combat] wither non-contact stall -> ban ${target.id} d=${dText}`);
    return true;
  }

  _clearAttackBanForContact(e, now = Date.now()) {
    const bot = this.bot;
    if (e?.id == null) return;
    try {
      bot._attackBan?.delete?.(e.id);
    } catch {}
    if (this._hitWatchId === e.id) {
      this._hitWatchId = null;
      this._hitWatchAt = now;
      this._hitWatchHits = this._stats.hits;
    }
  }

  _pickBestThreat(options = {}) {
    const bot = this.bot;
    if (!bot?.entity) return null;
    const now = Date.now();
    // m2b26 P0-1: a close ground melee keeps target priority over a phantom.
    const groundMelee = this._groundMeleeContact(3.5);
    // Bosses: look farther
    let maxD = options.maxDistance ?? this.cfg.engageDistance;
    const anyBoss = Object.values(bot.entities || {}).some(
      (e) => e && e !== bot.entity && isBossMobName(this._mobName(e))
    );
    if (anyBoss) maxD = Math.max(maxD, 80);
    // A trident-drowned is a ranged threat even while _isHostile refuses it
    // for standing in water (the water check exists to stop chases, not to
    // make the pod invisible).
    const hostiles = Object.values(bot.entities || {}).filter(
      (e) => e && e.position && e !== bot.entity
        && (this._isHostile(e) || isBossMobName(this._mobName(e)) || this._rangedDrownedEntity(e, now))
        && (this._mobName(e) !== "phantom" || (this._phantomDiveWindow(e) && (!groundMelee || e.position.distanceTo(bot.entity.position) < groundMelee.d - 0.05)))
    );
    // Nether ledge rule: on a rim, magma cubes and zombified piglins past
    // melee reach are never picked — the chase walks the edge. _tick holds
    // the same line for a lock taken before the footing went bad.
    const edgeHold = this._inNether() && this._edgeNear();
    let best = null;
    let bestScore = -Infinity;
    for (const e of hostiles) {
      if (options.name && this._mobName(e) !== String(options.name).toLowerCase()) continue;
      const d = e.position.distanceTo(bot.entity.position);
      const banUntil = bot._attackBan?.get(e.id) || 0;
      if (banUntil > now) {
        if (!this._attackBanContactWanted(e, d, now)) continue;
        this._clearAttackBanForContact(e, now);
      }
      if (!Number.isFinite(d) || d > maxD) continue;
      const eName = this._mobName(e);
      if (edgeHold && EDGE_HOLD_MOBS.has(eName) && d > EDGE_HOLD_REACH) continue;
      // Melee-aggro LOS gate (runs 073723/074734): entities load through
      // walls, so "spider 23" sealed behind stone kept winning the threat
      // scan and GoalFollow ground out four 10s hit-watches against the
      // wall between, interrupting the climb and smelt. Offense only —
      // the seal/partition/backstop reads elsewhere stay unchanged; a
      // hostile with no eye-line, or >3.5m off our level, joins the ignore
      // list ~30s (the same _attackBan convention as the 0-hits ban in
      // _tick) instead of initiating an approach. A thrown LOS check keeps
      // the target, like the old canSeeBlock fallback; berserk-mode prey
      // stays ungated (foliage is a full cube — a cow under leaves is
      // still dinner).
      const bossMob = isBossMobName(eName);
      const rangedDrowned = eName === "drowned" && this._rangedDrownedEntity(e, now);
      const trueHostile = bossMob || e.kind === "Hostile mobs" || isHostileMobName(eName) || this._isHostile(e);
      // A trident flies over the crest: the off-level/no-LOS gate below is
      // for melee chases, so it must not hide a ranged thrower (run #8's
      // drowned sat ~5 blocks below the hilltop at 9.9m).
      if (!bossMob && trueHostile && !rangedDrowned) {
        let los = true;
        try {
          los = hasLosTo(bot, e.position);
        } catch {
          /* if LOS check unsupported, keep the target */
        }
        if (!los || Math.abs(e.position.y - bot.entity.position.y) > 3.5) {
          // iter203: a close, already-aggro enderman behind a broken LOS is
          // not a safe drop — it teleports and lands -7 from behind. Face
          // it and raise the shield in place (no chase through the wall)
          // instead of walking the line with a silent continue.
          const dy = Math.abs(e.position.y - bot.entity.position.y);
          if (eName === "enderman" && d <= 6.5 && dy <= 3.5 && this._endermanAggro(e, d)) {
            if (d <= 6.0) {
              this._faceThreat(e.position);
              void this._startBlock();
            }
            continue;
          }
          const hurtByThis = bot?._lastMobHurt?.id === e.id && Date.now() - Number(bot?._lastMobHurt?.at || 0) < 5000;
          const freshHurt = hurtByThis || (d <= 3.5 && Date.now() - Number(bot?._lastHurtAt || 0) < 1600);
          const magmaContact = eName === "magma_cube" && d <= 3.15 && dy <= 2.5;
          const activeMelee = magmaContact || (eName === "piglin" && this._isHostile(e)) || hurtByThis;
          const closeMeleeContact = NETHER_MELEE_THREATS.has(eName) && d <= 3.5 && dy <= 2.4 && (freshHurt || activeMelee);
          if (!closeMeleeContact) {
            if (d > 8) {
              bot._attackBan = bot._attackBan || new Map();
              bot._attackBan.set(e.id, Date.now() + 30000);
            }
            continue;
          }
        }
      }
      // A peaceful enderman is never engaged — looking at it is the aggro
      // trigger itself. Once it is already close/attacking, however, ignoring
      // it leaves the bot holding a blaze bailout while being killed.
      if (eName === "enderman" && !this._endermanAggro(e, d)) continue;
      // iter178: a point-blank aggro enderman outranks a farther blaze (90) —
      // it is the mob actually landing hits while the reflex farms.
      const score = this._threatScore(e, d) + (eName === "enderman" && d <= 4 ? 60 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  _isArmed() {
    const items = this.bot?.inventory?.items?.() || [];
    // any real weapon — a stone sword still wins a knockback trade vs a
    // creeper; bare hands lose it (underground deaths)
    return items.some((i) => /_sword|_axe|trident|bow|crossbow/.test(i.name));
  }

  _netherMeleeShieldedArmorless() {
    const bot = this.bot;
    const items = bot?.inventory?.items?.() || [];
    const shielded = bot?.inventory?.slots?.[45]?.name === "shield" || items.some((i) => i?.name === "shield");
    if (!shielded) return false;
    const worn = [5, 6, 7, 8].map((slot) => bot?.inventory?.slots?.[slot]).filter(Boolean);
    return Number(armorPoints(worn) || 0) <= 0;
  }

  _lowHpNetherMeleeShieldGuard(target, hp = Number(this.bot?.health ?? 20), dist = null) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!target?.position || !me) return false;
    const name = this._mobName(target);
    if (!/^(wither_skeleton|piglin|piglin_brute|hoglin|zoglin)$/.test(name)) return false;
    const hpN = Number(hp);
    const hurtAt = Math.max(Number(bot?._lastHurtAt || 0), Number(this._lastHurtAt || 0));
    const freshHurt = hurtAt > 0 && Date.now() - hurtAt <= 4000;
    const lowEnough = name === "wither_skeleton" ? hpN <= 13 || (hpN < 16 && freshHurt) : hpN <= 13;
    if (!lowEnough) return false;
    const d = Number.isFinite(dist) ? dist : target.position.distanceTo(me);
    if (!Number.isFinite(d) || d > 3.6 || Math.abs(Number(target.position.y) - Number(me.y)) > 2.2) return false;
    return this._netherMeleeShieldedArmorless();
  }

  _lowHpWitherShieldGuard(target, hp = Number(this.bot?.health ?? 20), dist = null) {
    return this._lowHpNetherMeleeShieldGuard(target, hp, dist);
  }

  _dropOpenAtLeast4(x, y, z) {
    const bot = this.bot;
    if (![x, y, z].every(Number.isFinite) || typeof bot?.blockAt !== "function") return false;
    for (let dy = 1; dy <= 4; dy++) {
      let b = null;
      try {
        b = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y) - dy, Math.floor(z)));
      } catch {
        return false;
      }
      if (!b) return false;
      if (b.boundingBox === "block" && !/^(air|cave_air|void_air)$/.test(String(b.name || ""))) return false;
    }
    return true;
  }

  _dropEdgeKnockbackGuard(target, hp = Number(this.bot?.health ?? 20), dist = null) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!this._inNether() || !target?.position || !me || !(Number(hp) < 18)) return false;
    const name = this._mobName(target);
    if (!/^(wither_skeleton|piglin|piglin_brute|hoglin|zoglin)$/.test(name)) return false;
    const d = Number.isFinite(dist) ? dist : target.position.distanceTo(me);
    const dy = Math.abs(Number(target.position.y) - Number(me.y));
    if (!Number.isFinite(d) || d > 3.6 || dy > 2.2) return false;
    if (!this._netherMeleeShieldedArmorless()) return false;
    const p = me.floored();
    const tx = target.position.x - me.x;
    const tz = target.position.z - me.z;
    const len = Math.hypot(tx, tz) || 1;
    let supportedNear = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue;
        if (!this._dropOpenAtLeast4(p.x + dx, p.y, p.z + dz)) supportedNear += 1;
      }
    }
    // Sparse selftest worlds often model only the bot's own floor cell. A real
    // knockback shelf has solid footing around one isolated hole; require that
    // support context so abstract empty cells cannot veto every melee trade.
    if (supportedNear < 2) return false;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dz) continue;
        const toward = (dx * tx + dz * tz) / len;
        if (toward > 0.15) continue;
        if (this._dropOpenAtLeast4(p.x + dx, p.y, p.z + dz)) return true;
      }
    }
    return false;
  }

  _netherMeleeEntityNear(pos, maxDistance = 3.6) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me || !pos) return null;
    let best = null;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      if (!/^(wither_skeleton|piglin|piglin_brute|hoglin|zoglin)$/.test(name)) continue;
      const d = e.position.distanceTo(me);
      const dy = Math.abs(Number(e.position.y) - Number(me.y));
      const posD = Math.hypot(Number(e.position.x) - Number(pos.x), Number(e.position.z) - Number(pos.z));
      if (!Number.isFinite(d) || d > maxDistance || dy > 2.2 || posD > 1.2) continue;
      if (!best || d < best.d) best = { e, d };
    }
    return best;
  }

  _netherMeleeWallGuardAt(pos, hp = Number(this.bot?.health ?? 20)) {
    const hit = this._netherMeleeEntityNear(pos, 3.6);
    if (!hit?.e) return false;
    if (!this._isArmed()) return false;
    if (!this._lowHpNetherMeleeShieldGuard(hit.e, hp, hit.d)) return false;
    if (this._witherFinishConfirmed(hit.e)) return false;
    return !(this._mobName(hit.e) === "wither_skeleton" && this._witherLegacyPinnedWallException(hit.e, hp));
  }

  _witherFinishConfirmed(target) {
    const hp = Number(target?.health ?? target?.hp);
    if (!Number.isFinite(hp) || hp <= 0) return false;
    const items = this.bot?.inventory?.items?.() || [];
    const weapon = this.bot?.heldItem?.name || items.find((i) => /_sword|_axe|trident/.test(i?.name || ""))?.name || "";
    return huntWeaponDamage(weapon) >= hp;
  }

  _witherLegacyPinnedWallException(target, hp = Number(this.bot?.health ?? 20)) {
    if (!target?.position || this._anyRetreat(target.position) || this._witherEffectActive()) return false;
    return !this._burning() && Number(hp) === 13;
  }

  _witherLegacyPinnedSwingException(target, hp = Number(this.bot?.health ?? 20)) {
    if (this._witherLegacyPinnedWallException(target, hp)) return true;
    if (!target?.position || this._anyRetreat(target.position) || this._witherEffectActive()) return false;
    return this._burning() && Number(hp) === 12;
  }

  // iron+ weaponry or real armor — the line where an overmatched mob stops
  // being a death sentence: an iron sword clears a silverfish swarm faster
  // than the call-out replenishes it, armor makes cave-spider poison
  // survivable. A wooden/stone kit loses the same trade every time.
  _wellArmed() {
    const items = this.bot?.inventory?.items?.() || [];
    const ironWeapon = items.some((i) => /^(iron|diamond|netherite)_(sword|axe|shovel|pickaxe)$|trident|bow|crossbow/.test(i.name));
    const ironArmor = items.filter((i) => /^(iron|diamond|netherite|golden)_(helmet|chestplate|leggings|boots)$/.test(i.name)).length >= 2;
    return ironWeapon || ironArmor;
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

  _shieldCooldownActive(now = Date.now()) {
    const bot = this.bot;
    const until = Math.max(
      Number(bot?._shieldCooldownUntil || 0),
      Number(bot?._shieldUseCooldownUntil || 0),
      Number(bot?._shieldBlockedUntil || 0),
      Number(bot?._shieldCooldownEndAt || 0)
    );
    return Number.isFinite(until) && until > now;
  }

  _shieldDropState(now = Date.now()) {
    const bot = this.bot;
    const serverUp = bot?._shieldUseActive === true;
    const usingFalse = bot?.usingHeldItem === false;
    if (this._shieldDropReason === "stopBlock" && usingFalse) {
      return { active: false, serverUp, usingFalse, reason: "stopBlock", spurious: false };
    }
    const confirmed = this._blocking ? this._confirmedShieldInterruption(now) : null;
    if (confirmed) {
      this._resetShieldReadiness(confirmed);
      return { active: false, serverUp, usingFalse, reason: confirmed, spurious: false };
    }
    if (!serverUp) return { active: false, serverUp, usingFalse, reason: this._shieldDropReason === "stopBlock" ? "stopBlock" : "none", spurious: false };
    if (!usingFalse) {
      this._shieldDropReason = "none";
      const qbs = Number(bot?.quickBarSlot);
      if (Number.isFinite(qbs)) this._shieldQbs = qbs;
      return { active: true, serverUp, usingFalse, reason: "none", spurious: false };
    }
    const reason = "entityStatusFalse";
    this._shieldDropReason = reason;
    return { active: false, serverUp, usingFalse, reason, spurious: true };
  }

  _shieldReady(now = Date.now()) {
    if (this._blocking !== true) return false;
    const upAt = Number(this._shieldUpAt || 0);
    if (upAt > 0) return now - upAt >= 250;
    // Legacy/manual fixtures may pre-seed an already-server-active block with
    // only _blockSince. New raises always stamp _shieldUpAt and obey 250ms;
    // the pre-seeded continuous-block fallback keeps the iter120/135 contract.
    const since = Number(this._blockSince || 0);
    return this.bot?._shieldUseActive === true && this.bot?.usingHeldItem !== false && since > 0 && now - since >= 120;
  }

  _stopBlock() {
    if (!this._blocking) return;
    if (!this._eatLockActive()) deactivateShieldUse(this.bot);
    else try { this.bot._shieldUseActive = false; this.bot.usingHeldItem = false; } catch {}
    this._blocking = false;
    this._resetShieldReadiness("stopBlock");
    this._lastShieldStopAt = Date.now();
  }

  _defenseMoveActive(now = Date.now()) {
    return now < (this._frontStepUntil || 0) || now < (this._coverMoveUntil || 0);
  }

  async _ensureGear(force = false, target = null) {
    if (!this._preparedMutationValid()) return;
    const now = Date.now();
    if (this.bot._placingTower) return; // tower hop+place owns the hand
    if (this._eatLockActive() || this.bot._toolLock) return; // eat or a diamond-pick dig owns the hand
    const moldUntil = Math.max(Number(this.bot?._moldPlacingUntil || 0), Number(this.bot?.state?._moldPlacingUntil || 0));
    if (!this._inNether() && this.bot.inventory?.slots?.[45]?.name !== "shield" && (this.bot.inventory?.items?.() || []).some((i) => i.name === "shield") && now - Number(this._lastShieldOffhandAt || 0) > 2000) {
      this._lastShieldOffhandAt = now;
      try { await equipBestShield(this.bot); } catch { /* keep hand */ }
    }
    // m3a-aggro arbitration (m2m6 lock preserved): during the mold window the
    // hand belongs to placeBlock unless a hostile is inside 6m (or just hit) or
    // a phantom is mid-dive — an inevitable attack ~0.4s away pierces the lock.
    if (moldUntil > now && !this._hostileContactWithin(6.0) && !this._divingPhantom()) return; // mold equip→click owns the hand
    if (this._divingPhantom()) return; // an active dive owns the hand; no foreign slotChange
    if (!force && now - this._lastEquipAt < this.cfg.equipEveryMs && (this.bot.inventory?.slots?.[45]?.name === "shield" || this._hasShieldSpare())) return;
    this._lastEquipAt = now;
    try {
      if (this._eatLockActive()) return;
      if (!this._weaponSwapBlocked(now)) await equipBestWeapon(this.bot);
      if (!this._preparedMutationValid()) return;
      if (this._eatLockActive()) return;
      const name = target ? this._mobName(target) : "";
      // Enderman: do NOT wear pumpkin — it makes them ignore us and never close for melee.
      // Look-at-feet + water + aggressive chase instead.
      // Prefer shield vs axe raiders / ranged; keep totem if no shield
      const needShield =
        !name ||
        RANGED.has(name) ||
        name === "phantom" ||
        name === "vindicator" ||
        name === "ravager" ||
        name === "piglin_brute" ||
        EXPLODER.has(name);
      if (needShield) {
        if (!this._eatLockActive()) await equipBestShield(this.bot);
      } else {
        const totem = this.bot.inventory.items().find((i) => i.name === "totem_of_undying");
        if (totem) {
          try {
            if (!this._eatLockActive()) await this.bot.equip(totem, "off-hand");
          } catch {
            if (!this._eatLockActive()) await equipBestShield(this.bot);
          }
        } else if (!this._eatLockActive()) {
          await equipBestShield(this.bot);
        }
      }
    } catch {
      /* inventory race */
    }
  }

  _eatLockActive(now = Date.now()) {
    const bot = this.bot;
    return !!(bot?._eating || Number(bot?._eatBusyUntil || 0) > now || Number(bot?._eatingUntil || 0) > now);
  }

  _clearEatLock() {
    const bot = this.bot;
    try {
      bot._eating = false;
      bot._eatBusyUntil = 0;
      bot._eatingUntil = 0;
    } catch {}
  }

  _criticalEatInterrupt(threat, now = Date.now()) {
    if (!this._eatLockActive(now)) return false;
    const bot = this.bot;
    const e = threat?.e || threat;
    const hp = Number(bot?.health ?? 20);
    const d = this._threatDistance(threat);
    const hurtAt = Number(bot?._lastHurtAt || 0);
    const freshHurt = hurtAt > 0 && now - hurtAt < 1600;
    const hurtByThis = e?.id != null && bot?._lastMobHurt?.id === e.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
    const dive = this._divingPhantom();
    if (dive?.position && dive.position.distanceTo(bot.entity.position) <= 4.5) return true;
    if (Number.isFinite(d) && d <= 3.6 && hp <= 8) return true;
    if ((threat?.name === "drowned" || this._mobName(e) === "drowned") && Number.isFinite(d) && d <= 4.5 && (freshHurt || hurtByThis || hp <= 8)) return true;
    // m2b26 P0-2: any close melee contact cancels an in-flight bite.
    if (this._groundMeleeContact(4.5)) return true;
    return !!(Number.isFinite(d) && d <= 2.35 && (freshHurt || hurtByThis));
  }

  _abortEatForMeleeDefense(threat = null) {
    const bot = this.bot;
    if (!this._eatLockActive()) return false;
    if (!this._criticalEatInterrupt(threat)) return false;
    deactivateShieldUse(bot);
    if (this._blocking) { this._blocking = false; this._resetShieldReadiness("eat"); }
    this._eatRun = Number(this._eatRun || 0) + 1;
    this._eatAbortUntil = Date.now() + 1500;
    this._clearEatLock();
    try {
      bot._lastEatFailureReason = { reason: "blocked-by-melee", at: Date.now() };
    } catch {}
    return true;
  }

  // A passive/out-of-reach melee body nearby must not steal the movement goal:
  // only a real contact state — low hp, fresh hurt, or inside melee reach — may
  // arm _combatInterruptUntil and halt a fortress/spawner approach every tick.
  _meleeDefenseWanted(threat, now = Date.now()) {
    const bot = this.bot;
    if (!(Number(bot?.health ?? 20) > 14.9)) return true;
    const hurtAt = Number(bot?._lastHurtAt || 0);
    if (hurtAt > 0 && now - hurtAt < 2500) return true;
    // iter203: an enderman is absent from NETHER_MELEE_THREATS, so at hp
    // 15..20 with no fresh hurt the iter193 calm gate would drop it. Its
    // -7 hit at 6m is contact enough to keep the defense armed; the calm
    // piglin rule below is untouched.
    const e = threat?.e || threat;
    const name = threat?.name || this._mobName(e);
    const d = this._threatDistance(threat);
    if (name === "enderman" && Number.isFinite(d) && d <= 6.0 && this._endermanAggro(e, d)) return true;
    const reach = Number(this.cfg?.meleeDistance) || 3.15;
    return !(Number.isFinite(d) && d > reach);
  }

  _threatDistance(threat) {
    if (Number.isFinite(threat?.d)) return threat.d;
    const me = this.bot?.entity?.position;
    const pos = threat?.e?.position || threat?.position;
    if (!me || !pos) return NaN;
    try {
      return me.distanceTo(pos);
    } catch {
      return NaN;
    }
  }

  _noteMeleeDefense(threat, now) {
    const bot = this.bot;
    const e = threat?.e || threat;
    if (!e?.position) return;
    const name = threat?.name || this._mobName(e);
    if (!this._meleeDefenseWanted(threat, now)) return;
    if (e.id != null && this._lockedId !== e.id) this._stats.engages += 1;
    if (e.id != null) this._lockedId = e.id;
    this._engagedUntil = Math.max(this._engagedUntil, now + 1500);
    this._stats.lastTarget = name;
    this._chaseGoal(null);
    try {
      bot.pathfinder?.setGoal(null);
      bot.stopDigging?.();
      if (bot._phaseMove && bot._phaseMove !== "obsidian") bot._phaseMove = null;
      if (!this._defenseMoveActive(now)) bot.clearControlStates?.();
    } catch {}
    bot._combatInterruptUntil = now + 1400;
    bot._combatInterruptTarget = name;
    this._abortEatForMeleeDefense(threat);
    this._faceThreat(e.position, name);
  }

  async _tryEat(force = false, want = null, opts = {}) {
    if (!this._preparedMutationValid()) return false;
    if (this._blazeSwarmPinActive()) return false;
    const bot = this.bot;
    const now = Date.now();
    if (!force && now < Number(this._eatAbortUntil || 0)) return false;
    if (bot._placingTower) return false; // tower hop+place owns the hand
    // Never trade the shield for a bite under trident fire: the consume takes
    // ~2s and the next throw lands inside it (run #8 ate at hp 5.6 with a
    // drowned at 9.5m; using went 1->0 before the killing trident).
    if (bot.inventory?.slots?.[45]?.name === "shield" && (this._rangedDrownedThreat(TRIDENT_REACT_RANGE, now) || this._incomingTrident(TRIDENT_REACT_RANGE))) return false;
    if (!opts.covered && bot.inventory?.slots?.[45]?.name === "shield" && this._shieldMeleeHold()) return false;
    if (!opts.covered && this._shieldThreat(4.5)?.name === "drowned") return false;
    if (!opts.covered) {
      // m2b26 P0-2: no unprotected bite with any close melee (or diving phantom).
      const dive = this._divingPhantom();
      const diveNear = !!dive?.position && dive.position.distanceTo(bot.entity.position) <= 4.5;
      if (this._groundMeleeContact(4.5) || diveNear) return false;
    }
    const criticalNetherEat = this._inNether() && Number(bot.health ?? 20) <= 15 && Number(bot.food ?? 20) <= 17;
    if (this._inNether() && !opts.covered && !criticalNetherEat && (this._closeMeleeThreats(8).length || this._closeVisibleBlaze(3.4))) return false;
    if (this._inNether() && !opts.covered && criticalNetherEat) {
      const openMelee = this._closeMeleeThreats(8).some((t) => {
        if (!(t?.d <= 2.2)) return false;
        try {
          return hasLosTo(bot, t.e?.position || t.position);
        } catch {
          return true;
        }
      });
      if (openMelee || this._closeVisibleBlaze(2.2) || this._incomingProjectile(12)) return false;
    }
    if (this._eatLockActive(now)) return false; // a second consume cancels the one in flight
    if (typeof bot.food === "number" && bot.food >= 20) return false;
    if (now - this._lastEatAt < 2500 && !force) return false;
    const hp = Number(bot.health);
    const food = Number(bot.food);
    if (!force && hp > this.cfg.eatBelowHealth && food > this.cfg.eatBelowFood) return false;
    // `want` pins the bite (the edge-hold's cooked_porkchop) instead of
    // letting the pick order burn a golden apple meant for a boss
    const item = want || pickBestFood(bot);
    if (!item) return false;
    // the eat action lane (ensureFed) holds the same hand — concurrent
    // consume() calls hard-cancel each other and nothing ever lands
    // (20:33: seven "ate" logs, food pinned at 13). Defer a tick instead.
    if (bot._eatBusyUntil && Date.now() < bot._eatBusyUntil) return false;
    const eatRun = (this._eatRun = Number(this._eatRun || 0) + 1);
    this._lastEatAt = now;
    this._stopBlock();
    deactivateShieldUse(bot);
    this._clearMotion();
    // flag the equip window too; consumeFood owns the flag through the bite
    bot._eating = true;
    bot._eatBusyUntil = Date.now() + 4000;
    const eatGuardUntil = Date.now() + 4200;
    bot._eatingUntil = eatGuardUntil;
    let ate = false;
    try {
      if (!bot._phaseMove) bot.pathfinder?.setGoal(null);
      await bot.equip(item, "hand");
      if (!this._preparedMutationValid()) return false;
      const res = await consumeFood(bot, item, { ...opts, allowRetry: false });
      ate = res?.ok === true;
      if (ate) this._stats.eats += 1;
    } catch {
      ate = false;
    } finally {
      if (this._eatRun === eatRun) {
        bot._eating = false;
        bot._eatBusyUntil = 0;
        if (bot._eatingUntil === eatGuardUntil) bot._eatingUntil = 0;
      }
    }
    if (!ate) return false;
    // weapon goes back only after _eating is cleared — equipping mid-bite
    // cancels the animation. Boss steps own the hotbar themselves.
    if (!this._eatLockActive() && !this._weaponSwapBlocked()) {
      const locked = this._lockedId != null ? bot.entities[this._lockedId] : null;
      if (!locked || !isBossMobName(this._mobName(locked))) {
        try {
          await equipBestWeapon(bot);
        } catch {
          /* restore is best-effort; the bite already landed */
        }
      }
    }
    return true;
  }

  async _startBlock() {
    if (!this._preparedMutationValid()) return;
    const bot = this.bot;
    const now = Date.now();
    if (this._shieldCooldownActive(now)) { if (this._blocking) this._stopBlock(); return; }
    const dropState = this._shieldDropState(now);
    const shieldActive = dropState.active;
    const stampLiveAdoption = () => {
      const adoptedAt = Date.now();
      if (!(Number(this._blockSince) > 0)) this._blockSince = adoptedAt;
      if (!(Number(this._shieldUpAt) > 0)) this._shieldUpAt = Number(this._blockSince) || adoptedAt;
    };
    if (this._blocking && shieldActive) {
      // A pre-seeded continuous block (_blocking=true before this raise path)
      // is legacy state: leave _shieldUpAt zero so _shieldReady can use the
      // caller-supplied _blockSince instead of restarting a fresh warm-up.
      if (!(Number(this._shieldUpAt) > 0) && !(Number(this._blockSince) > 0)) this._blockSince = now;
      return;
    }
    if (this._blocking && !shieldActive) {
      if (dropState.serverUp && dropState.spurious) {
        if (now - Number(this._lastShieldRaiseAt || 0) >= 450) {
          this._lastShieldRaiseAt = now;
          try {
            if (!this._preparedMutationValid()) return;
            activateShieldOnce(bot, true);
          } catch {
            /* rate-limited re-raise is best-effort */
          }
        }
        return;
      }
      this._blocking = false;
      this._resetShieldReadiness(dropState.reason && dropState.reason !== "none" ? dropState.reason : "serverDown");
    }
    if (this._eatLockActive()) return; // off-hand shield raise cancels the eat
    const items = bot.inventory.items();
    const shield = bot.inventory.slots[45]?.name === "shield" ? bot.inventory.slots[45] : items.find((i) => i.name === "shield");
    if (!shield) return;
    const held = bot.heldItem?.name || "";
    const stampRaise = () => {
      const raisedAt = Date.now();
      this._lastShieldRaiseAt = raisedAt;
      this._shieldUpAt = raisedAt;
      this._blockSince = raisedAt;
    };
    try {
      if (!this._eatLockActive() && !this._blazeSwarmPinActive() && bot.inventory.slots[45]?.name !== "shield") {
        const equipped = await equipBestShield(bot);
        if (!this._preparedMutationValid()) return;
        if (!equipped && bot.inventory.slots[45]?.name !== "shield") return;
      }
      if (this._eatLockActive()) return;
      // off-hand only. Main-hand use would pour or take the pick/sword off the bar.
      if (/water/.test(held) || /water/.test(bot.inventory.slots[45]?.name || "")) return;
      if (!this._preparedMutationValid()) return;
      const raised = activateShieldOnce(bot, true);
      if (raised) {
        stampRaise();
        this._blocking = true;
        this._stats.blocks += 1;
      } else if (bot._shieldUseActive === true && bot.usingHeldItem !== false) {
        stampLiveAdoption();
        this._blocking = true;
      }
    } catch {
      try {
        if (this._eatLockActive()) return;
        if (/pickaxe|_sword|water/.test(bot.heldItem?.name || held)) return;
        if (!this._preparedMutationValid()) return;
        const raised = activateShieldOnce(bot, false);
        if (raised) {
          stampRaise();
          this._blocking = true;
        } else if (bot._shieldUseActive === true && bot.usingHeldItem !== false) {
          stampLiveAdoption();
          this._blocking = true;
        }
      } catch {
        /* no shield */
      }
    }
    if (this._blocking && bot?._shieldUseActive === true && bot.usingHeldItem !== false) {
      const qbs = Number(bot?.quickBarSlot);
      if (Number.isFinite(qbs)) this._shieldQbs = qbs;
      this._shieldDropReason = "none";
    }
  }

  // --- trident-drowned ranged threat -------------------------------------
  // A drowned's equipment slot 0 is the trident it can throw. It also
  // qualifies after landing a hit from beyond trident melee reach, because a
  // server may not ship equipment for every tracked mob.
  _heldTrident(entity) {
    const held = entity?.heldItem?.name
      || (Array.isArray(entity?.equipment) ? entity.equipment[0]?.name : "")
      || "";
    return /(^|:)trident$/.test(String(held).toLowerCase());
  }

  _drownedInWater(entity) {
    try {
      const feet = this.bot?.blockAt?.(entity.position.floored());
      return /water|kelp|seagrass|bubble/.test(String(feet?.name || ""));
    } catch {
      return false;
    }
  }

  _rangedDrownedEntity(entity, now = Date.now()) {
    if (this._mobName(entity) !== "drowned") return false;
    if (this._heldTrident(entity)) return true;
    return Number(this._rangedDrowned.get(entity?.id) || 0) > now;
  }

  // A hit from a drowned outside melee reach proves the thrower: keep the
  // mark past the next throw (the trident cooldown is 1.5s) and mark every
  // drowned in range, because a pod fires together.
  _noteRangedDrownedHurt(now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = TRIDENT_REACT_RANGE;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "drowned") continue;
      let d = Infinity;
      try {
        d = e.position.distanceTo(me);
      } catch {
        continue;
      }
      if (!Number.isFinite(d) || d > TRIDENT_REACT_RANGE) continue;
      const horizontal = Math.hypot(e.position.x - me.x, e.position.z - me.z);
      if (!this._heldTrident(e) && horizontal <= 4.5) continue;
      try {
        this._rangedDrowned.set(e.id, now + TRIDENT_MARK_MS);
      } catch {}
      if (d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  _incomingTrident(maxDistance = TRIDENT_REACT_RANGE) {
    const me = this.bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "trident") continue;
      const dx = me.x - e.position.x;
      const dy = me.y + 1.0 - e.position.y;
      const dz = me.z - e.position.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (!Number.isFinite(d) || d > bestD) continue;
      const vx = Number(e.velocity?.x || 0);
      const vy = Number(e.velocity?.y || 0);
      const vz = Number(e.velocity?.z || 0);
      const speed2 = vx * vx + vy * vy + vz * vz;
      // A trident lying on the ground is loot, not a throw.
      if (speed2 <= 0.01) continue;
      const closing = dx * vx + dy * vy + dz * vz > 0;
      if (!closing) continue;
      best = e;
      bestD = d;
    }
    return best;
  }

  // Nearest trident-drowned (or flying trident) inside the reaction range.
  _rangedDrownedThreat(maxDistance = TRIDENT_REACT_RANGE, now = Date.now()) {
    const me = this.bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
      if (!this._rangedDrownedEntity(e, now)) continue;
      let d = Infinity;
      try {
        d = e.position.distanceTo(me);
      } catch {
        continue;
      }
      if (!Number.isFinite(d) || d > bestD) continue;
      best = { e, position: e.position, d, name: "drowned" };
      bestD = d;
    }
    if (best) return best;
    const trident = this._incomingTrident(maxDistance);
    return trident ? { e: trident, position: trident.position, d: trident.position.distanceTo(me), name: "trident" } : null;
  }

  // A trident-drowned holding position in water must not be chased: chasing
  // walks the bot into the lake it throws from. Standing dry behind the
  // shield is the correct move until it comes into melee reach.
  _holdAgainstWaterDrowned(target, name, dist) {
    if (name !== "drowned" || !this._rangedDrownedEntity(target)) return false;
    if (!this._drownedInWater(target)) return false;
    return dist > this.cfg.meleeDistance;
  }

  // Cancel the in-flight phase goto so scouting cannot turn the back on a
  // trident volley. The step promise still resolves on its own timeout, but
  // movement stops here immediately and this reflex owns the next ticks.
  _interruptPhaseForTrident(reason = "ranged-drowned") {
    const bot = this.bot;
    if (!bot) return false;
    const now = Date.now();
    bot._combatInterruptUntil = Math.max(Number(bot._combatInterruptUntil || 0), now + 2200);
    bot._combatInterruptTarget = "trident-drowned";
    if (!bot._phaseMove || bot._phaseMove === "obsidian") return false;
    if (now - Number(this._lastRangedAbortAt || 0) < 1500) return false;
    this._lastRangedAbortAt = now;
    try {
      bot._phaseMove = null;
    } catch {}
    try {
      cancelSteps(bot);
    } catch {}
    this.log(`[combat] abort phase move for ${reason}`);
    return true;
  }

  _incomingProjectile(maxDistance = 24) {
    const me = this.bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position || e === this.bot.entity || e.isValid === false) continue;
      const n = this._mobName(e);
      if (n !== "small_fireball" && n !== "fireball") continue;
      const dx = me.x - e.position.x;
      const dy = me.y + 1.1 - e.position.y;
      const dz = me.z - e.position.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (!Number.isFinite(d) || d > bestD) continue;
      const vx = Number(e.velocity?.x || 0);
      const vy = Number(e.velocity?.y || 0);
      const vz = Number(e.velocity?.z || 0);
      const speed2 = vx * vx + vy * vy + vz * vz;
      if (speed2 > 0.01) {
        const closing = dx * vx + dy * vy + dz * vz > 0;
        if (!closing && d > 10) continue;
      }
      best = e;
      bestD = d;
    }
    return best;
  }

  _blazeShieldThreat(target, dist) {
    if (!target?.position || this._mobName(target) !== "blaze" || !Number.isFinite(dist) || dist > 32) return false;
    if (this._incomingProjectile(24)) return true;
    if (!hasLosTo(this.bot, target.position)) return false;
    if (dist <= 16) return true;
    return Date.now() - (this._lastHurtAt || 0) <= 5000;
  }

  _shouldBlock(target, dist) {
    if (!this.cfg.shieldVsProjectile || !target) return false;
    const name = this._mobName(target);
    if (name === "blaze" && this._blazeShieldThreat(target, dist)) return true;
    if (RANGED.has(name) && name !== "blaze" && dist > 2.5 && dist < 16) return true;
    if (name === "drowned" && this._rangedDrownedEntity(target) && dist <= TRIDENT_HOLD_RANGE) return true;
    if (name === "piglin" && dist < 4.5) return true;
    // m3a-aggro: a diving phantom is a shield block, not a footrace (#18S).
    if (name === "phantom" && dist <= PHANTOM_DIVE_DIST && this._phantomDiveWindow(target)) return true;
    if (name === "enderman" && dist <= 6.0 && this._endermanAggro(target, dist)) return true;
    if (this._inNether() && NETHER_SHIELD_MELEE.has(name) && dist < (name === "magma_cube" ? 3.15 : 6)) return true;
    if (EXPLODER.has(name) && dist < 4) return true;
    if (this._incomingProjectile(24)) return true;
    if (this._incomingTrident(TRIDENT_REACT_RANGE)) return true;
    // incoming arrows near bot
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e?.position) continue;
      const n = this._mobName(e);
      if (n === "arrow" || n === "spectral_arrow") {
        if (e.position.distanceTo(this.bot.entity.position) < 8) return true;
      }
    }
    return false;
  }

  _kiteAway(fromEntity) {
    const bot = this.bot;
    // The obsidian pillar is one block wide. A kite walks it straight off.
    if (bot._phaseMove === "obsidian") return;
    try {
      if (!bot._phaseMove) bot.pathfinder?.setGoal(null);
      if (this._inNether()) {
        // Nether rims drop into the y~29 lava sea — never press a key
        // into an unscanned column. Step only toward a standable one;
        // ringed by drops/heat means hold ground behind sneak+wall.
        if (!this._netherRetreatAway(fromEntity)) void this._netherHoldGround(fromEntity?.position);
        this._stats.kites += 1;
        return;
      }
      const dx = bot.entity.position.x - fromEntity.position.x;
      const dz = bot.entity.position.z - fromEntity.position.z;
      const yaw = Math.atan2(-dx, -dz);
      bot.entity.yaw = yaw;
      // yaw already faces AWAY from the threat — press forward, not back:
      // facing away + back walked the bot into the creeper it was fleeing
      bot.setControlState("forward", true);
      bot.setControlState("sprint", true);
      bot.setControlState("jump", false);
      this._stats.kites += 1;
      setTimeout(() => {
        try {
          bot.setControlState("forward", false);
          bot.setControlState("sprint", false);
        } catch {
          /* ignore */
        }
      }, 1100);
    } catch {
      /* ignore */
    }
  }

  _inNether() {
    return /nether/i.test(String(this.bot?.game?.dimension || ""));
  }

  // Nether edge radar for direct-key walking: true when any cell within a
  // 2-block horizontal square has air over air ≥2 deep under it (y-1,y-2
  // both open — a rim drop) or burns (lava/fire/magma at feet or below).
  // Cached ~500ms — a 40ms reflex rescanning 25 columns a tick turns the
  // safety check into the lag it exists to prevent.
  _edgeNear() {
    const now = Date.now();
    if (now - this._edgeAt < 500) return this._edge;
    const bot = this.bot;
    let near = false;
    try {
      const p = bot.entity.position.floored();
      const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
      for (let dx = -2; dx <= 2 && !near; dx++) {
        for (let dz = -2; dz <= 2 && !near; dz++) {
          if (hotBlockName(at(p.x + dx, p.y, p.z + dz)?.name)) {
            near = true;
            break;
          }
          const s = columnScan(at, p.x + dx, p.y - 1, p.z + dz, 1);
          if (s === "void" || s === "hot") near = true;
        }
      }
    } catch {
      /* unread cells count as air — no conviction */
    }
    this._edgeAt = now;
    this._edge = near;
    return near;
  }

  // Nether sneak shield for direct setControlState walking (flee, retreat,
  // approach, strafe): sneak physically refuses a rim slide, but only
  // while held — apply it whenever an edge is near, release it when the
  // floor is trusted again. Returns true while sneak is held so callers
  // can drop the contradictory sprint flag.
  _sneakGuard() {
    if (!this._inNether()) return false;
    const edge = this._edgeNear();
    try {
      this.bot.setControlState("sneak", edge);
    } catch {
      /* ignore */
    }
    return edge;
  }

  // Lava veto every nether step pick shares (the -4,72,-8 death — a
  // "safe" retreat beside a seep is how the magma cube won): lava or
  // flowing_lava anywhere in the candidate's 3x3 neighborhood at
  // y-1..y+1, or in the own-column cells a landing could reach — a
  // flowing_lava floor reads "drop" to columnScan but still burns.
  _lavaNear(at, x, y, z) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          const n = at(x + dx, y + dy, z + dz)?.name;
          if (n === "lava" || n === "flowing_lava") return true;
        }
      }
    }
    for (let dy = 2; dy <= 3; dy++) {
      const n = at(x, y - dy, z)?.name;
      if (n === "lava" || n === "flowing_lava") return true;
    }
    return false;
  }

  // iter38: the knockback line probe — 1..3 blocks along (bot - mob) from
  // the bot. Hot at feet/floor level, or a void-over-lava column within 2
  // down with lava visible at 3-4 down, means the next melee trade can
  // throw the bot into the lake. Returns the hot/rim cell or null.
  _lavaBehindCell(mobPos) {
    const bot = this.bot;
    if (!bot?.entity || !mobPos) return null;
    const p = bot.entity.position;
    const kx = p.x - mobPos.x;
    const kz = p.z - mobPos.z;
    const L = Math.hypot(kx, kz) || 1;
    const ux = kx / L;
    const uz = kz / L;
    const fy = Math.floor(p.y);
    const at = (x, y, z) => bot.blockAt?.(new Vec3(x, y, z));
    const hotName = (n) => n === "lava" || n === "flowing_lava" || n === "fire" || n === "soul_fire";
    const solidish = (b) => !!(b && b.boundingBox === "block" && !hotName(b?.name || "") && b.name !== "magma_block");
    for (const d of [1, 2, 3]) {
      const cx = Math.floor(p.x + ux * d);
      const cz = Math.floor(p.z + uz * d);
      for (const dy of [0, -1]) {
        if (hotName(at(cx, fy + dy, cz)?.name)) return { x: cx, y: fy, z: cz };
      }
      if (!solidish(at(cx, fy - 1, cz)) && !solidish(at(cx, fy - 2, cz))) {
        for (const dy of [3, 4]) {
          if (hotName(at(cx, fy - dy, cz)?.name)) return { x: cx, y: fy, z: cz };
        }
      }
    }
    return null;
  }

  // iter38: one perpendicular step off the knockback line — the mob stays
  // in front, the lava stops being behind. Both perpendiculars are tried
  // through the shared lava/drop veto; all refused means hold in place.
  _sideStepOffRim(mobPos) {
    const bot = this.bot;
    if (!bot?.entity || !mobPos) return false;
    const p = bot.entity.position.floored();
    const kx = bot.entity.position.x - mobPos.x;
    const kz = bot.entity.position.z - mobPos.z;
    const L = Math.hypot(kx, kz) || 1;
    const ux = kx / L;
    const uz = kz / L;
    const at = (x, y, z) => bot.blockAt?.(new Vec3(x, y, z));
    const now = Date.now();
    if (now - (this._rimStepAt || 0) < 900) return false; // one step per beat
    for (const [sx, sz] of [
      [-uz, ux],
      [uz, -ux],
    ]) {
      const dx = Math.abs(sx) > 0.35 ? Math.sign(sx) : 0;
      const dz = Math.abs(sz) > 0.35 ? Math.sign(sz) : 0;
      if (!dx && !dz) continue;
      if (!this._retreatSafe(at, p.x + dx, p.y, p.z + dz)) continue;
      this._rimStepAt = now;
      try {
        bot.entity.yaw = Math.atan2(-dx, -dz);
        bot.setControlState("sneak", true);
        bot.setControlState("forward", true);
        setTimeout(() => {
          try {
            bot.setControlState("forward", false);
            bot.setControlState("sneak", false);
          } catch {}
        }, 300);
        return true;
      } catch {}
    }
    return false;
  }

  _pathTouchesFire(x, y, z) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return false;
    let clearOfFire = !isTouchingFire(bot, me);
    const tx = x + 0.5;
    const tz = z + 0.5;
    for (const t of [0.25, 0.5, 0.75, 1]) {
      const sx = me.x + (tx - me.x) * t;
      const sy = me.y + (y - me.y) * t;
      const sz = me.z + (tz - me.z) * t;
      const touching = isTouchingFire(bot, { x: sx, y: sy, z: sz });
      if (!touching) {
        clearOfFire = true;
        continue;
      }
      if (clearOfFire) return true;
    }
    return !clearOfFire;
  }

  _blazeSpawnerRef() {
    const bot = this.bot;
    const me = bot?.entity?.position;
    const box = bot?._blazeSpawnerTargetKeys;
    if (!me || !box || typeof box !== "object") return null;
    let best = null;
    for (const key of Object.keys(box)) {
      const [x, y, z] = key.split(",").map(Number);
      if (![x, y, z].every(Number.isFinite)) continue;
      const c = { x: x + 0.5, y: y + 0.5, z: z + 0.5 };
      const d = Math.hypot(c.x - me.x, c.y - me.y, c.z - me.z);
      if (d <= 12 && (!best || d < best.d)) best = { ...c, d };
    }
    return best;
  }

  _blazeRetreatGeometrySafe(x, y, z) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    const spawner = this._blazeSpawnerRef();
    if (!me || !spawner) return true;
    const target = { x: x + 0.5, y, z: z + 0.5 };
    const meD = Math.hypot(me.x - spawner.x, me.y - spawner.y, me.z - spawner.z);
    const targetD = Math.hypot(target.x - spawner.x, target.y - spawner.y, target.z - spawner.z);
    if (meD > 8 && targetD > 8) return true;
    const blazes = Object.values(bot.entities || {}).filter((e) => {
      if (!e?.position || e === bot.entity || e.isValid === false || this._mobName(e) !== "blaze") return false;
      const dS = Math.hypot(e.position.x - spawner.x, e.position.y - spawner.y, e.position.z - spawner.z);
      return dS <= 12 || e.position.distanceTo(me) <= 8;
    });
    if (blazes.length < 3) return true;
    const density = (p) => blazes.filter((e) => e.position.distanceTo(p) <= 5).length;
    const meDensity = density(me);
    if (targetD < meD - 0.05) return false;
    if (density(target) > meDensity) return false;
    let minD = meD;
    let maxDensity = meDensity;
    for (const t of [0.34, 0.67, 1]) {
      const q = {
        x: me.x + (target.x - me.x) * t,
        y: me.y + (target.y - me.y) * t,
        z: me.z + (target.z - me.z) * t,
        distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); },
      };
      minD = Math.min(minD, Math.hypot(q.x - spawner.x, q.y - spawner.y, q.z - spawner.z));
      maxDensity = Math.max(maxDensity, density(q));
    }
    if (meD > 3.5 && minD <= 3.5) return false;
    if (meD <= 3.5 && minD < meD - 0.12) return false;
    return maxDensity <= meDensity;
  }

  // A retreat/flee cell the nether allows: no lava in its 3x3, and a
  // standable column whose floor is no more than a 2-block drop (deeper
  // scans "void" — a rim). All-candidates-refused means hold position;
  // never flee into a seep or off the edge.
  _retreatSafe(at, x, y, z) {
    if (this._lavaNear(at, x, y, z)) return false;
    if (columnScan(at, x, y, z, 3) !== "drop") return false;
    if (isTouchingFire(this.bot, { x: x + 0.5, y, z: z + 0.5 })) return false;
    if (!this._blazeRetreatGeometrySafe(x, y, z)) return false;
    return !this._pathTouchesFire(x, y, z);
  }

  // The away/flank fan every nether retreat shares — straight back from
  // the threat, then the two perpendiculars, snapped to whole cells.
  _retreatDirs(fromPos) {
    const bot = this.bot;
    if (!fromPos || !bot?.entity) return [];
    const ax = bot.entity.position.x - fromPos.x;
    const az = bot.entity.position.z - fromPos.z;
    const L = Math.hypot(ax, az) || 1;
    const out = [];
    for (const [ux, uz] of [
      [ax / L, az / L],
      [-az / L, ax / L],
      [az / L, -ax / L],
    ]) {
      const dx = Math.abs(ux) > 0.35 ? Math.sign(ux) : 0;
      const dz = Math.abs(uz) > 0.35 ? Math.sign(uz) : 0;
      if (dx || dz) out.push([dx, dz]);
    }
    return out;
  }

  _closestBlaze(maxDistance = 4.5) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDistance;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "blaze") continue;
      if (Math.abs(e.position.y - me.y) > 4) continue;
      const d = e.position.distanceTo(me);
      if (Number.isFinite(d) && d <= bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  _closeVisibleBlaze(maxDistance = 3.4) {
    const blaze = this._closestBlaze(maxDistance);
    if (!blaze?.position) return null;
    try {
      return hasLosTo(this.bot, blaze.position) ? blaze : null;
    } catch {
      return null;
    }
  }

  _criticalBlazeEatWindow(hp, now = Date.now()) {
    const bot = this.bot;
    if (!this._inNether() || hp > 14 || Number(bot.food ?? 20) >= 20 || !pickBestFood(bot)) return false;
    if (this._closeMeleeThreats(8).length) return false;
    if (this._incomingProjectile(12)) return false;
    const hurtAt = Math.max(Number(this._lastHurtAt || 0), Number(bot?._lastHurtAt || 0));
    const quiet = !hurtAt || now - hurtAt >= 1200;
    if (this._blazeLosPressure(16) && !quiet) return false;
    return true;
  }

  _closeMeleeThreats(maxDistance = 8) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return [];
    const out = [];
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      if (!NETHER_MELEE_THREATS.has(name)) continue;
      // magma_cube stays in NETHER_MELEE_THREATS for frontal retreat/shield
      // decisions, but its hop timing and wall/cover tactics are specialized
      // below; treating it as generic melee here suppresses that cover-eat.
      if (name === "magma_cube") continue;
      if (name === "piglin" && !this._isHostile(e)) continue;
      const d = e.position.distanceTo(me);
      if (!Number.isFinite(d) || d > maxDistance || Math.abs(e.position.y - me.y) > 4) continue;
      if (this._attackBanNonContact(e, d, Date.now())) continue;
      if (d > 2.2) {
        let los = true;
        try {
          los = hasLosTo(bot, e.position);
        } catch {}
        if (!los) continue;
      }
      out.push({ e, d, name });
    }
    out.sort((a, b) => a.d - b.d);
    return out;
  }

  _surfacePackInfo(radius = 7) {
    const bot = this.bot, me = bot?.entity?.position, out = { threats: [], packed: false, nearest: null, centroid: null };
    if (!me) return out;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false || e.dead === true) continue;
      const ehp = Number(e.health ?? e.hp), name = this._mobName(e);
      if ((Number.isFinite(ehp) && ehp <= 0) || PACK_MELEE_SKIP.has(name) || NEVER_ATTACK.has(name) || isBossMobName(name)) continue;
      if ((name === "piglin" && !this._isHostile(e)) || !(this._isHostile(e) || e.kind === "Hostile mobs" || isHostileMobName(name) || NETHER_MELEE_THREATS.has(name))) continue;
      const d = e.position.distanceTo(me), dy = Math.abs(Number(e.position.y) - Number(me.y));
      if (!Number.isFinite(d) || d > radius || dy > 3.5) continue;
      if (d > 2.2) { let los = true; try { los = hasLosTo(bot, e.position); } catch {} if (!los) continue; }
      out.threats.push({ e, d, name, ang: Math.atan2(Number(e.position.z) - Number(me.z), Number(e.position.x) - Number(me.x)) });
    }
    out.threats.sort((a, b) => a.d - b.d);
    let spread = 0;
    for (const [i, a] of out.threats.entries()) for (const b of out.threats.slice(i + 1)) { const dd = Math.abs(a.ang - b.ang) % (Math.PI * 2); spread = Math.max(spread, dd > Math.PI ? Math.PI * 2 - dd : dd); }
    out.packed = out.threats.length >= 3 || (out.threats.length >= 2 && spread >= Math.PI / 2);
    out.nearest = out.threats[0] || null; if (out.threats.length) out.centroid = { x: out.threats.reduce((s, t) => s + Number(t.e.position.x), 0) / out.threats.length, z: out.threats.reduce((s, t) => s + Number(t.e.position.z), 0) / out.threats.length };
    return out;
  }
  _surfacePacked(radius = 7) { return this._surfacePackInfo(radius).packed; }
  async _surfacePackEscape(info, now = Date.now()) {
    const bot = this.bot, me = bot?.entity?.position, c = info?.centroid, n = info?.nearest?.e?.position;
    if (!me || !c) return false;
    let away = Math.atan2(Number(me.z) - c.z, Number(me.x) - c.x);
    if (!Number.isFinite(away) || Math.hypot(Number(me.x) - c.x, Number(me.z) - c.z) < 0.05) away = n ? Math.atan2(Number(me.z) - Number(n.z), Number(me.x) - Number(n.x)) : 0;
    const y0 = Math.floor(Number(me.y) + 0.05); let dir = null;
    for (const off of [0, 35, -35, 70, -70, 105, -105]) {
      const a = away + (off * Math.PI) / 180, ux = Math.cos(a), uz = Math.sin(a);
      const p1 = { x: Math.floor(Number(me.x) + ux), y: y0, z: Math.floor(Number(me.z) + uz) }, p2 = { x: Math.floor(Number(me.x) + ux * 2), y: y0, z: Math.floor(Number(me.z) + uz * 2) };
      if (this._geoStepSafeToward({ position: { x: p2.x + 0.5, y: me.y, z: p2.z + 0.5 } }) && !this._hotOrWetCell(p1) && !this._hotOrWetCell(p2)) { dir = { ux, uz }; break; }
    }
    if (!dir) return false;
    try {
      bot.pathfinder?.setGoal?.(null); if (bot._phaseMove) bot._phaseMove = null;
      bot.entity.yaw = Math.atan2(-dir.ux, -dir.uz);
      for (const k of ["back", "left", "right"]) bot.setControlState(k, false);
      bot.setControlState("forward", true); bot.setControlState("sprint", true);
    } catch { /* ignore */ }
    this._engagedUntil = Math.max(this._engagedUntil || 0, now + 1200); this._stats.kites += 1;
    await this._startBlock();
    if (this._packEscapeTimer) { clearTimeout(this._packEscapeTimer); this._packEscapeTimer = null; }
    this._packEscapeTimer = setTimeout(() => { this._packEscapeTimer = null; try { bot.setControlState("forward", false); bot.setControlState("sprint", false); } catch { /* ignore */ } }, 1100);
    return true;
  }

  _faceThreat(pos, owner = null) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me || !pos) return 0;
    const yaw = Math.atan2(-(pos.x - me.x), -(pos.z - me.z));
    const prevYaw = Number(bot?.entity?.yaw);
    try {
      bot.entity.yaw = yaw;
    } catch {}
    try {
      const delta = Math.atan2(Math.sin(yaw - prevYaw), Math.cos(yaw - prevYaw)) * 180 / Math.PI;
      this._lastYawDeltaDeg = Number.isFinite(delta) ? Number(delta.toFixed(1)) : 0;
      let ownerName = owner;
      if (!ownerName) {
        let bestOwnerD = 0.9;
        for (const e of Object.values(bot?.entities || {})) {
          if (!e?.position || e === bot.entity || e.isValid === false) continue;
          const ed = Math.hypot(Number(e.position.x) - Number(pos.x), Number(e.position.y) - Number(pos.y), Number(e.position.z) - Number(pos.z));
          if (Number.isFinite(ed) && ed <= bestOwnerD) {
            bestOwnerD = ed;
            ownerName = this._mobName(e);
          }
        }
      }
      this._lastYawOwner = ownerName || "pos";
    } catch {}
    try {
      const pitch = Math.atan2((Number(pos.y) || 0) - (Number(me.y) + 1.62), Math.hypot(Number(pos.x) - Number(me.x), Number(pos.z) - Number(me.z)) || 1);
      const looked = bot.look?.(yaw, Number.isFinite(pitch) ? pitch : 0, true);
      if (looked?.catch) looked.catch(() => {});
    } catch {}
    return yaw;
  }

  _netherFrontStepAway(fromPos) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!fromPos || !me) return false;
    const p = me.floored();
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const tx = fromPos.x - me.x;
    const tz = fromPos.z - me.z;
    const tl = Math.hypot(tx, tz) || 1;
    const fx = tx / tl;
    const fz = tz / tl;
    const rx = -fz;
    const rz = fx;
    for (const [dx, dz] of this._retreatDirs(fromPos)) {
      if (!this._retreatSafe(at, p.x + dx, p.y, p.z + dz)) continue;
      const toward = dx * fx + dz * fz;
      const sideways = dx * rx + dz * rz;
      const back = toward < -0.25;
      const right = sideways > 0.35;
      const left = sideways < -0.35;
      if (!back && !right && !left) continue;
      try {
        this._sneakGuard();
        this._faceThreat(fromPos);
        bot.setControlState("forward", false);
        bot.setControlState("back", back);
        bot.setControlState("left", left);
        bot.setControlState("right", right);
        bot.setControlState("sprint", false);
        bot.setControlState("jump", false);
        this._frontStepUntil = Date.now() + 360;
        setTimeout(() => {
          try {
            bot.setControlState("back", false);
            bot.setControlState("left", false);
            bot.setControlState("right", false);
            bot.setControlState("sneak", false);
          } catch {}
        }, 350);
        void this._startBlock();
        return true;
      } catch {}
    }
    return false;
  }

  _netherRetreatAway(threat) {
    const pos = threat?.position || threat || null;
    if (!pos) return false;
    const me = this.bot?.entity?.position;
    const name = threat?.position ? this._mobName(threat) : "";
    const d = me ? pos.distanceTo(me) : Infinity;
    if ((NETHER_MELEE_THREATS.has(name) || name === "blaze") && d <= 8) return this._netherFrontStepAway(pos);
    return this._netherStepAway(pos);
  }

  async _lowHpCover(threat, now) {
    const bot = this.bot;
    const pos = threat?.position || threat || null;
    if (!pos) return "covered";
    if (now < (this._coverMoveUntil || 0)) {
      void this._startBlock();
      return "moving";
    }
    if (!this._eatLockActive() && (this._coverSteps || 0) < 2) {
      let moved = false;
      if (!bot._phaseMove) moved = this._netherRetreatAway(threat);
      if (moved) {
        this._coverSteps = (this._coverSteps || 0) + 1;
        this._coverMoveUntil = now + 460;
        void this._startBlock();
        return "moving";
      }
    }
    if (!this._eatLockActive()) await this._netherHoldGround(pos);
    return "covered";
  }

  // True when any fan direction is a safe retreat — the pinned-rim hold
  // only exists because every candidate failed the lava/drop veto.
  _anyRetreat(fromPos) {
    const bot = this.bot;
    if (!bot?.entity) return false;
    const p = bot.entity.position.floored();
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    for (const [dx, dz] of this._retreatDirs(fromPos)) {
      if (this._retreatSafe(at, p.x + dx, p.y, p.z + dz)) return true;
    }
    return false;
  }

  // Nether kite/flee step — same candidate fan as _burnTick (straight
  // back, then the flanks). A step is pressed only when the cell passes
  // the lava-safe veto: standable inside a <=2 floor drop, nothing hot
  // in its 3x3. Every candidate refused means a rim — refuse the move.
  _netherStepAway(fromPos) {
    const bot = this.bot;
    if (!fromPos || !bot?.entity) return false;
    const p = bot.entity.position.floored();
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    for (const [dx, dz] of this._retreatDirs(fromPos)) {
      if (!this._retreatSafe(at, p.x + dx, p.y, p.z + dz)) continue;
      try {
        const edge = this._sneakGuard();
        bot.entity.yaw = Math.atan2(-dx, -dz);
        bot.setControlState("forward", true);
        bot.setControlState("sprint", !edge);
        bot.setControlState("jump", false);
        setTimeout(() => {
          try {
            bot.setControlState("forward", false);
            bot.setControlState("sprint", false);
            bot.setControlState("sneak", false);
          } catch {
            /* ignore */
          }
        }, 350);
        return true;
      } catch {
        /* ignore */
      }
    }
    return false;
  }

  // Nether boxed-in fallback: never step into an unscanned column — freeze
  // on sneak (edge-slide protection), raise a shield if one is already in
  // a hand, and wall the line to the threat with up to two
  // cobbled_deepslate. Sneak releases one tick later; the wall attempt is
  // throttled so a long pin can't drain the stack.
  async _netherHoldGround(threatPos) {
    const bot = this.bot;
    try {
      if (!this._defenseMoveActive()) bot.clearControlStates();
      bot.setControlState("sneak", true);
    } catch {
      /* ignore */
    }
    await this._startBlock();
    try {
      const items = bot.inventory?.items?.() || [];
      const blockItem = NETHER_WALL_ORDER.map((name) => items.find((i) => i.name === name)).find(Boolean);
      const now = Date.now();
      if (blockItem && threatPos && bot.entity && now - (this._wallAt || 0) >= 1500) {
        this._wallAt = now;
        await this._threatWall(threatPos, blockItem);
        this._faceThreat(threatPos);
        await this._startBlock();
      }
    } catch {
      /* wall is best-effort */
    }
    setTimeout(() => {
      try {
        bot.setControlState("sneak", false);
      } catch {
        /* ignore */
      }
    }, 120);
  }

  // 1x2 wall on the threat line — feet cell then head cell one step
  // toward the mob, each hung off the first solid face found. The item
  // is the caller's pick: cobbled_deepslate for the ledge hold, the
  // MAGMA_WALL order for the corridor plug.
  async _threatWall(threatPos, blockItem) {
    const bot = this.bot;
    if (!blockItem || !threatPos || !bot.entity) return 0;
    const p = bot.entity.position.floored();
    const tx = threatPos.x - bot.entity.position.x;
    const tz = threatPos.z - bot.entity.position.z;
    const L = Math.hypot(tx, tz) || 1;
    const dx = Math.abs(tx / L) > 0.35 ? Math.sign(tx / L) : 0;
    const dz = Math.abs(tz / L) > 0.35 ? Math.sign(tz / L) : 0;
    if (!dx && !dz) return 0;
    if (this._netherMeleeWallGuardAt(threatPos)) return 0;
    await bot.equip(blockItem, "hand");
    let placed = 0;
    for (const dy of [0, 1]) {
      if (placed >= 2) break;
      const cell = new Vec3(p.x + dx, p.y + dy, p.z + dz);
      const cellBlock = bot.blockAt(cell);
      if (cellBlock && cellBlock.boundingBox === "block") continue;
      for (const [fx, fy, fz] of [
        [0, -1, 0],
        [1, 0, 0],
        [-1, 0, 0],
        [0, 0, 1],
        [0, 0, -1],
        [0, 1, 0],
      ]) {
        const ref = bot.blockAt(cell.offset(fx, fy, fz));
        if (!ref || ref.boundingBox !== "block") continue;
        try {
          await bot.placeBlock(ref, new Vec3(-fx, -fy, -fz));
          placed += 1;
        } catch {
          /* face refused */
        }
        break;
      }
    }
    return placed;
  }

  // 1x2 corridor cover within 2m for the magma-cube fight: an open cell
  // over rock enclosed on >=2 sides (the basalt-column doorway), or the
  // same pocket one diggable face deep — a pick opens netherrack/basalt
  // faster than the cube hops, but only while it's still ~4m out. Cells
  // beside lava or toward the cube are skipped.
  _corridorCell(threatPos) {
    const bot = this.bot;
    const p = bot.entity.position.floored();
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const hot = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(b?.name || "");
    const rock = (b) => !!b && b.boundingBox === "block" && !hot(b);
    const diggable = (b) => rock(b) && !/bedrock|barrier|obsidian|reinforced_deepslate|spawner/.test(b.name || "");
    const hasPick = (bot.inventory?.items?.() || []).some((i) => /_pickaxe$/.test(i.name));
    const tDist = threatPos ? Math.hypot(threatPos.x - bot.entity.position.x, threatPos.z - bot.entity.position.z) : Infinity;
    let best = null;
    let bestD = Infinity;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (!dx && !dz) continue;
        const d = Math.hypot(dx, dz);
        if (d > 2 || d >= bestD) continue;
        const x = p.x + dx;
        const z = p.z + dz;
        if (threatPos && Math.hypot(x + 0.5 - threatPos.x, z + 0.5 - threatPos.z) < tDist - 0.5) continue;
        if (!rock(at(x, p.y - 1, z))) continue; // needs a floor to stand on
        if (this._lavaNear(at, x, p.y, z)) continue;
        let walls = 0;
        for (const [wx, wz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          if (rock(at(x + wx, p.y, z + wz))) walls += 1;
        }
        if (walls < 2) continue; // open ground isn't cover
        const feet = at(x, p.y, z);
        const head = at(x, p.y + 1, z);
        if (feet && feet.boundingBox !== "block" && !hot(feet) && head && head.boundingBox !== "block" && !hot(head)) {
          best = { x, y: p.y, z, dig: false };
          bestD = d;
        } else if (hasPick && tDist > 4 && diggable(feet) && diggable(head)) {
          best = { x, y: p.y, z, dig: true };
          bestD = d;
        }
      }
    }
    return best;
  }

  // Duck into the corridor cell and plug its mouth toward the cube with
  // a 2-block MAGMA_WALL wall — then the tick hands back to normal
  // pathing behind the plug (_cubeCoverUntil keeps the tactic from
  // re-stepping every 40ms while it wears).
  _mostWornStonePick() {
    let best = null, bestLeft = Infinity;
    const leftOf = (i) => i?.name === "stone_pickaxe" ? (Number(i.maxDurability || 0) || 131) - Number(i.durabilityUsed ?? i.used ?? i?.nbt?.value?.Damage?.value ?? 0) : 0;
    for (const i of this.bot?.inventory?.items?.() || []) { const left = leftOf(i); if (left > 0 && left < bestLeft) { best = i; bestLeft = left; } }
    return best;
  }

  async _takeCorridor(cell, threatPos) {
    const bot = this.bot;
    this._chaseGoal(null);
    try {
      if (cell.dig) {
        const pick = this._mostWornStonePick();
        if (!pick) return;
        const leftOf = (i) => (Number(i?.maxDurability || 0) || 131) - Number(i?.durabilityUsed ?? i?.used ?? i?.nbt?.value?.Damage?.value ?? 0);
        const prevLock = !!bot._toolLock;
        bot._toolLock = true;
        try {
          for (const dy of [0, 1]) {
            const b = bot.blockAt(new Vec3(cell.x, cell.y + dy, cell.z));
            if (!b || b.boundingBox !== "block") continue;
            try { await bot.equip?.(pick, "hand"); } catch { /* equip refused */ }
            const held = bot.heldItem;
            if (!held || held.name !== "stone_pickaxe" || leftOf(held) <= 0 || held.slot !== pick.slot || leftOf(held) !== leftOf(pick)) return;
            let timer;
            try {
              await Promise.race([
                Promise.resolve().then(() => bot.dig(b)).catch(() => {}),
                new Promise((r) => { timer = setTimeout(r, 2600); }),
              ]);
            } finally { clearTimeout(timer); }
            try { bot.stopDigging?.(); } catch { /* not mid-swing */ }
          }
          const feet = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
          if (feet && feet.boundingBox === "block") return; // face never opened
        } finally {
          bot._toolLock = prevLock;
        }
      }
      this._sneakGuard();
      bot.entity.yaw = Math.atan2(-(cell.x + 0.5 - bot.entity.position.x), -(cell.z + 0.5 - bot.entity.position.z));
      bot.setControlState("forward", true);
      bot.setControlState("sprint", false);
      setTimeout(() => {
        try {
          bot.setControlState("forward", false);
          bot.setControlState("sneak", false);
        } catch {
          /* ignore */
        }
      }, 460);
      await new Promise((r) => setTimeout(r, 460));
      let plugItem = null;
      for (const n of MAGMA_WALL) {
        const it = (bot.inventory?.items?.() || []).find((i) => i.name === n && (i.count || 0) > 0);
        if (it) {
          plugItem = it;
          break;
        }
      }
      const placed = plugItem ? await this._threatWall(threatPos, plugItem).catch(() => 0) : 0;
      this._cubeCoverUntil = Date.now() + (placed > 0 ? 6000 : 3000);
    } catch {
      /* cover is best-effort */
    }
  }

  // The swing window is the landing pause — a cube only hurts on contact
  // and the hop is when it can't turn. Rising/falling or air under its
  // feet means mid-hop: hold the swing (a hit then is knockback risk for
  // a trade that can't combo). Unread physics defaults to the swing.
  _cubeHopGap(target) {
    try {
      if (target.onGround === true) return true;
      const vy = target.velocity?.y ?? 0;
      if (Math.abs(vy) > 0.08) return false;
      const under = this.bot.blockAt(target.position.offset(0, -0.45, 0).floored());
      return !!under && under.boundingBox === "block";
    } catch {
      return true;
    }
  }

  _witherEffectActive() {
    const bot = this.bot;
    const regId = bot?.registry?.effectsByName?.Wither?.id ?? bot?.registry?.effectsByName?.wither?.id;
    const boxes = [bot?.effects, bot?.entity?.effects];
    for (const box of boxes) {
      if (!box || typeof box !== "object") continue;
      for (const [key, eff] of Object.entries(box)) {
        const name = String(eff?.name || eff?.type || key || "").toLowerCase();
        if (name.includes("wither")) return true;
        if (regId != null && (eff?.id === regId || Number(key) === Number(regId))) return true;
      }
    }
    return false;
  }

  // True when the direct corridor line is already reduced to a 2-high
  // passage (a y+2 lintel) or sealed feet+head — both stop a 2.4-block
  // wither_skeleton while still letting the bot recover behind cover.
  _meleeScreened(threatPos) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me || !threatPos) return false;
    const p = me.floored();
    const tx = threatPos.x - me.x;
    const tz = threatPos.z - me.z;
    const L = Math.hypot(tx, tz) || 1;
    const dx = Math.abs(tx / L) > 0.35 ? Math.sign(tx / L) : 0;
    const dz = Math.abs(tz / L) > 0.35 ? Math.sign(tz / L) : 0;
    if (!dx && !dz) return false;
    const solid = (b) => !!(b && b.boundingBox === "block");
    for (const step of [1, 2]) {
      const x = p.x + dx * step;
      const z = p.z + dz * step;
      if (solid(bot.blockAt(new Vec3(x, p.y + 2, z)))) return true;
      if (solid(bot.blockAt(new Vec3(x, p.y, z))) && solid(bot.blockAt(new Vec3(x, p.y + 1, z)))) return true;
    }
    return false;
  }

  // Hardcore wither-skeleton cycle: face it, keep the shield up, retreat
  // shield-first instead of strafing, and spend at most one charged swing
  // from an already-raised shield. At hp<=12 or under Wither there is no
  // trade at all — cover/screen first, recovery food only behind it.
  async _witherSkeletonTactic(target, dist, hp, now) {
    if (!this._inNether() || !target?.position || this._mobName(target) !== "wither_skeleton" || dist > 8) return false;
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return false;
    const dy = Math.abs(Number(target.position.y) - Number(me.y));
    if (this._attackBanNonContact(target, dist, now)) {
      if (this._lockedId === target.id) this._lockedId = null;
      if (bot?._combatInterruptTarget === "wither_skeleton") bot._combatInterruptUntil = 0;
      return false;
    }
    const freshHurt = this._witherFreshHurt(target, now);
    if (!this._witherInContact(target, dist) && !freshHurt) {
      this._releaseWitherNonContact(target, dist, hp, now);
      if (this._lockedId === target.id) this._lockedId = null;
      if (bot?._combatInterruptTarget === "wither_skeleton") bot._combatInterruptUntil = 0;
      return false;
    }
    this._witherNoProgress = null;
    this._lockedId = target.id;
    this._engagedUntil = Math.max(this._engagedUntil, now + 1600);
    this._stats.lastTarget = "wither_skeleton";
    bot._combatInterruptUntil = now + 1600;
    bot._combatInterruptTarget = "wither_skeleton";
    this._chaseGoal(null);
    this._faceThreat(target.position);
    if (this._eatLockActive() && dist <= 4.5 && !this._meleeScreened(target.position)) this._clearEatLock();
    await this._startBlock();
    const critical = hp <= 13 || this._witherEffectActive();
    const items = bot.inventory?.items?.() || [];
    const shielded = bot.inventory?.slots?.[45]?.name === "shield" || items.some((i) => i?.name === "shield");
    const barrierItem = NETHER_WALL_ORDER.map((name) => items.find((i) => i?.name === name)).find(Boolean) || null;
    const lowHpShieldGuard = this._lowHpWitherShieldGuard(target, hp, dist);
    const finishConfirmed = this._witherFinishConfirmed(target);
    const legacyPinnedWall = lowHpShieldGuard && this._witherLegacyPinnedWallException(target, hp);
    const legacyPinnedSwing = lowHpShieldGuard && this._witherLegacyPinnedSwingException(target, hp);
    const shieldHoldGuard = lowHpShieldGuard && !finishConfirmed && !legacyPinnedWall;
    // A shieldless or critical contact must manufacture the 2-high choke
    // while it backs off — standing in the open is the run-155 death loop.
    // An unarmoured hp<=13 shielded contact with a real retreat must not spend
    // the raised shield on that placement; the pinned last-resort below stays legacy.
    if ((critical || !shielded) && !shieldHoldGuard && !this._meleeScreened(target.position) && barrierItem && now - (this._wallAt || 0) >= 1500) {
      this._wallAt = now;
      await this._threatWall(target.position, barrierItem).catch(() => 0);
      this._faceThreat(target.position);
      await this._startBlock();
    }
    if (!shielded) {
      if (!bot._phaseMove && !this._defenseMoveActive(now)) {
        const moved = this._netherFrontStepAway(target.position);
        if (!moved && dist <= 4.8) await this._netherHoldGround(target.position);
      }
      return true;
    }
    if (critical) {
      let pinned = false;
      if (!bot._phaseMove && !this._defenseMoveActive(now)) {
        const moved = this._netherFrontStepAway(target.position);
        pinned = !moved;
        if (!moved && dist <= 4.8) {
          if (shieldHoldGuard) {
            this._faceThreat(target.position);
            await this._startBlock();
          } else await this._netherHoldGround(target.position);
        }
      }
      const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
      if (pinned && dist <= this.cfg.meleeDistance && this._isArmed() && now - this._lastHitAt >= chargeMs && (!lowHpShieldGuard || finishConfirmed || legacyPinnedSwing)) {
        await this._meleeHit(target, { plain: true, reblock: true });
        this._faceThreat(target.position);
        await this._startBlock();
      }
      const screened = this._meleeScreened(target.position);
      if (screened && hp <= 14 && !this._eatLockActive()) {
        const pork = (bot.inventory?.items?.() || []).find((i) => i.name === "cooked_porkchop") || null;
        await this._tryEat(true, pork, { covered: true });
        this._faceThreat(target.position);
        await this._startBlock();
      }
      return true;
    }
    if (dist > this.cfg.meleeDistance) {
      if (dist <= 4.2 && !this._defenseMoveActive(now)) {
        const moved = this._netherFrontStepAway(target.position);
        if (!moved) await this._netherHoldGround(target.position);
      }
      this._faceThreat(target.position);
      await this._startBlock();
      return true;
    }
    const shieldReady = this._shieldReady(now);
    const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
    if (shieldReady && this._isArmed() && now - this._lastHitAt >= chargeMs) {
      await this._meleeHit(target, { plain: true, reblock: true });
    }
    this._faceThreat(target.position);
    await this._startBlock();
    return true;
  }

  // Pinned-rim trade: sneak refuses the slide, the off-hand shield eats
  // the landing body-check, iron_sword swings only in the gap after the
  // hop lands, cooked_porkchop at <=15hp. No retreat exists here — the
  // lava/drop veto already proved it — so holding IS the escape.
  async _magmaEdgeHold(target, dist, hp, now) {
    const bot = this.bot;
    this._chaseGoal(null);
    try {
      bot.clearControlStates();
      bot.setControlState("sneak", true);
      clearTimeout(this._magmaSneakOff);
      this._magmaSneakOff = setTimeout(() => {
        try {
          bot.setControlState("sneak", false);
        } catch {
          /* ignore */
        }
      }, 900);
    } catch {
      /* ignore */
    }
    try {
      await bot.lookAt(target.position.offset(0, Math.max(0.3, (target.height || 0.5) * 0.5), 0), true);
    } catch {
      /* facing is best-effort */
    }
    if (hp <= 15) {
      const pork = (bot.inventory?.items?.() || []).find((i) => i.name === "cooked_porkchop") || null;
      void this._tryEat(true, pork);
    }
    void this._startBlock(); // raises the off-hand shield (activateItem(true))
    if (dist > this.cfg.meleeDistance + 0.4 || now - this._lastHitAt < this.cfg.cooldownMs || !this._shieldReady()) return;
    if (this._eatLockActive() || !this._cubeHopGap(target)) return; // a swing mid-bite cancels the eat
    const hpNow = Number(bot?.health ?? hp ?? 20);
    const name = this._mobName(target);
    const finishConfirmed = this._witherFinishConfirmed(target);
    const lowHpNetherGuard =
      this._lowHpNetherMeleeShieldGuard(target, hpNow, dist) &&
      !finishConfirmed &&
      !(name === "wither_skeleton" && this._witherLegacyPinnedSwingException(target, hpNow));
    const dropEdgeGuard = this._dropEdgeKnockbackGuard(target, hpNow, dist) && !finishConfirmed;
    if (lowHpNetherGuard || dropEdgeGuard) {
      await this._startBlock();
      return;
    }
    try {
      if (this._blazeSwarmPinActive() && await this._swarmPinPostAwaitVeto()) return;
      const sword = (bot.inventory?.items?.() || []).find((i) => i.name === "iron_sword");
      if (sword && bot.heldItem?.name !== "iron_sword" && !this._eatLockActive() && !this._blazeSwarmPinActive()) {
        await Promise.resolve(bot.equip(sword, "hand")).catch(() => {});
      }
      if (this._blazeSwarmPinActive() && await this._swarmPinPostAwaitVeto()) return;
      if (this._blocking) {
        if (!this._eatLockActive()) try { bot.deactivateItem(); } catch { /* ignore */ }
        this._blocking = false;
      }
      if (this._blazeSwarmPinActive() && await this._swarmPinPostAwaitVeto()) return;
      await Promise.resolve(bot.attack(target));
      this._lastHitAt = now;
      this._stats.hits += 1;
      void this._startBlock(); // shield right back up for the next hop
    } catch {
      /* swing failed */
    }
  }

  // Low-hp cover still owns the retreat/wall decision (iter203), but a cube
  // already inside contact reach cannot be answered with hits=0 forever. Spend
  // one plain hop-gap swing and put the shield back immediately; no chase, no
  // jump-crit, and never mid-bite.
  async _magmaCloseCounter(target, dist, now) {
    const bot = this.bot;
    if (!target?.position || this._mobName(target) !== "magma_cube" || !this._inNether()) return false;
    if (!Number.isFinite(dist) || dist > 3.8 || !this._isArmed()) return false;
    this._faceThreat(target.position);
    await this._startBlock();
    if (this._eatLockActive(now) || dist > this.cfg.meleeDistance + 0.35 || !this._cubeHopGap(target) || !this._shieldReady()) return false;
    const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
    if (now - this._lastHitAt < chargeMs) return false;
    const hitsBefore = this._stats.hits;
    await this._meleeHit(target, { plain: true, reblock: true });
    this._faceThreat(target.position);
    await this._startBlock();
    return this._stats.hits > hitsBefore;
  }

  _nearbyMagmaCount() {
    const me = this.bot?.entity?.position; if (!me) return 0;
    let n = 0; for (const e of Object.values(this.bot?.entities || {})) if (e?.position && e !== this.bot.entity && e.isValid !== false && e.dead !== true && this._mobName(e) === "magma_cube" && e.position.distanceTo(me) <= 8) n += 1;
    return n;
  }

  _magmaBackoffCell(target, minDistance = 5.5) {
    const bot = this.bot, me = bot?.entity?.position, tp = target?.position; if (!me || !tp || typeof bot?.blockAt !== "function") return null;
    const p = me.floored(), at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const bad = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal)$/.test(String(b?.name || "")), solid = (b) => !!b && b.boundingBox === "block";
    let best = null, bestD = Infinity;
    for (const [dx, dz] of this._retreatDirs(tp)) for (let step = 2; step <= 6; step++) {
      const x = p.x + dx * step, z = p.z + dz * step, cd = Math.hypot(x + 0.5 - tp.x, z + 0.5 - tp.z), floor = at(x, p.y - 1, z), feet = at(x, p.y, z), head = at(x, p.y + 1, z);
      if (cd < minDistance || cd >= bestD || !solid(floor) || bad(floor) || bad(feet) || bad(head) || bad(at(x, p.y - 2, z))) continue;
      if ((feet && solid(feet)) || (head && solid(head))) continue;
      let hazard = false; for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const ay of [0, 1]) if (bad(at(x + ax, p.y + ay, z + az))) hazard = true;
      if (!hazard) { best = { x, y: p.y, z }; bestD = cd; break; }
    }
    return best;
  }

  _magmaCubeBackOff(target) {
    const bot = this.bot, cell = this._magmaBackoffCell(target); if (!cell || bot._phaseMove) return false;
    this._faceThreat(target.position, "magma_cube"); this._chaseGoal(new goals.GoalNear(cell.x, cell.y, cell.z, 1));
    this._engagedUntil = Math.max(this._engagedUntil, Date.now() + 1200); void this._startBlock(); return true;
  }

  // Magma-cube tactic picker at nether y>=MAGMA_TACTIC_Y: corridor cover
  // first, then the pinned-rim hold. Anything else returns false so the
  // normal ledge/melee rules take the tick.
  async _magmaCubeTactic(target, dist, hp, now) {
    const bot = this.bot;
    if (!bot?.entity || bot._phaseMove) return false;
    if (this._cubeBusy) return true; // a corridor move is in flight — ticks overlap (void'd _tick)
    if (now < (this._cubeCoverUntil || 0)) return false; // plug bought cover — normal pathing owns it
    const cell = this._corridorCell(target.position);
    if (cell) {
      this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
      this._cubeBusy = true;
      try {
        await this._takeCorridor(cell, target.position);
      } finally {
        this._cubeBusy = false;
      }
      return true;
    }
    if (!this._edgeNear() || this._anyRetreat(target.position)) return false;
    this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
    await this._magmaEdgeHold(target, dist, hp, now);
    return true;
  }

  // Shared entity-flags bit 0 = on fire. metadata[0] can lag a tick behind
  // the actual ignite — standing inside fire/lava is the fallback read.
  _burning() {
    const bot = this.bot;
    if (!bot?.entity) return false;
    return isEntityOnFire(bot) || isTouchingHot(bot);
  }

  _blazeLosPressure(maxDistance = 16) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return false;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "blaze") continue;
      if (e.position.distanceTo(me) > maxDistance) continue;
      let los = true;
      try {
        los = hasLosTo(bot, e.position);
      } catch {
        /* an unread ray stays defensive */
      }
      if (los) return true;
    }
    return false;
  }

  _fireThreatPos() {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    let best = null;
    let bestD = 18;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "blaze") continue;
      const d = e.position.distanceTo(me);
      if (d < bestD) {
        best = e.position;
        bestD = d;
      }
    }
    if (best) return best;
    return this._pickBestThreat({ maxDistance: 16 })?.position || null;
  }

  _fireExitCell(threatPos = null) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    const fx = Math.floor(me.x);
    const fy = Math.floor(me.y);
    const fz = Math.floor(me.z);
    const at = (x, y, z) => bot.blockAt?.(new Vec3(x, y, z));
    const cornerOpen = (x, z) => isDryStandableCell(bot, x, fy, z);
    const fires = touchingFireBlocks(bot).map((c) => c.block?.position).filter(Boolean);
    const out = [];
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      for (const dy of [0, -1, 1]) {
        const x = fx + dx;
        const y = fy + dy;
        const z = fz + dz;
        if (dx && dz && (!cornerOpen(fx + dx, fz) || !cornerOpen(fx, fz + dz))) continue;
        if (!isDryStandableCell(bot, x, y, z)) continue;
        if (this._inNether() && !this._retreatSafe(at, x, y, z)) continue;
        const center = { x: x + 0.5, y, z: z + 0.5 };
        let fireGap = Infinity;
        for (const fp of fires) fireGap = Math.min(fireGap, Math.hypot(center.x - (fp.x + 0.5), center.z - (fp.z + 0.5)));
        if (!Number.isFinite(fireGap)) fireGap = 2;
        const away = threatPos ? Math.hypot(center.x - threatPos.x, center.z - threatPos.z) : 0;
        const recenter = dx === 0 && dz === 0 && dy === 0 ? -6 : 0;
        out.push({ x, y, z, score: recenter + (dy === 0 ? 0 : dy === -1 ? 3 : 6) + (dx && dz ? 1.5 : 0) - fireGap - away * 0.15 });
      }
    }
    out.sort((a, b) => a.score - b.score);
    return out[0] || null;
  }

  async _fireExitStep() {
    const threatPos = this._fireThreatPos();
    const cell = this._fireExitCell(threatPos);
    if (!cell) return false;
    await this._startBlock();
    const ok = await controlStepToCell(this.bot, cell, { facePos: threatPos });
    await this._startBlock();
    return ok;
  }

  async _burningCriticalMeleeRecovery(now) {
    const bot = this.bot;
    if (!this._inNether() || !this._burning()) return false;
    const hp = Number(bot?.health ?? 20);
    const food = Number(bot?.food ?? 20);
    if (!(Number.isFinite(hp) && hp <= 15 && Number.isFinite(food) && food <= 18)) return false;
    const foodItem = pickBestFood(bot);
    if (!foodItem) return false;
    const threat = this._closeMeleeThreats(8)[0] || null;
    if (!threat?.e?.position) return false;
    const target = threat.e;
    const dist = this._threatDistance(threat);
    if (!Number.isFinite(dist)) return false;
    const screened = this._meleeScreened(target.position);
    if (dist > 2.6 || screened) {
      if (!this._eatLockActive(now)) await this._tryEat(true, foodItem, { covered: true });
      return true;
    }
    const pinned = !this._anyRetreat(target.position);
    if (this._mobName(target) === "wither_skeleton" && dist <= 2.8 && hp <= 13 && pinned && this._isArmed()) {
      await this._startBlock();
      if (this._burnWitherSwingId !== target.id) {
        const chargeMs = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
        if (now - this._lastHitAt >= chargeMs) {
          const hitsBefore = this._stats.hits;
          await this._meleeHit(target, { plain: true, reblock: true });
          if (this._stats.hits > hitsBefore) this._burnWitherSwingId = target.id;
        }
      }
      this._faceThreat(target.position);
      await this._startBlock();
      return true;
    }
    return false;
  }

  // Burning outranks fighting: a graze ticks ~1hp/s for seconds and every
  // combat branch below moves blind (flee back-step, strafe, chase) —
  // sprinting on through the lava that lit it is how a survivable burn
  // ends the run. Step off the nearest hot block once, then hold in safe
  // air and let the flag drop. Consumes the tick while fire persists.
  async _burnTick(now) {
    const bot = this.bot;
    if (!this._burning()) {
      this._burnHoldUntil = 0;
      this._burnWitherSwingId = null;
      return false;
    }
    if (isTouchingHot(bot)) {
      if (now < (this._fireExitUntil || 0)) return true;
      this._fireExitUntil = now + 1000;
      const escaped = await this._fireExitStep();
      if (!escaped) void this._startBlock();
      return true;
    }
    if (await this._burningCriticalMeleeRecovery(now)) return true;
    if (now < (this._burnHoldUntil || 0)) return true;
    if ((bot._split5BlazeSafetyUntil || 0) > now) {
      if (this._blazeLosPressure()) void this._startBlock();
      return true;
    }
    this._burnHoldUntil = now + 400;
    const blazePressure = this._blazeLosPressure();
    if (!blazePressure) void this._tryEat(false); // fire drains hp — top up if food allows
    let hot = null;
    try {
      hot = bot.findBlock({ matching: (b) => b && hotBlockName(b.name), maxDistance: 3 });
    } catch {
      /* findBlock unsupported */
    }
    if (!hot) {
      // Leftover blaze burn on safe ground is shield time, not eat-in-the-open
      // time: once a wall breaks the blaze ray the pressure read above flips
      // off and the same tick may eat again.
      if (blazePressure) void this._startBlock();
      if (!bot._phaseMove) bot.clearControlStates();
      return true;
    }
    if (!blazePressure && !this._shieldMeleeHold()) this._stopBlock(); // outside blaze pressure a raised shield only slows the retreat
    // a goal that walks the fire line re-ignites every step — phase move
    // or not, it loses this argument
    try {
      bot.pathfinder?.setGoal(null);
    } catch {
      /* ignore */
    }
    const p = bot.entity.position.floored();
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const ax = bot.entity.position.x - (hot.position.x + 0.5);
    const az = bot.entity.position.z - (hot.position.z + 0.5);
    const L = Math.hypot(ax, az) || 1;
    // straight back first, then the flanks — each candidate must be a
    // standable column (open cell, floor within 2, nothing hot) or the
    // step is refused: retreating into a second hazard is exactly the
    // failure this branch exists to prevent
    for (const [ux, uz] of [
      [ax / L, az / L],
      [-az / L, ax / L],
      [az / L, -ax / L],
    ]) {
      const dx = Math.abs(ux) > 0.35 ? Math.sign(ux) : 0;
      const dz = Math.abs(uz) > 0.35 ? Math.sign(uz) : 0;
      if (!dx && !dz) continue;
      // nether cells get the full lava-safe veto (3x3 seep check, >2
      // drop ban); elsewhere the old column scan still picks the step
      const ok = this._inNether()
        ? this._retreatSafe(at, p.x + dx, p.y, p.z + dz)
        : columnScan(at, p.x + dx, p.y, p.z + dz, 2) === "drop";
      if (!ok) continue;
      this._sneakGuard();
      bot.entity.yaw = Math.atan2(-dx, -dz);
      bot.setControlState("forward", true);
      setTimeout(() => {
        try {
          bot.setControlState("forward", false);
          bot.setControlState("sneak", false);
        } catch {
          /* ignore */
        }
      }, 350);
      return true;
    }
    bot.clearControlStates(); // ringed by heat — burning still beats a dive
    return true;
  }

  _strafeAround(target) {
    if (!this.cfg.strafe) return;
    const bot = this.bot;
    if (!this._dryStrafeSafe(target)) { try { bot.setControlState("left", false); bot.setControlState("right", false); } catch {} return; }
    const now = Date.now();
    if (now > this._strafeFlipAt) {
      this._strafeDir *= -1;
      this._strafeFlipAt = now + 400 + Math.floor(Math.random() * 300);
    }
    try {
      const edge = this._sneakGuard();
      bot.setControlState("left", this._strafeDir < 0);
      bot.setControlState("right", this._strafeDir > 0);
      // m3a-aggro: strafe AROUND the target, never into it. Pressing forward
      // with the yaw locked on the mob walked the bot through its hitbox and
      // let a zombie sit at 0.6m (#18S); orbit at the strike radius instead.
      bot.setControlState("forward", false);
      if (this.cfg.sprintHit) bot.setControlState("sprint", !edge);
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
      if (!this._eatLockActive()) await equipBestWeapon(bot);
    } catch {
      try {
        if (!this._eatLockActive()) await equipBestWeapon(bot);
      } catch {
        /* ignore */
      }
    }
  }

  _weaponChargeMs() {
    const held = this.bot?.heldItem?.name || "";
    if (/_sword$/.test(held)) return 625;
    if (/^(wooden|stone)_axe$/.test(held)) return 1250;
    if (/^iron_axe$/.test(held)) return 1112;
    if (/^(golden|diamond|netherite)_axe$/.test(held)) return 1000;
    return 0;
  }

  // m3a-aggro: surface vs underground decides how far the sweep reaches.
  // Open sky above the head means the lake shore / scouting field (15m); rock
  // overhead means a tunnel (11m), where a 15m approach would dig.
  _sweepRange() {
    if (this._inNether()) return SWEEP_RANGE_UNDERGROUND;
    const feet = this.bot?.entity?.position;
    if (!feet) return SWEEP_RANGE_UNDERGROUND;
    try {
      const head = this.bot.blockAt(feet.offset(0, 1, 0));
      const sky = this.bot.blockAt(feet.offset(0, 3, 0));
      const open = head?.boundingBox !== "block" && sky?.boundingBox !== "block";
      return open ? SWEEP_RANGE_SURFACE : SWEEP_RANGE_UNDERGROUND;
    } catch {
      return SWEEP_RANGE_UNDERGROUND;
    }
  }

  // A cell that burns, soaks or drops more than two blocks. Chasing a mob
  // across it is a suicide, not a kill: the bot holds the dry edge instead.
  _hotOrWetCell(pos) {
    if (!pos) return true;
    const bot = this.bot;
    const x = Math.floor(Number(pos.x));
    const y = Math.floor(Number(pos.y));
    const z = Math.floor(Number(pos.z));
    if (![x, y, z].every(Number.isFinite)) return true;
    try {
      const at = (yy) => bot.blockAt(new Vec3(x, yy, z));
      const name = String(at(y)?.name || "");
      if (/^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water)$/.test(name)) return true;
      if (/^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water)$/.test(String(at(y - 1)?.name || ""))) return true;
      const below = at(y - 1);
      const below2 = at(y - 2);
      return below?.boundingBox !== "block" && below2?.boundingBox !== "block";
    } catch {
      return true;
    }
  }

  // One step toward the target must land on dry, level ground. Ranged cues
  // (skeleton at 12m) are handled by the shield, never by a blind walk.
  _geoStepSafeToward(target) {
    const me = this.bot?.entity?.position;
    if (!me || !target?.position) return false;
    const dx = Number(target.position.x) - Number(me.x);
    const dz = Number(target.position.z) - Number(me.z);
    const span = Math.hypot(dx, dz);
    if (!Number.isFinite(span) || span < 1e-3) return true;
    const x = Math.floor(Number(me.x) + dx / span);
    const z = Math.floor(Number(me.z) + dz / span);
    const y = Math.floor(Number(me.y) + 0.05);
    return !this._hotOrWetCell({ x, y, z }) && !this._hotOrWetCell({ x, y: y + 1, z });
  }

  // m3a-aggro: the proactive perimeter pick. Unlike _pickBestThreat this
  // ignores the 30s no-LOS/0-hit attack ban — the whole point is to clear a
  // body before it becomes a hurt event. Bodies standing in lava, water or a
  // pit are left to the dry-edge melee branch.
  _pickSweepThreat(now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return null;
    const baseRange = this._sweepRange();
    let best = null;
    let bestScore = -Infinity;
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      const name = this._mobName(e);
      if (SWEEP_IGNORE.has(name) || NEVER_ATTACK.has(name)) continue;
      if (!this._isHostile(e)) continue;
      const d = e.position.distanceTo(me);
      const maxD = name === "phantom" ? PHANTOM_DIVE_DIST : baseRange;
      if (!Number.isFinite(d) || d > maxD) continue;
      if (name === "phantom" && !this._phantomDiveWindow(e, me)) continue;
      if (name !== "phantom" && this._hotOrWetCell(e.position)) continue;
      if (d > 4.2) {
        let los = true;
        try {
          los = hasLosTo(bot, e.position);
        } catch {
          /* keep the candidate when LOS is unavailable */
        }
        if (!los) continue;
      }
      const score = this._threatScore(e, d) + (maxD - d);
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  _updatePhantomTracks(now = Date.now()) {
    const bot = this.bot, me = bot?.entity?.position;
    if (!me || !this._phantomTrack) return;
    const seen = new Set();
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false || this._mobName(e) !== "phantom") continue;
      const d = Number(e.position.distanceTo(me)), dy = Number(e.position.y) - Number(me.y), vy = Number(e.velocity?.y ?? 0);
      const prev = this._phantomTrack.get(e.id);
      const streak = !!prev && dy < prev.dy - 0.02 && d < prev.d - 0.02 ? (Number(prev?.streak) || 0) + 1 : 0;
      const closeLow = d <= PHANTOM_CIRCLING_DIST && dy <= PHANTOM_DIVE_DY;
      const closing = !!prev && prev.diving === true && d < prev.d - 0.02;
      const receding = !!prev && d > prev.d + 0.02;
      this._phantomTrack.set(e.id, { d, dy, vy, streak, closing, receding, diving: Number.isFinite(d) && d <= PHANTOM_DIVE_DIST && (vy < -0.10 || streak >= 2 || closeLow), at: now });
      seen.add(e.id);
    }
    for (const id of this._phantomTrack.keys()) if (!seen.has(id)) this._phantomTrack.delete(id);
  }

  _phantomDiveWindow(entity, me = this.bot?.entity?.position) {
    if (!entity?.position || !me) return false;
    const track = this._phantomTrack?.get(entity.id);
    if (track) return track.diving === true;
    const dy = Number(entity.position.y) - Number(me.y);
    const d = Number(entity.position.distanceTo(me));
    return Number.isFinite(d) && d <= PHANTOM_DIVE_DIST && (Number(entity.velocity?.y ?? 0) < -0.10 || (d <= PHANTOM_CIRCLING_DIST && dy <= PHANTOM_DIVE_DY));
  }

  _divingPhantom() {
    const bot = this.bot, me = bot?.entity?.position;
    if (!me) return null;
    for (const e of Object.values(bot.entities || {})) {
      if (e?.position && e !== bot.entity && e.isValid !== false && this._mobName(e) === "phantom" && this._phantomDiveWindow(e, me)) return e;
    }
    return null;
  }

  async _phantomTactic(target, dist, now = Date.now()) {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!target?.position || !me) return false;
    const diving = this._phantomDiveWindow(target, me) && Number.isFinite(dist) && dist <= PHANTOM_DIVE_DIST;
    const vy = Number(target.velocity?.y ?? 0);
    const released = Number.isFinite(vy) && vy > 0.05 && dist > PHANTOM_CIRCLING_DIST;
    if (!diving || released || !this._isArmed()) {
      if (this._lockedId === target.id) this._lockedId = null;
      this._engagedUntil = 0;
      this._phantomHoldSince = 0;
      this._phantomContactAt = 0;
      if ((!diving || released) && this._blocking && !this._shieldMeleeHold(4.5)) this._stopBlock();
      return false;
    }
    if (!this._phantomHoldSince) this._phantomHoldSince = now;
    // m2b26 P0-1: a close ground melee owns the face; the melee lane wins.
    const ground = this._groundMeleeContact(3.5);
    if (ground && !(Number.isFinite(dist) && dist < ground.d - 0.05)) {
      if (ground.e?.position) this._faceThreat(ground.e.position, ground.name);
      await this._startBlock();
      return false;
    }
    if (dist <= PHANTOM_COUNTER_RANGE) this._phantomContactAt = now;
    if (now - this._phantomHoldSince > PHANTOM_HOLD_MAX_MS && (!this._phantomContactAt || now - this._phantomContactAt > PHANTOM_HOLD_MAX_MS)) {
      if (this._lockedId === target.id) this._lockedId = null;
      this._engagedUntil = 0;
      this._phantomHoldSince = 0;
      this._phantomContactAt = 0;
      await this._startBlock();
      return false;
    }
    const prevYaw = Number(bot.entity?.yaw);
    const yawTo = Math.atan2(me.x - target.position.x, me.z - target.position.z);
    this._faceThreat(target.position, "phantom");
    // m2b3: a rear dive (yaw delta near 180°) gets one instant lookAt so the
    // off-hand shield meets the bite frontally, not with the back turned.
    const yawDelta = Math.abs(Math.atan2(Math.sin(yawTo - prevYaw), Math.cos(yawTo - prevYaw))) * 180 / Math.PI;
    if (yawDelta > 45 && typeof bot.lookAt === "function") {
      await bot.lookAt(new Vec3(target.position.x, target.position.y + 0.25, target.position.z), true).catch(() => null);
    }
    const track = this._phantomTrack?.get(target.id);
    // Hold the warmed shield through the whole approach; no stopBlock or
    // mainhand swap while the phantom is still closing on the dive.
    if (dist > PHANTOM_COUNTER_RANGE || track?.closing === true) {
      if (bot.inventory?.slots?.[45]?.name !== "shield" && (bot.inventory?.items?.() || []).some((i) => i.name === "shield")) await equipBestShield(bot).catch(() => null);
      await this._startBlock();
      return true;
    }
    let dropAfter = false;
    if (/_sword|_axe/.test(bot.heldItem?.name || "")) {
      if (dist > 2.9 && now - Number(this._lastHitAt || 0) >= Math.max(this.cfg.cooldownMs, this._weaponChargeMs())) {
        const receding = track?.receding === true || (Number.isFinite(vy) && vy > 0.05);
        const before = this._stats.hits;
        await this._meleeHit(target, receding ? { plain: true } : { plain: true, reblock: true });
        if (this._stats.hits > before) {
          this._stats.phantomHits = (this._stats.phantomHits || 0) + 1;
          dropAfter = receding;
        }
      }
    } else if (track?.receding !== true) {
      // A live dive owns the hand: never swap a pickaxe/bucket to a sword and
      // drop the raised shield before the impact. The receding frame is the
      // one place a counter-swing may take the main hand.
      await this._startBlock();
      return true;
    } else {
      await equipBestWeapon(bot).catch(() => null);
    }
    if (dropAfter) {
      if (this._blocking) this._stopBlock();
      return true;
    }
    if (!this._blocking) await this._startBlock();
    return true;
  }

  _backstepFor(ms = 520) {
    const bot = this.bot;
    try {
      if (!bot._phaseMove) bot.pathfinder?.setGoal(null);
      bot.setControlState("back", true);
      bot.setControlState("sprint", true);
      setTimeout(() => {
        try {
          bot.setControlState("back", false);
          bot.setControlState("sprint", false);
        } catch {
          /* ignore */
        }
      }, ms);
    } catch {
      /* ignore */
    }
  }

  // m3a-aggro creeper profile: walk in, strike from 2.4-3.6m, sprint back past
  // 4.6m (the fuse resets), repeat. Never a standing trade inside the blast
  // radius, never a swing that keeps walking into the hiss.
  async _creeperTactic(target, dist, now = Date.now()) {
    const bot = this.bot;
    if (!this._isArmed()) {
      this._lockedId = null;
      this._engagedUntil = 0;
      if (dist < 12) this._kiteAway(target);
      return;
    }
    this._stopBlock();
    if (now < this._creeperRetreatUntil) {
      this._faceThreat(target.position, "creeper");
      if (dist < 4) await this._startBlock();
      return;
    }
    if (dist > CREEPER_BACKOFF_DIST) {
      if (!this._geoStepSafeToward(target)) {
        this._faceThreat(target.position, "creeper");
        await this._startBlock();
        if (dist <= 3.2) await this._meleeHit(target, { plain: true });
        return;
      }
      this._chaseGoal(new goals.GoalFollow(target, 2.6));
      try {
        if (!bot._phaseMove) bot.setControlState("sprint", !this._sneakGuard());
      } catch {
        /* ignore */
      }
      return;
    }
    const cd = Math.max(this.cfg.cooldownMs, this._weaponChargeMs());
    if (dist >= CREEPER_STRIKE_MIN - 0.2 && now - Number(this._lastHitAt || 0) >= cd) {
      this._creeperStrikes += 1;
      await this._meleeHit(target, { plain: true });
      this._creeperRetreatUntil = now + 640;
      this._backstepFor(520);
      return;
    }
    if (dist < CREEPER_STRIKE_MIN) {
      this._faceThreat(target.position, "creeper");
      await this._startBlock();
      this._creeperRetreatUntil = now + 420;
      this._backstepFor(320);
    }
  }

  _blazeSwarmPinInfo() {
    const bot = this.bot;
    const me = bot?.entity?.position;
    if (!me) return { active: false, pack6: 0, nearest: null, nearestD: Infinity };
    let pack6 = 0;
    let nearest = null;
    let nearestD = Infinity;
    for (const e of Object.values(bot?.entities || {})) {
      if (!e?.position || e === bot.entity || e.isValid === false) continue;
      if (this._mobName(e) !== "blaze") continue;
      const d = e.position.distanceTo(me);
      if (!Number.isFinite(d) || d > 6) continue;
      pack6 += 1;
      if (d < nearestD) {
        nearestD = d;
        nearest = e;
      }
    }
    return { active: pack6 >= 3 && nearestD <= 1.5, pack6, nearest, nearestD };
  }

  _blazeSwarmPinActive() {
    return this._blazeSwarmPinInfo().active === true;
  }

  async _swarmPinPostAwaitVeto() {
    const pin = this._blazeSwarmPinInfo();
    if (!pin.active) return null;
    await this._startBlock();
    return pin;
  }

  async _meleeHit(target, opts = {}) {
    if (!this._preparedMutationValid()) return false;
    const bot = this.bot;
    const now = Date.now();
    const name = this._mobName(target);
    if (this._eatLockActive(now)) { await this._startBlock(); return false; }
    if (this._blocking && !this._shieldReady(now)) { await this._startBlock(); return false; }
    if (this._blazeSwarmPinActive()) {
      await this._startBlock();
      return false;
    }
    // iter38 rim contract: a plain swing skips the jump-crit hop and the
    // sprint-reset — both are momentum moves that belong to open ground,
    // never to a lava rim the knockback line crosses.
    const plain = !!opts.plain;
    const hpNow = Number(bot?.health ?? 20);
    const finishConfirmed = this._witherFinishConfirmed(target);
    const lowHpNetherGuard =
      this._lowHpNetherMeleeShieldGuard(target, hpNow, null) &&
      !finishConfirmed &&
      !(name === "wither_skeleton" && this._witherLegacyPinnedSwingException(target, hpNow));
    const dropEdgeGuard = this._dropEdgeKnockbackGuard(target, hpNow, null) && !finishConfirmed;
    const shieldGuard = !!this._shieldMeleeHold(4.5) && hpNow <= 12 && !finishConfirmed;
    if (lowHpNetherGuard || dropEdgeGuard || shieldGuard) {
      if (shieldGuard && target?.position) this._faceThreat(target.position, name);
      await this._startBlock();
      return false;
    }
    // Vindicator / raiders: shorter cooldown if diamond+ gear present
    let cd = this.cfg.cooldownMs;
    if (name === "vindicator" || name === "ravager") cd = Math.min(cd, 480);
    cd = Math.max(cd, this._weaponChargeMs());
    // m3a-aggro: the 50ms loop can re-enter while a swing is still awaiting
    // lookAt, and every copy passed the cooldown check before _lastHitAt was
    // stamped — that is the 150ms spam at 20% charge. Reserve the swing
    // synchronously and reject overlapping calls outright.
    if (this._hitInFlight) return false;
    if (now - this._lastHitAt < cd) return false;
    this._hitInFlight = true;
    this._lastHitAt = now;
    let swapToolLock = false;
    let needFinalReblock = false;
    if (this._blazeSwarmPinActive() && await this._swarmPinPostAwaitVeto()) {
      this._hitInFlight = false;
      return false;
    }

    const aimY = Math.max(0.4, (target.height || 1.6) * 0.55);
    // enderman: look at feet only (pumpkin also helps)
    const aim = target.position.offset(0, name === "enderman" ? 0.05 : aimY, 0);

    try {
      if (!plain && this.cfg.jumpCrit && bot.entity.onGround && name !== "enderman") {
        bot.setControlState("jump", true);
        setTimeout(() => {
          try {
            bot.setControlState("jump", false);
          } catch {
            /* ignore */
          }
        }, 120);
      }
      // sprint-attack: the knockback (and the 1.21.1 sweep) needs the sprint
      // flag live when the packet lands — setting it after the attack was a
      // no-op that let a zombie walk back into 0.6m between swings.
      if (!plain && this.cfg.sprintHit) {
        bot.setControlState("sprint", true);
      }
      // enderman: never look at head
      if (name === "enderman") {
        await bot.lookAt(aim, true);
      } else {
        await bot.lookAt(aim, true);
      }
      if (this._blazeSwarmPinActive()) {
        await this._swarmPinPostAwaitVeto();
        return false;
      }
      const hpAfterAim = Number(bot?.health ?? 20);
      const finishAfterAim = this._witherFinishConfirmed(target);
      const lowHpAfterAim =
        this._lowHpNetherMeleeShieldGuard(target, hpAfterAim, null) &&
        !finishAfterAim &&
        !(name === "wither_skeleton" && this._witherLegacyPinnedSwingException(target, hpAfterAim));
      const dropEdgeAfterAim = this._dropEdgeKnockbackGuard(target, hpAfterAim, null) && !finishAfterAim;
      const shieldAfterAim = !!this._shieldMeleeHold(4.5) && hpAfterAim <= 12 && !finishAfterAim;
      if (lowHpAfterAim || dropEdgeAfterAim || shieldAfterAim) {
        if (shieldAfterAim && target?.position) this._faceThreat(target.position, name);
        await this._startBlock();
        return false;
      }
      if (!this._preparedMutationValid()) return false;
      if (/pickaxe$/.test(bot.heldItem?.name || "")) {
        const items = bot.inventory?.items?.() || [];
        const melee = items.find((i) => i.name === "iron_sword") || items.find((i) => /_(sword|axe)$/.test(i.name || ""));
        if (!melee) return false;
        swapToolLock = bot._toolLock === true;
        bot._toolLock = false;
        await Promise.resolve(bot.equip(melee, "hand")).catch(() => {});
        if (/pickaxe$/.test(bot.heldItem?.name || "")) return false;
      }
      this._stopBlock();
      needFinalReblock = true;
      if (!this._preparedMutationValid()) return false;
      await Promise.resolve(bot.attack(target));
      if (!this._preparedMutationValid()) return false;
      // hit-and-block vs heavy melee; wither-class contact cannot spend
      // even one extra melee-tick window with the shield down.
      if (opts.reblock || NETHER_SHIELD_MELEE.has(name) || this._shieldMeleeHold(4.5)) {
        await this._startBlock();
      } else if (name === "vindicator" || name === "ravager" || name === "blaze" || NETHER_MELEE_THREATS.has(name)) {
        setTimeout(() => {
          void this._startBlock();
        }, 80);
      }
      needFinalReblock = false;
      this._stats.hits += 1;
      try {
        bot._combatReflexHitAt = now;
        bot._combatReflexHitTarget = { id: target.id, name };
      } catch {}
    } catch {
      /* swing failed */
    } finally {
      if (swapToolLock) bot._toolLock = true;
      try {
        const liveTarget = target?.isValid !== false && !(Number.isFinite(Number(target?.hp ?? target?.health)) && Number(target.hp ?? target.health) <= 0);
        const hasShield = bot?.inventory?.slots?.[45]?.name === "shield" || (bot?.inventory?.items?.() || []).some((i) => i.name === "shield");
        if (needFinalReblock && liveTarget && hasShield && !this._shieldCooldownActive() && (opts.reblock || NETHER_SHIELD_MELEE.has(name) || this._shieldMeleeHold(4.5))) await this._startBlock();
      } catch {
        /* re-block failed */
      }
      this._hitInFlight = false;
    }
  }

  async _tick() {
    if (this._tickInFlight) return false;
    this._tickInFlight = true;
    try {
      return await this._tickImpl();
    } finally {
      this._tickInFlight = false;
    }
  }

  async _tickImpl() {
    const bot = this.bot;
    if (!bot?.entity || bot.health == null) return;
    if (this.mode === "off" || !this.cfg.enabled) return;

    // A prepared fight is valid only while the stage still owns the exact
    // planner token. Validate on every combat tick, before any target scan or
    // mutation; once invalid, the prepared lane is released immediately.
    if (!this._preparedMutationValid()) return false;

    // A boss tick is mid-await (climb/eat/shoot take seconds) — let it own
    // the bot exclusively or we'd stomp its gear and control states.
    if (this._bossState?._tickBusy) return;

    const now = Date.now();
    if (bot._phaseMove || (this._chaseAt && Date.now() - this._chaseAt > 1000)) this._restoreChaseMovements();
    const inWater = this._isInWater(bot);
    if (!inWater && this._waterSwim) { this._waterSwim = this._waterForward = false; try { for (const k of ["jump", "forward", "back", "left", "right"]) bot.setControlState(k, false); } catch {} }
    this._reconcileBrokenShield();
    if (this._shieldCooldownActive(now) && this._blocking) this._stopBlock();
    this._updatePhantomTracks(now);
    this._pruneAggroPiglins(now);
    if (this._eatLockActive(now)) {
      const eatThreat = this._shieldThreat(4.5);
      if (eatThreat && this._criticalEatInterrupt(eatThreat, now)) this._abortEatForMeleeDefense(eatThreat);
    }
    if (this._burning() && await this._burnTick(now)) return;
    const earlyPhantom = this._divingPhantom();
    if (earlyPhantom?.position && await this._phantomTactic(earlyPhantom, earlyPhantom.position.distanceTo(bot.entity.position), now)) return;
    const tridentThreat = this._rangedDrownedThreat(TRIDENT_REACT_RANGE, now);
    if (tridentThreat) {
      bot._combatReflexUntil = now + 400;
      const currentTarget = this._lockedId != null ? bot.entities[this._lockedId] : null;
      if ((!currentTarget || currentTarget.isValid === false) && tridentThreat.name === "drowned" && tridentThreat.e?.id != null) {
        this._lockedId = tridentThreat.e.id;
        this._engagedUntil = Math.max(this._engagedUntil, now + 2000);
        this._stats.lastTarget = "drowned";
      }
      const meleeContact = this._hostileContactWithin(4.5);
      const otherMelee = meleeContact && meleeContact.e?.id !== tridentThreat.e?.id;
      if (!otherMelee) this._faceThreat(tridentThreat.position, tridentThreat.name);
      await this._startBlock();
      this._interruptPhaseForTrident(`ranged-${tridentThreat.name}`);
    }
    const hp = Number(bot.health);
    if (inWater && await this._waterSurvivalTick(Date.now(), hp)) return;

    // Sheltered (sealed burrow pocket / night pillar): hostiles are behind
    // walls we can't path to — engaging only pathfinds against the seal or
    // walks us off the edge. The shelter's own wait-loop handles campers.
    if (!inWater && (bot._inShelter || bot._burrowActive)) {
      // _burrowActive: mid-burrow the reflex's engage-gotos supersede every
      // relocate/carve hop — the bot hot-loops standing still next to the
      // mob it can't outrun anyway. Parked until the burrow resolves.
      this._lockedId = null;
      this._stopBlock();
      return;
    }

    if (hp > 16) this._coverSteps = 0;
    if (Math.max(Number(this._lastHurtAt || 0), Number(bot?._lastHurtAt || 0)) > 0 && now - Math.max(Number(this._lastHurtAt || 0), Number(bot?._lastHurtAt || 0)) <= 4000) this._logCombatHurt(now);

    const closeShield = this._shieldMeleeHold();
    if (closeShield && !this._eatLockActive(now)) {
      if (closeShield.e?.position) this._faceThreat(closeShield.e.position, closeShield.name);
      await this._startBlock();
    }
    if (bot.inventory?.slots?.[45]?.name !== "shield" && !this._shieldCooldownActive(now) && !this._eatLockActive(now)) {
      const holdThreat = this._shieldThreat();
      if (holdThreat) {
        const equipped = await this._ensureShieldOffhand(now);
        if (this.mode === "off" || !this._preparedMutationValid()) return;
        if (!this._threatStillLive(holdThreat, 4.5)) return;
        if (equipped && bot.inventory?.slots?.[45]?.name === "shield") {
          if (holdThreat.e?.position) this._faceThreat(holdThreat.e.position, holdThreat.name);
          await this._startBlock();
        }
      }
    }

    const swarmPin = this._blazeSwarmPinInfo();
    if (swarmPin.active) {
      this._lockedId = null;
      this._engagedUntil = 0;
      try { bot.pathfinder?.setGoal?.(null); } catch {}
      try { bot.clearControlStates?.(); } catch {}
      if (swarmPin.nearest?.position) this._faceThreat(swarmPin.nearest.position, "blaze-swarm-pin");
      await this._startBlock();
      return true;
    }

    const closeBlaze = this._inNether() ? this._closestBlaze(6) : null;
    const liveContactAtEntry = this._nonBlazeMeleeContact(4.0, 2.2, Date.now());
    if (closeBlaze && !liveContactAtEntry) {
      this._faceThreat(closeBlaze.position, "blaze");
      void this._startBlock();
    }

    if (closeBlaze) bot._combatReflexUntil = now + 400;

    const closeMelee = this._closeMeleeThreats(8);
    if (closeMelee.length) bot._combatReflexUntil = now + 400;
    const nearestMelee = closeMelee[0] || null;
    const activeNetherMelee = this._inNether() && nearestMelee;
    if (activeNetherMelee) {
      this._noteMeleeDefense(nearestMelee, now);
      await this._startBlock();
    }
    if (activeNetherMelee && nearestMelee.name === "wither_skeleton") {
      const wd = nearestMelee.e.position.distanceTo(bot.entity.position);
      if (await this._witherSkeletonTactic(nearestMelee.e, wd, hp, now)) return;
    }

    const packInfo = !this._inNether() ? this._surfacePackInfo(7) : null;
    if (packInfo?.packed && (hp <= 16 || packInfo.threats.length >= 3) && await this._surfacePackEscape(packInfo, now)) { bot._combatReflexUntil = now + 400; return; }
    if (packInfo?.packed && (hp <= 16 || packInfo.threats.length >= 3)) {
      bot._combatReflexUntil = now + 400;
      if (bot._phaseMove) { bot._phaseMove = null; try { bot.pathfinder?.setGoal?.(null); } catch {} }
      if (packInfo.nearest?.e?.position) this._faceThreat(packInfo.nearest.e.position, packInfo.nearest.name);
      try { bot.setControlState("forward", false); bot.setControlState("sprint", false); } catch {}
      await this._startBlock(); return;
    }
    if (!this._inNether() && hp <= 12 && !packInfo?.packed && !activeNetherMelee) {
      const lone = this._groundMeleeContact(4.5);
      if (lone) { this._engagedUntil = Math.max(this._engagedUntil, now + 1200); this._kiteAway(lone.e); bot._combatReflexUntil = now + 400; return; }
    }

    // Emergency flee only at very low HP after eat attempt. A close Nether
    // melee mob is never fled back-first: the shielded frontal defense below
    // owns that contact even at critical HP.
    if (hp <= this.cfg.fleeAtHealth && !activeNetherMelee) {
      await this._tryEat(true);
      if (Number(bot.health) <= this.cfg.fleeAtHealth) {
        if (this._lockedId != null) this._stats.flees += 1;
        const lockedFlee = this._lockedId != null ? bot.entities[this._lockedId] : null;
        const fleeThreat = lockedFlee || this._pickBestThreat({ maxDistance: 24 }) || null;
        const fleeName = fleeThreat ? this._mobName(fleeThreat) : "";
        const fleeD = fleeThreat?.position ? fleeThreat.position.distanceTo(bot.entity.position) : Infinity;
        const frontShield = NETHER_MELEE_THREATS.has(fleeName) && fleeD <= 8;
        this._lockedId = null;
        this._engagedUntil = 0;
        if (!frontShield && !this._shieldMeleeHold()) this._stopBlock();
        try {
          if (!bot._phaseMove) bot.pathfinder?.setGoal(null);
          bot.clearControlStates();
          if (this._inNether()) {
            // a blind back-step walks off a rim — scan the columns first,
            // and if the rim is ringed hold ground behind sneak+wall
            const from = fleeThreat?.position || null;
            if (!this._netherRetreatAway(fleeThreat || from)) void this._netherHoldGround(from);
          } else {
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
          }
        } catch {
          /* ignore */
        }
        return;
      }
    }

    if (!activeNetherMelee && (hp <= this.cfg.eatBelowHealth || Number(bot.food) <= this.cfg.eatBelowFood)) {
      // eat if not face-tanking (or force golden apple under heavy pressure)
      const near = this._pickBestThreat({ maxDistance: 3.5 });
      const coverFirst = this._inNether() && hp <= 14 ? this._pickBestThreat({ maxDistance: 4 }) : null;
      if (!coverFirst && (!near || hp <= 10)) {
        void this._tryEat(hp <= 10);
        if (this._eatLockActive()) return;
      }
    }

    if ((this._meleeRecoverUntilHp || 0) <= hp) this._meleeRecoverUntilHp = 0;
    if (this._inNether() && nearestMelee) {
      const severalMelee = closeMelee.length > 1;
      if (hp <= 13 || severalMelee || (this._meleeRecoverUntilHp || 0) > hp) {
        if (hp <= 13 || severalMelee) this._meleeRecoverUntilHp = Math.max(this._meleeRecoverUntilHp || 0, 16);
        this._noteMeleeDefense(nearestMelee, now);
        const coverState = await this._lowHpCover(nearestMelee.e, now);
        if (coverState === "moving") return;
        const postMelee = this._closeMeleeThreats(8)[0] || null;
        if (!postMelee) {
          const pork =
            hp <= 14
              ? (bot.inventory?.items?.() || []).find((i) => i.name === "cooked_porkchop") || null
              : null;
          if (pork && !this._eatLockActive()) await this._tryEat(true, pork);
        } else if (hp > 12 && !this._witherEffectActive() && postMelee.d <= this.cfg.meleeDistance + 0.15 && this._isArmed()) {
          const hitsBefore = this._stats.hits;
          await this._meleeHit(postMelee.e, { plain: true });
          if (this._stats.hits > hitsBefore) void this._startBlock();
        }
        void this._startBlock();
        return;
      }
    }

    // Nether low-hp cover reflex (run 28 — hp 11.5→2.6 against a basalt-
    // pocket magma_cube with 0 porkchops eaten): any hostile inside ~4m
    // at hp<=16 is shield + a micro-retreat into rock, never a melee
    // trade — break line-of-sight first, and at hp<=14 a carried
    // cooked_porkchop gets eaten behind that cover until regen takes
    // over (a full hunger bar IS the fuel, so _tryEat's food>=20 early-
    // out marks the recovery point). The lock keeps yielding the phase
    // moves; the melee legs below resume once hp climbs past the trigger.
    if (this._inNether() && hp <= 16) {
      // iter203: an aggro enderman inside 6m is the mob landing hits right
      // now. Yielding the tick to _lowHpCover (micro-retreat into rock) just
      // turns our back on a teleporter that hits through the turn — hand the
      // tick to the melee/shield path instead. Calm bodies, ifrits, piglins,
      // lava and every other cover case are unchanged.
      const coverAggroEnderman = this._closeAggroEnderman(6.0);
      let coverFoe = null;
      let coverD = 4;
      const soloPiglinFight =
        hp >= 16 && closeMelee.length === 1 && closeMelee[0].name === "piglin" && this._isArmed() ? closeMelee[0].e : null;
      for (const e of Object.values(bot.entities || {})) {
        if (!e?.position || e === bot.entity || e.isValid === false) continue;
        const eName = this._mobName(e);
        if (isBossMobName(eName)) continue;
        // defensive read, not the engage gate: a provoked zombified_piglin
        // at 3m still hurts even though _isHostile refuses to swing first
        const hostile = e.kind === "Hostile mobs" || isHostileMobName(eName) || this._isHostile(e);
        if (!hostile || e === soloPiglinFight) continue;
        const d = e.position.distanceTo(bot.entity.position);
        if (Number.isFinite(d) && d <= coverD) {
          coverFoe = e;
          coverD = d;
        }
      }
      if (coverFoe && !coverAggroEnderman) {
        this._engagedUntil = Math.max(this._engagedUntil, now + 1500);
        const coverName = this._mobName(coverFoe);
        if (coverName === "magma_cube" && this._magmaCubeBackOff(coverFoe)) return;
        this._chaseGoal(null);
        // a lava/drop-vetoed step into cover; a rim with no safe cell
        // holds ground behind sneak+shield+wall instead. A phase move may
        // own the pathfinder, but it must not suspend the low-hp magma
        // wall — the fatal cube fight happens exactly inside those moves.
        const coverState = await this._lowHpCover(coverFoe, now);
        const freshCubeHit =
          coverName === "magma_cube" &&
          ((bot?._lastMobHurt?.id === coverFoe.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000) ||
            (coverD <= 3.8 && now - Number(bot?._lastHurtAt || 0) < 1600));
        if (coverName === "magma_cube" && coverD <= 3.8 && (coverState === "covered" || freshCubeHit)) {
          const countered = await this._magmaCloseCounter(coverFoe, coverD, now);
          if (countered) return;
        }
        if (coverState === "moving") return;
        const pork =
          hp <= 14
            ? (bot.inventory?.items?.() || []).find((i) => i.name === "cooked_porkchop") || null
            : null;
        const blazeCover = this._mobName(coverFoe) === "blaze";
        if (pork && !this._eatLockActive() && (!blazeCover || this._criticalBlazeEatWindow(hp, now))) {
          await this._tryEat(true, pork, blazeCover ? { covered: true } : {});
        }
        void this._startBlock(); // shield back up for the next contact
        return;
      }
    }

    // m3a-aggro: proactive perimeter sweep before the gear refresh. An armed,
    // healthy bot takes the nearest hostile in range on sight — not after the
    // first hurt. A flier owning the lock (phantom) never starves the ground
    // body that is actually in reach.
    if (this.cfg.autoEngageHostiles && this.mode !== "off" && !this._eatLockActive()
      && Number(bot.health ?? 20) >= SWEEP_MIN_HP && this._isArmed()) {
      const sweep = this._pickSweepThreat(now);
      if (sweep) {
        const locked = this._lockedId != null ? bot.entities[this._lockedId] : null;
        const lockedName = locked ? this._mobName(locked) : "";
        const sweepD = sweep.position.distanceTo(bot.entity.position);
        const lockedD = locked?.position ? locked.position.distanceTo(bot.entity.position) : Infinity;
        const earLock = RANGED.has(lockedName) || lockedName === "phantom" || OVERMATCHED.has(lockedName);
        if (!locked || locked.isValid === false || (earLock && sweepD < lockedD)) {
          try {
            bot._attackBan?.delete?.(sweep.id);
          } catch {
            /* map absent */
          }
          this._lockedId = sweep.id;
          this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
          this._stats.engages += 1;
          this._stats.sweeps += 1;
          this._stats.lastTarget = this._mobName(sweep);
        }
      }
    }

    // gear refresh uses current lock for pumpkin/shield choice
    const lockedPreview = this._lockedId != null ? bot.entities[this._lockedId] : null;
    const previewName = lockedPreview ? this._mobName(lockedPreview) : "";
    // While a boss is engaged the boss tick owns the hotbar — a
    // void-launched gear swap from this gap window lands mid-place
    // and stomps the held block (the "diamond_sword place" fails).
    if (!this._eatLockActive() && !isBossMobName(previewName)) void this._ensureGear(false, lockedPreview);

    let target = this._lockedId != null ? bot.entities[this._lockedId] : null;
    if (!target || target.isValid === false) {
      this._lockedId = null;
      target = null;
    }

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
      const liveContact = this._nonBlazeMeleeContact(4.0, 2.2, Date.now());
      if (liveContact?.e?.position) {
        this._faceThreat(liveContact.e.position, liveContact.name);
        await this._startBlock();
      } else if (closeBlaze) {
        this._faceThreat(closeBlaze.position, "blaze");
        await this._startBlock();
      } else if (this._shieldMeleeHold()) {
        await this._startBlock();
      } else {
        // A raised block is held to the wider keep-range: between two throws
        // the thrower may drift past the reaction radius without the shield
        // dropping.
        const hold = this._rangedDrownedThreat(this._blocking ? TRIDENT_HOLD_RANGE : TRIDENT_REACT_RANGE, Date.now());
        if (hold) {
          this._faceThreat(hold.position, hold.name);
          await this._startBlock();
        } else {
          this._stopBlock();
        }
      }
      return;
    }

    // iter178: an aggro enderman inside 4m takes the tick even while the
    // passive split5 blaze farm-lock owns the current target — standing in
    // the farm while it hits is a death. A peaceful enderman or a farm with
    // no close aggro is untouched and still returns through the lock below.
    if ((bot._split5BlazeFarmUntil || 0) > now && this._mobName(target) !== "enderman") {
      let aggroEnderman = null;
      let aggroD = 4;
      for (const e of Object.values(bot.entities || {})) {
        if (!e?.position || e === bot.entity || e.isValid === false) continue;
        if (this._mobName(e) !== "enderman") continue;
        const d = e.position.distanceTo(bot.entity.position);
        if (!Number.isFinite(d) || d > aggroD) continue;
        if (!this._endermanAggro(e, d)) continue;
        aggroEnderman = e;
        aggroD = d;
      }
      if (aggroEnderman) {
        target = aggroEnderman;
        this._lockedId = target.id;
        this._stats.lastTarget = "enderman";
      }
    }
    const dist = target.position.distanceTo(bot.entity.position);
    const tName = this._mobName(target);
    if (tName === "piglin" && dist <= AGGRO_PIGLIN_CONTACT_D) {
      const hurtByTarget = target.id != null && bot?._lastMobHurt?.id === target.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000;
      const dy = Math.abs(Number(target.position.y) - Number(bot.entity.position.y));
      const closeContact = dist <= 3.4 && dy <= 2.4;
      const swingAt = target.id != null ? Number(this._piglinSwingAt?.get?.(target.id) || 0) : 0;
      const swungPointBlank = closeContact && swingAt > 0 && now - swingAt < 2500;
      if (hurtByTarget || (closeContact && (this._piglinProvoked(target) || swungPointBlank))) {
        this._noteAggroPiglin(target, now, hurtByTarget ? "mob-hurt" : "shield-block");
      }
    }
    if (Number.isFinite(dist) && dist <= 32) bot._combatReflexUntil = now + 400;
    if (this._inNether() && tName === "piglin" && dist <= 8) this._faceThreat(target.position);
    // A close active Nether melee threat owns the next instant even if a
    // fortress/spawner approach already owns the pathfinder. Cancel that
    // move, hold the shield, and mark a short interrupt window; long phase
    // loops additionally yield through shouldYield once this lock exists.
    const split5BlazeOwnUntil =
      tName === "blaze" ? Math.max(bot._split5BlazeMeleeUntil || 0, bot._split5BlazeSafetyUntil || 0) : 0;
    const split5CooperativeBlaze = split5BlazeOwnUntil > now;
    const split5PassiveFarmBlaze = tName === "blaze" && !split5CooperativeBlaze && (bot._split5BlazeFarmUntil || 0) > now;
    const closeInterruptRange = tName === "blaze" ? 6 : 5;
    const targetDy = Math.abs(Number(target.position.y) - Number(bot.entity.position.y));
    const magmaFreshHurt = (target.id != null && bot?._lastMobHurt?.id === target.id && now - Number(bot?._lastMobHurt?.at || 0) < 5000) || now - Number(bot?._lastHurtAt || 0) < 1600;
    const magmaSkipInterrupt = tName === "magma_cube" && !magmaFreshHurt && !(dist <= 3.15 && targetDy <= 2.5);
    const witherNonContactNav = tName === "wither_skeleton" && !this._witherInContact(target, dist) && !this._witherFreshHurt(target, now) && !(dist <= 4.0 && Math.abs(Number(target.position.y) - Number(bot.entity.position.y)) <= 2.0 && this._botHasLos(target.position));
    if (this._inNether() && dist <= closeInterruptRange && /^(piglin|piglin_brute|wither_skeleton|blaze|hoglin|zoglin|magma_cube)$/.test(tName) && !witherNonContactNav && !magmaSkipInterrupt) {
      if (!split5CooperativeBlaze) {
        try {
          bot.pathfinder?.setGoal(null);
          bot.stopDigging?.();
          if (bot._phaseMove && bot._phaseMove !== "obsidian") bot._phaseMove = null;
          if (!this._defenseMoveActive(now)) bot.clearControlStates?.();
        } catch {
          /* interruption is best-effort */
        }
        bot._combatInterruptUntil = now + 1400;
        bot._combatInterruptTarget = tName;
      }
      if (tName === "blaze" && this._inNether()) {
        const liveContact = this._nonBlazeMeleeContact(4.0, 2.2, Date.now());
        if (!liveContact) this._faceThreat(target.position, "blaze");
        void this._startBlock();
      } else {
        void this._startBlock();
      }
    }
    const bossRange = isBossMobName(tName) ? 96 : this.cfg.maxDistance + 6;
    if (!Number.isFinite(dist) || dist > bossRange) {
      this._lockedId = null;
      if (!this._shieldMeleeHold()) this._stopBlock();
      return;
    }

    // split5 owns the melee cooldown/positioning for a blaze once its attack
    // loop is active. The passive farm ownership flag is weaker: while the
    // farm is only digging/repositioning, a blaze already inside reach gets
    // one plain defensive swing here instead of free contact hits until the
    // next farm decision. No chase or strafe — split5 still owns movement.
    if (split5BlazeOwnUntil > now || split5PassiveFarmBlaze) {
      if (this._hitWatchId === target.id) {
        this._hitWatchAt = now;
        this._hitWatchHits = this._stats.hits;
      }
      const liveContactBeforeEat = this._nonBlazeMeleeContact(4.0, 2.2, Date.now());
      if (!liveContactBeforeEat && this._blazeShieldThreat(target, dist)) this._faceThreat(target.position, "blaze");
      if (this._criticalBlazeEatWindow(hp, now)) {
        const ate = await this._tryEat(true, null, { covered: true });
        if (ate) {
          const liveContactAfterEat = this._nonBlazeMeleeContact(4.0, 2.2, Date.now());
          if (!liveContactAfterEat && this._blazeShieldThreat(target, dist)) this._faceThreat(target.position, "blaze");
          await this._startBlock();
          return;
        }
      }
      await this._startBlock();
      const passiveContactDefense =
        split5PassiveFarmBlaze && split5BlazeOwnUntil <= now && dist <= this.cfg.meleeDistance && hp > 12;
      if (passiveContactDefense) {
        bot._combatInterruptUntil = now + 1400;
        bot._combatInterruptTarget = tName;
        await this._meleeHit(target, { plain: true });
        await this._startBlock();
      }
      return;
    }

    // Basalt-delta magma-cube tactics (the -4,72,-8 death — the "escape"
    // swam a lava seep): at/above bridge height a corridor cell within 2m
    // gets stepped into and plugged; a pinned rim with no safe retreat is
    // held behind sneak+shield with swings only in the hop gap. Open
    // ground or a real way out falls through to the normal rules.
    if (
      tName === "magma_cube" &&
      this._inNether() &&
      bot.entity.position.y >= MAGMA_TACTIC_Y &&
      (await this._magmaCubeTactic(target, dist, hp, now))
    ) {
      return;
    }

    // Nether ledge rule (run 100458 — 22.9s of swings at a magma_cube
    // >3.2m out over the rim): on edge footing a magma cube or zombified
    // piglin past melee reach is shield work, not chase work — no goal, no
    // swing. Hold the rim behind sneak+shield; a hop into EDGE_HOLD_REACH
    // falls through to the normal melee path as plain self-defense, and
    // the 10s hit-watch still bans one that never closes. A phase move in
    // flight keeps its own controls — the walk off the rim IS the fix.
    if (EDGE_HOLD_MOBS.has(tName) && dist > EDGE_HOLD_REACH && this._inNether() && this._edgeNear()) {
      this._chaseGoal(null);
      if (!bot._phaseMove) {
        try {
          bot.clearControlStates();
        } catch {
          /* ignore */
        }
        this._sneakGuard();
      }
      void this._startBlock();
      return;
    }

    if (tName === "magma_cube" && this._inNether() && (hp <= 16 || dist > 3.15 || this._nearbyMagmaCount() > 1)) { // m2s1c: shield-hold + 5-6m dry backoff, never GoalFollow(2.2) into the cube
      this._faceThreat(target.position, tName); await this._startBlock();
      if (!this._magmaCubeBackOff(target) && !bot._phaseMove && !this._netherRetreatAway(target)) this._kiteAway(target);
      if (dist <= this.cfg.meleeDistance && this._shieldReady(now) && !this._eatLockActive(now)) await this._meleeHit(target, { plain: true });
      return;
    }

    if (dist <= this.cfg.engageDistance || isBossMobName(tName)) {
      this._engagedUntil = Math.max(this._engagedUntil, now + this.cfg.holdMsAfterHit);
    }
    // Cave-spider poison with no armor kills before a swing lands. Leave
    // before the 10s hit-watch spends the fight in the web (split4b, y=-10).
    if (tName === "cave_spider") {
      const armored =
        (bot.inventory?.items?.() || []).filter((i) =>
          /^(iron|diamond|netherite|golden)_(helmet|chestplate|leggings|boots)$/.test(i.name)
        ).length >= 2;
      if (!armored) {
        this._lockedId = null;
        if (dist < 16) {
          this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
          this._kiteAway(target);
        } else {
          this._engagedUntil = 0;
        }
        return;
      }
    }
    if (this._hitWatchId !== target.id) {
      this._hitWatchId = target.id;
      this._hitWatchAt = now;
      this._hitWatchHits = this._stats.hits;
    }
    if (!isBossMobName(tName) && now - this._hitWatchAt > 10000 && this._stats.hits === this._hitWatchHits && !(EXPLODER.has(tName) && dist <= 12)) {
      if (this._attackBanContactWanted(target, dist, now)) {
        this._hitWatchAt = now;
        this._hitWatchHits = this._stats.hits;
      } else {
        const shieldHold = this._shieldMeleeHold();
        if (split5BlazeOwnUntil > now - 1500 || shieldHold) {
          this._hitWatchAt = now;
          this._hitWatchHits = this._stats.hits;
          void this._startBlock();
          return;
        }
        bot._attackBan = bot._attackBan || new Map();
        if ((bot._attackBan.get(target.id) || 0) > now) {
          this._hitWatchId = null;
          this._hitWatchAt = now;
          this._hitWatchHits = this._stats.hits;
          if (this._lockedId === target.id) this._lockedId = null;
          this._engagedUntil = 0;
          return;
        }
        bot._attackBan.set(target.id, now + 60000);
        this._lockedId = null;
        this._engagedUntil = 0;
        // Overlapping 40ms ticks can already hold this same entity in a local
        // variable. Reset the watch synchronously BEFORE the wall/kite awaits so
        // those continuations see a fresh watch instead of logging the same ban
        // once per tick (run 151: 65 copies in 2.6s).
        this._hitWatchId = null;
        this._hitWatchAt = now;
        this._hitWatchHits = this._stats.hits;
        this.log(`[combat] 0 hits in 10s — ignore ${target.id} ${tName}`);
        await dropLosWall(bot, target.position).catch(() => false);
        this._kiteAway(target);
        return;
      }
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

    // m2j13: phantoms are never chased in the air; shield + counter only the dive.
    if (name === "phantom" && !isBossMobName(name)) {
      await this._phantomTactic(target, dist, now);
      return;
    }

    // Bare hands lose every trade — never engage unarmed, just create
    // distance (the respawn-camp death spiral lesson: punching a zombie
    // bare-handed is a guaranteed loss). Ranged plinks from ~30 though —
    // kiting only under 14m lets a skeleton shoot the working bot in the
    // back. Hold the lock while fleeing so phase steps yield to the flee.
    if (!this._isArmed() && !isBossMobName(name)) {
      this._lockedId = null;
      const kiteRange = RANGED.has(name) ? 30 : 14;
      if (dist < kiteRange) {
        this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
        this._kiteAway(target);
      } else {
        this._engagedUntil = 0;
      }
      return;
    }

    // Overmatched without iron+: a wooden-sword swing at a silverfish calls
    // more out of the stone than it removes, and a cave spider's poison
    // outlasts the fight. Kite to distance exactly like the unarmed case —
    // the win is leaving, not a fight the swarm can join.
    if (OVERMATCHED.has(name) && !this._wellArmed() && !isBossMobName(name)) {
      this._lockedId = null;
      const kiteRange = RANGED.has(name) ? 30 : 16;
      if (dist < kiteRange) {
        this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
        this._kiteAway(target);
      } else {
        this._engagedUntil = 0;
      }
      return;
    }

    // A silverfish/endermite PACK is a spawner feed, not a fight: the portal
    // room cage keeps hatching replacements, and every swing that fails to
    // one-shot calls more out of the infested stone. Even an iron kit loses
    // the attrition trade — retreat the corridor instead of meleeing a swarm.
    if ((name === "silverfish" || name === "endermite") && !isBossMobName(name)) {
      let pack = 0;
      for (const e of Object.values(bot.entities || {})) {
        if (!e?.position || e === bot.entity) continue;
        const en = this._mobName(e);
        if ((en === "silverfish" || en === "endermite") && e.position.distanceTo(bot.entity.position) < 12) pack += 1;
      }
      if (pack >= 4) {
        this._lockedId = null;
        if (dist < 16) {
          this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
          this._kiteAway(target);
        } else {
          this._engagedUntil = 0;
        }
        return;
      }
    }

    // Creeper: armed bots run the hit-and-back profile (strike 2.4-3.6m,
    // sprint out past 4.6m to reset the fuse, repeat). Bare hands still only
    // create distance.
    if (EXPLODER.has(name)) {
      // A farm or dig sets _phaseMove and used to keep walking into the hiss.
      if (dist < 7) {
        try {
          bot.pathfinder?.setGoal(null);
          if (bot._phaseMove !== "obsidian") bot._phaseMove = null;
        } catch {
          /* ignore */
        }
      }
      await this._creeperTactic(target, dist, now);
      return;
    }

    // Shield vs ranged / heavy melee. Ghast and skeleton within 12 raise the
    // off-hand shield and, under 10hp, are not pathed into.
    const heavyMelee = name === "vindicator" || name === "ravager" || name === "piglin_brute" || name === "enderman" || (this._inNether() && NETHER_SHIELD_MELEE.has(name));
    // iter203: an enderman hits from up to 6m (teleport + reach) — widen only
    // its shield radius; every other heavy melee body keeps the 4.5m gate.
    const heavyMeleeClose = name === "enderman" ? dist <= 6.0 : dist < 4.5;
    const ghastOrSkel = (name === "ghast" || name === "skeleton") && dist <= 12;
    if (ghastOrSkel && bot.inventory?.slots?.[45]?.name === "shield" && !this._eatLockActive() && !/water/.test(bot.heldItem?.name || "")) {
      try {
        const raised = activateShieldOnce(bot, true);
        if (raised) {
          this._blocking = true;
          this._stats.blocks += 1;
        } else if (bot._shieldUseActive === true && bot.usingHeldItem !== false) {
          this._blocking = true;
        }
      } catch {
        /* off-hand shield */
      }
    }
    if (ghastOrSkel && (bot.health ?? 20) < 10 && dist > this.cfg.meleeDistance) {
      try {
        if (!bot._phaseMove) bot.pathfinder?.setGoal(null);
      } catch {
        /* ignore */
      }
      return;
    }
    if (this._shouldBlock(target, dist) || ghastOrSkel || (heavyMelee && heavyMeleeClose && now - this._lastHitAt < 200)) {
      if (!this._blocking) void this._startBlock();
      if (dist > this.cfg.meleeDistance && name !== "ghast" && !this._holdAgainstWaterDrowned(target, name, dist)) {
        this._chaseGoal(new goals.GoalFollow(target, heavyMelee ? 2.4 : 2.0));
      }
      const inbound = this._incomingProjectile(24);
      const liveContact = this._nonBlazeMeleeContact(4.0, 2.2, Date.now());
      if (!liveContact && this._inNether() && (this._blazeShieldThreat(target, dist) || inbound)) this._faceThreat(this._blazeShieldThreat(target, dist) ? target.position : inbound.position, this._blazeShieldThreat(target, dist) ? "blaze" : "fireball");
    } else if (!(heavyMelee && dist <= this.cfg.meleeDistance) && !this._shieldMeleeHold()) {
      this._stopBlock();
    }

    // A ghast floats over the lava it baits you onto — a follow-goal
    // bridge-walks the lake it shoots from. Never chase: hold ground
    // (the shield check above already covers inbound fireballs) and
    // swing only if one swoops into reach.
    if (name === "ghast") {
      if (dist <= this.cfg.meleeDistance) void this._meleeHit(target);
      return;
    }

    // iter38 run-47/48/50: ALL THREE delta deaths were the same trade — a
    // magma_cube melee at y~41 whose knockback vector threw the bot into
    // the lava lake behind it. Never accept an open trade on a lava rim:
    // freeze forward motion, shield up, sidestep OFF the knockback line
    // (perpendicular — toward neither mob nor lava) when a safe cell
    // exists, and swing strictly in place. Kill-aura stays correct: the
    // swing is allowed, the CHASE across the rim is what is banned.
    if (this._inNether() && dist <= 6.5) {
      const rim = this._lavaBehindCell(target.position);
      if (rim) {
        this._engagedUntil = Math.max(this._engagedUntil, now + 1200);
        this._chaseGoal(null);
        try {
          bot.setControlState("forward", false);
          bot.setControlState("sprint", false);
          bot.setControlState("jump", false);
        } catch {
          /* controls gone */
        }
        void this._startBlock();
        if (!bot._phaseMove) this._sideStepOffRim(target.position);
        if (dist <= this.cfg.meleeDistance) void this._meleeHit(target, { plain: true });
        return;
      }
    }

    // Enderman: always hard-chase (teleports), water when in range, look only at feet
    if (name === "enderman") {
      this._engagedUntil = Math.max(this._engagedUntil, now + 15000);
      if (dist <= 5) void this._splashWaterNear(target);
      if (dist > this.cfg.meleeDistance) {
        this._chaseGoal(new goals.GoalNear(target.position.x, target.position.y, target.position.z, 1));
        if (!bot._phaseMove) {
          const edge = this._sneakGuard();
          bot.setControlState("sprint", !edge);
          bot.setControlState("forward", true);
          bot.setControlState("jump", !edge);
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

    if (this._holdAgainstWaterDrowned(target, name, dist)) {
      // Stay dry behind the block: its tridents are shield work, and a chase
      // into the lake is the drowning trap, not a kill.
      void this._startBlock();
      return;
    }

    if (dist > this.cfg.meleeDistance) {
      // m3a-aggro geo safety: never step into lava, the lake or a drop to close
      // on a mob. Hold the dry edge behind the shield and swing only inside
      // reach (<=3.2m); the chase waits for the mob to come back to dry land.
      if (!this._geoStepSafeToward(target)) {
        this._chaseGoal(null);
        try {
          bot.setControlState("forward", false);
          bot.setControlState("sprint", false);
        } catch {
          /* ignore */
        }
        this._faceThreat(target.position, name);
        await this._startBlock();
        if (dist <= 3.2) void this._meleeHit(target, { plain: true });
        return;
      }
      // ranged: close gap aggressively
      const range = RANGED.has(name) ? 1.8 : 2.2;
      this._chaseGoal(new goals.GoalFollow(target, range));
      if (!bot._phaseMove) bot.setControlState("sprint", !this._sneakGuard());
      return;
    }

    // Melee range. A phase-owned move in flight (migration/goto) keeps it:
    // clearing the goal to strafe in place aborts the escape leg every time
    // a mob wanders into reach — the migration through a kill field dies to
    // "goal superseded" one mob at a time. Outrunning a melee mob IS the
    // escape; we still swing back defensively without owning the position.
    if (!bot._phaseMove || packInfo?.packed) {
      try {
        bot.pathfinder.setGoal(null);
      } catch {
        /* ignore */
      }
      if (packInfo?.packed && bot._phaseMove) bot._phaseMove = null;
      if (this._dryStrafeSafe(target)) this._strafeAround(target);
    }
    if (this._blocking && bot.inventory?.slots?.[45]?.name === "shield" && !this._shieldReady(now) && !/_sword|_axe|trident/.test(bot.heldItem?.name || "")) {
      this._faceThreat(target.position, name);
      await this._startBlock();
      return;
    }
    void this._meleeHit(target);
  }
}
