// m2r-core-3a: shared constants/helpers for the CombatReflex combat submodules.
import pkgPathfinder from "mineflayer-pathfinder";

export const { goals } = pkgPathfinder;
export const applyChaseMovements = (pf, mv) => { if (typeof pf?.setMovements === "function") pf.setMovements(mv); else pf.movements = mv; };

export const DEFAULTS = {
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
export const NEVER_ATTACK = new Set([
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
export const OVERMATCHED = new Set(["enderman", "ravager", "vindicator", "evoker", "piglin_brute", "elder_guardian", "pillager", "silverfish", "endermite", "cave_spider", "phantom"]);

/** Higher = kill first */
export const THREAT_WEIGHT = {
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

export const RANGED = new Set([
  "skeleton",
  "stray",
  "bogged",
  "pillager",
  "blaze",
  "ghast",
  "witch",
  "piglin",
]);

export const EXPLODER = new Set(["creeper"]);

// m3a-aggro: zero-tolerance perimeter sweep. A hostile body is acquired and
// cleared before it lands the first hit — underground the sweep reaches 11m,
// on the open surface (lake shore, lava reconnaissance) 15m. Neutrals stay off
// the list: looking at an enderman is the aggro trigger, and a zombified piglin
// is a pack, not prey.
export const SWEEP_RANGE_UNDERGROUND = 11;
export const SWEEP_RANGE_SURFACE = 15;
export const SWEEP_MIN_HP = 8;
export const PHANTOM_DIVE_DIST = 14;
export const PHANTOM_CIRCLING_DIST = 7.5;
export const PHANTOM_DIVE_DY = 4.5;
export const PHANTOM_COUNTER_RANGE = 4.5;
export const PHANTOM_HOLD_MAX_MS = 2200;
export const CREEPER_STRIKE_MIN = 2.4;
export const CREEPER_STRIKE_MAX = 3.6;
export const CREEPER_BACKOFF_DIST = 4.6;
export const SWEEP_IGNORE = new Set([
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
export const TRIDENT_REACT_RANGE = 16;
export const TRIDENT_HOLD_RANGE = 18;
export const TRIDENT_MARK_MS = 20000;

/** Nether ledge rule (run 100458: 22.9s swinging at a magma_cube >3.2m out
 * over a rim): on an edge these are shield work only past melee reach — a
 * chase walks the rim and the swing can't land. */
export const EDGE_HOLD_REACH = 3.2;
export const EDGE_HOLD_MOBS = new Set(["magma_cube", "zombified_piglin"]);

// Basalt-delta magma-cube cover (the -4,72,-8 death — the "escape" swam
// a lava seep): the fight is a plugged doorway or a held rim at ANY nether
// height, never a chase across the edge. Wall spend order — the blast-firm
// trio (nether-fortress's BLAST_FIRM isn't exported, so the list is
// duplicated here).
export const MAGMA_TACTIC_Y = 0;
export const MAGMA_WALL = ["cobbled_deepslate", "basalt", "blackstone"];
export const NETHER_MELEE_THREATS = new Set(["piglin", "piglin_brute", "wither_skeleton", "hoglin", "zoglin", "magma_cube", "skeleton"]);
export const PACK_MELEE_SKIP = new Set(["creeper", "charged_creeper", "phantom", "ghast", "blaze", "skeleton", "stray", "bogged", "witch", "pillager", "evoker", "vex", "shulker", "guardian", "elder_guardian", "enderman"]);
export const NETHER_SHIELD_MELEE = new Set(["piglin_brute", "wither_skeleton", "hoglin", "zoglin", "magma_cube"]);
export const NON_BLAZE_CONTACT_MELEE = new Set(["wither_skeleton", "piglin_brute", "hoglin", "zoglin", "magma_cube"]);
export const ATTACK_BAN_CONTACT_MELEE = new Set([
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
export const NETHER_WALL_ORDER = ["cobbled_deepslate", "basalt", "blackstone", "cobblestone", "netherrack", "nether_bricks", "red_nether_bricks"];
export const AGGRO_PIGLIN_CONTACT_D = 4.5;
export const AGGRO_PIGLIN_CLEAR_D = 6.5;
export const AGGRO_PIGLIN_IDLE_MS = 12000;
