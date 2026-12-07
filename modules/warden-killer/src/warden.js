/**
 * Варден 1.21.1: тело, мозг (активности WardenAi), гнев (AngerManagement), вибрации, бой.
 *
 * Мозг повторяет Brain.tick: forgetOutdatedMemories → сенсоры → запуск поведений активной активности →
 * тик запущенных поведений. Память с истечением — счётчики ttl, как ExpirableValue (стирается, когда ttl ≤ 0
 * в начале тика мозга). Приоритет активностей (WardenAi.updateActivity):
 *   EMERGE → DIG → ROAR → FIGHT → INVESTIGATE → SNIFF → IDLE.
 * Поведения с длительностью (Emerging 134, Digging 100, Roar 84, Sniffing 84, SonicBoom 60) работают до
 * тайм-аута независимо от смены активности, как в ванили (Brain.tickEachRunningBehavior).
 *
 * Хозяин (эпизод) даёт: tick, player (позиция, бокс, жив ли), lineOfSight, wardenMelee, wardenSonicBoom,
 * wardenDarkness, log.
 */
import { WARDEN, SONIC_BOOM, MOB_MELEE, closerThan } from "./mechanics.js";
import { Body } from "./body.js";
import { NavGraph } from "./nav.js";
import { VibrationListener } from "./vibrations.js";
import { boxesIntersect } from "./voxel.js";

export const ACTIVITIES = ["emerge", "dig", "roar", "fight", "investigate", "sniff", "idle"];
const ACTIVITY_MEMORY = { emerge: "IS_EMERGING", roar: "ROAR_TARGET", fight: "ATTACK_TARGET", investigate: "DISTURBANCE_LOCATION", sniff: "IS_SNIFFING" };

export class Warden {
  /**
   * @param {import("./voxel.js").World} world
   * @param {object} o {x, y, z, rng, id, triggered}
   */
  constructor(world, { x, y, z, rng, id = 0, triggered = true, difficulty = "normal" }) {
    this.world = world;
    this.body = new Body(world, { x, y, z, width: WARDEN.width, height: WARDEN.height, stepHeight: WARDEN.stepHeight });
    this.rng = rng;
    this.id = id;
    this.difficulty = difficulty;
    this.tickCount = 0;
    this.health = WARDEN.maxHealth;
    this.invulnerableTime = 0;
    this.lastHurt = 0;
    this.anger = 0;
    this.clientAnger = 0; // CLIENT_ANGER_LEVEL: синхронизируется раз в 20 тиков — это видит бот
    this.ttl = new Map();
    this.val = new Map();
    this.pose = "standing";
    this.activity = "idle";
    this.running = new Map(); // имя поведения → {end, start}
    this.idleWaitEnd = -1;
    this.listener = new VibrationListener();
    this.nav = new NavGraph(world, { height: 3, maxDrop: 3 });
    this.walk = null; // WALK_TARGET {x, y, z, speed, closeEnough, entity}
    this.path = null;
    this.pathIdx = 0;
    this.pathActive = false;
    this.lastTargetBlock = null;
    this.moveCooldown = 0;
    this.speedModifier = 0;
    this.sensorPhase = rng.int(0, 19);
    this.nearestAttackable = false;
    this.removed = false;
    this.dead = false;
    this.lastChargeTick = -1;
    this.lastHeardTick = -1;
    this.stats = { pathCalls: 0, pathExpanded: 0, booms: 0, boomHits: 0, melees: 0, roars: 0, sniffs: 0, vibrations: 0, angerGained: 0, hurtBy: 0 };
    this.setMem("DIG_COOLDOWN", WARDEN.digCooldown);
    if (triggered) {
      this.pose = "emerging";
      this.setMem("IS_EMERGING", WARDEN.emergeTicks);
      this.activity = "emerge";
    }
  }

  // ---------- память мозга ----------
  setMem(name, ttl = Infinity, value = true) {
    this.ttl.set(name, ttl);
    this.val.set(name, value);
  }

  has(name) {
    return this.ttl.has(name);
  }

  get(name) {
    return this.val.get(name);
  }

  erase(name) {
    this.ttl.delete(name);
    this.val.delete(name);
  }

  forget() {
    for (const [name, t] of this.ttl) {
      if (t <= 0) {
        this.ttl.delete(name);
        this.val.delete(name);
      } else if (t !== Infinity) this.ttl.set(name, t - 1);
    }
  }

  // ---------- геометрия ----------
  get x() {
    return this.body.x;
  }

  get y() {
    return this.body.y;
  }

  get z() {
    return this.body.z;
  }

  eyeY() {
    return this.body.y + WARDEN.eyeHeight;
  }

  box(out) {
    return this.body.box(out);
  }

  isDiggingOrEmerging() {
    return this.pose === "digging" || this.pose === "emerging";
  }

  isAngry() {
    return this.anger >= WARDEN.angerAngry;
  }

  canTarget(host) {
    return host.player.targetable();
  }

  hasTarget() {
    return this.has("ATTACK_TARGET");
  }

  /** Mob.getMaxFallDistance: без цели 3, с целью floor(max(0, hp − 0.33·max − (3 − сложность)·4) + 3). */
  maxFallDistance() {
    if (!this.hasTarget()) return 3;
    const dId = this.difficulty === "hard" ? 3 : this.difficulty === "normal" ? 2 : 1;
    let i = Math.trunc(this.health - WARDEN.maxHealth * 0.33) - (3 - dId) * 4;
    if (i < 0) i = 0;
    return Math.floor(i + 3);
  }

  /** Попадание в бокс ближнего удара (Mob.isWithinMeleeAttackRange). */
  inMeleeRange(host) {
    const b = this.body.box({});
    const r = MOB_MELEE.attackReach;
    const ab = { minX: b.minX - r, maxX: b.maxX + r, minY: b.minY, maxY: b.maxY, minZ: b.minZ - r, maxZ: b.maxZ + r };
    return boxesIntersect(ab, host.player.box());
  }

  /** NEAREST_VISIBLE_LIVING_ENTITIES: игрок в списке сенсора, ближе 16 и в прямой видимости глаза → глаза. */
  canSee(host) {
    if (!this.nearestAttackable) return false;
    const p = host.player;
    const dx = p.x - this.x;
    const dy = p.y - this.y;
    const dz = p.z - this.z;
    if (dx * dx + dy * dy + dz * dz > 256) return false;
    return host.lineOfSight(this.x, this.eyeY(), this.z, p.x, p.eyeY(), p.z);
  }

  // ---------- гнев ----------
  increaseAngerAt(host, amount, reason) {
    if (!this.canTarget(host)) return;
    if (this.has("DIG_COOLDOWN")) this.setMem("DIG_COOLDOWN", WARDEN.digCooldown); // WardenAi.setDigCooldown
    const before = this.anger;
    this.anger = Math.min(WARDEN.maxAnger, this.anger + amount);
    this.stats.angerGained += this.anger - before;
    host.logEvent?.({ type: "anger", amount, anger: this.anger, reason });
  }

  tickAnger(host) {
    if (this.anger > 1 && this.canTarget(host)) this.anger--;
    else this.anger = 0;
    this.clientAnger = this.anger;
  }

  setAttackTarget(host) {
    this.erase("ROAR_TARGET");
    this.setMem("ATTACK_TARGET");
    this.erase("CANT_REACH_WALK_TARGET_SINCE");
    this.setMem("SONIC_BOOM_COOLDOWN", WARDEN.boomCooldownOnTarget);
    host.logEvent?.({ type: "target" });
  }

  /**
   * WardenAi.setDisturbanceLocation: только если Варден ни на кого не зол (getEntityAngryAt пуст) и без цели атаки;
   * первым делом — setDigCooldown: любая принятая помеха откладывает закапывание на 1200 тиков.
   */
  setDisturbanceLocation(pos) {
    if (this.isAngry() || this.has("ATTACK_TARGET")) return;
    if (this.has("DIG_COOLDOWN")) this.setMem("DIG_COOLDOWN", WARDEN.digCooldown);
    this.setMem("SNIFF_COOLDOWN", 100);
    this.setMem("DISTURBANCE_LOCATION", WARDEN.disturbanceExpiry, pos);
    this.eraseWalk();
  }

  eraseWalk() {
    this.walk = null;
    this.pathActive = false;
    this.path = null;
  }

  // ---------- внешние воздействия ----------
  /** Вибрация достигла слушателя (Warden$VibrationUser.onReceiveVibration). */
  onReceiveVibration(v, host) {
    const e = v.event;
    this.stats.vibrations++;
    // broadcastEntityEvent(61): клиент видит щелчок щупалец — бот знает, что вибрация принята
    this.lastHeardTick = host.tick;
    host.logEvent?.({ type: "vibration", event: e.type, distance: v.distance });
    let pos = [Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)];
    const p = host.player;
    if (e.projectileOwner === "player") {
      const dx = p.x - this.x;
      const dy = p.y - this.y;
      const dz = p.z - this.z;
      if (dx * dx + dy * dy + dz * dz < WARDEN.projectileAngerDistance * WARDEN.projectileAngerDistance) {
        if (this.has("RECENT_PROJECTILE")) {
          if (this.canTarget(host)) pos = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)];
          this.increaseAngerAt(host, WARDEN.defaultAnger, "projectile-repeat");
        } else {
          this.increaseAngerAt(host, WARDEN.projectileAnger, "projectile");
        }
      }
      this.setMem("RECENT_PROJECTILE", WARDEN.recentProjectileTicks);
    } else if (e.source === "player") {
      this.increaseAngerAt(host, WARDEN.defaultAnger, e.type);
    }
    if (!this.isAngry()) {
      const active = this.anger > 0 ? "player" : null;
      if (e.projectileOwner || active === null || active === e.source) this.setDisturbanceLocation(pos);
    }
  }

  /**
   * Урон по Вардену (LivingEntity.hurt + Warden.hurt). direct — ближний удар (causing == direct).
   * Возвращает {hurt, dealt}.
   */
  hurt(host, amount, { direct = false } = {}) {
    if (this.dead || this.removed) return { hurt: false, dealt: 0 };
    if (this.isDiggingOrEmerging()) return { hurt: false, dealt: 0, invulnerable: true };
    let dealt = 0;
    let hurt = true;
    if (this.invulnerableTime > 10) {
      if (amount <= this.lastHurt) hurt = false;
      else {
        dealt = amount - this.lastHurt;
        this.lastHurt = amount;
      }
    } else {
      this.lastHurt = amount;
      this.invulnerableTime = 20;
      dealt = amount;
    }
    if (dealt > 0) {
      this.health -= dealt;
      if (this.health <= 0) {
        this.health = 0;
        this.dead = true;
      }
    }
    this.stats.hurtBy++;
    // Warden.hurt: гнев добавляется независимо от исхода super.hurt
    this.increaseAngerAt(host, WARDEN.angerAngry + WARDEN.onHurtAngerBoost, "hurt");
    if (!this.has("ATTACK_TARGET")) {
      const p = host.player;
      const dx = p.x - this.x;
      const dy = p.y - this.y;
      const dz = p.z - this.z;
      const close = dx * dx + dy * dy + dz * dz < WARDEN.directHitTargetRange * WARDEN.directHitTargetRange;
      if (direct || close) this.setAttackTarget(host);
    }
    return { hurt, dealt };
  }

  // ---------- такт ----------
  tick(host) {
    if (this.dead || this.removed) return;
    this.tickCount++;
    if (this.invulnerableTime > 0) this.invulnerableTime--;
    const v = this.listener.tick(host.tick, true);
    if (v) this.onReceiveVibration(v, host);
    this.forget();
    this.sense(host);
    this.runBrain(host);
    if ((this.tickCount + this.id) % WARDEN.darknessInterval === 0) host.wardenDarkness?.(this);
    if (this.tickCount % WARDEN.angerTickDelay === 0) this.tickAnger(host);
    this.updateActivity(host);
    this.navigate(host);
  }

  /** WardenEntitySensor (раз в 20 тиков): NEAREST_ATTACKABLE — игрок в боксе ±24 без проверки видимости. */
  sense(host) {
    if ((this.tickCount + this.sensorPhase) % 20 !== 0) return;
    const p = host.player;
    const r = WARDEN.sensorRadius;
    const hw = WARDEN.width / 2 + 0.3;
    const ok =
      p.targetable() &&
      Math.abs(p.x - this.x) < r + hw &&
      Math.abs(p.z - this.z) < r + hw &&
      p.y < this.y + WARDEN.height + r &&
      p.y + 1.8 > this.y - r;
    this.nearestAttackable = ok;
    if (ok) this.setMem("NEAREST_ATTACKABLE");
    else this.erase("NEAREST_ATTACKABLE");
  }

  startBehavior(name, duration, host) {
    const T = host.tick;
    this.running.set(name, { start: T, end: T + duration });
    switch (name) {
      case "emerging":
        this.pose = "emerging";
        break;
      case "digging":
        if (this.body.onGround) {
          this.pose = "digging";
          host.logEvent?.({ type: "dig" });
        } else this.running.delete(name);
        break;
      case "roar":
        this.setMem("ROAR_SOUND_DELAY", 25);
        this.eraseWalk();
        this.pose = "roaring";
        this.stats.roars++;
        host.logEvent?.({ type: "roar" });
        this.increaseAngerAt(host, WARDEN.roarAngerIncrease, "roar");
        break;
      case "sniffing":
        this.stats.sniffs++;
        host.logEvent?.({ type: "sniff" });
        break;
      case "sonicBoom":
        this.setMem("ATTACK_COOLING_DOWN", SONIC_BOOM.durationTicks);
        this.setMem("SONIC_BOOM_SOUND_DELAY", SONIC_BOOM.damageTick);
        this.lastChargeTick = T;
        this.stats.booms++;
        host.logEvent?.({ type: "charge" });
        break;
      default:
        break;
    }
  }

  stopBehavior(name, host) {
    this.running.delete(name);
    switch (name) {
      case "emerging":
        if (this.pose === "emerging") this.pose = "standing";
        host.logEvent?.({ type: "emerged" });
        break;
      case "digging":
        if (this.pose === "digging") {
          this.removed = true;
          host.logEvent?.({ type: "dug" });
        }
        break;
      case "roar":
        if (this.pose === "roaring") this.pose = "standing";
        if (this.has("ROAR_TARGET")) this.setAttackTarget(host);
        this.erase("ROAR_TARGET");
        break;
      case "sniffing": {
        if (this.pose === "sniffing") this.pose = "standing";
        this.erase("IS_SNIFFING");
        if (this.has("NEAREST_ATTACKABLE") && this.canTarget(host)) {
          const p = host.player;
          if (closerThan(this.x, this.y, this.z, p.x, p.y, p.z, WARDEN.sniffRangeXZ, WARDEN.sniffRangeY)) this.increaseAngerAt(host, WARDEN.defaultAnger, "sniff");
          if (!this.has("DISTURBANCE_LOCATION")) this.setDisturbanceLocation([Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)]);
        }
        break;
      }
      case "sonicBoom":
        this.setMem("SONIC_BOOM_COOLDOWN", SONIC_BOOM.cooldown);
        break;
      default:
        break;
    }
  }

  canStillUse(name, host) {
    if (name === "roar") return this.has("ROAR_TARGET") && this.canTarget(host);
    if (name === "digging") return !this.removed;
    return true;
  }

  tickBehavior(name, host) {
    if (name !== "sonicBoom") return;
    if (this.has("SONIC_BOOM_SOUND_DELAY") || this.has("SONIC_BOOM_SOUND_COOLDOWN")) return;
    this.setMem("SONIC_BOOM_SOUND_COOLDOWN", SONIC_BOOM.durationTicks - SONIC_BOOM.damageTick);
    const p = host.player;
    if (this.has("ATTACK_TARGET") && this.canTarget(host) && closerThan(this.x, this.y, this.z, p.x, p.y, p.z, SONIC_BOOM.rangeXZ, SONIC_BOOM.rangeY)) {
      const cy = this.y + WARDEN.chestHeight;
      let dx = p.x - this.x;
      let dy = p.eyeY() - cy;
      let dz = p.z - this.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      dx /= l;
      dy /= l;
      dz /= l;
      this.stats.boomHits++;
      host.wardenSonicBoom(this, dx, dy, dz);
    } else host.logEvent?.({ type: "boom-miss" });
  }

  runBrain(host) {
    const T = host.tick;
    // запуск поведений активной активности
    switch (this.activity) {
      case "emerge":
        if (!this.running.has("emerging") && this.has("IS_EMERGING") && !this.walk) this.startBehavior("emerging", WARDEN.emergeTicks, host);
        break;
      case "dig":
        if (!this.running.has("digging") && !this.has("ATTACK_TARGET") && !this.walk && !this.removed) this.startBehavior("digging", WARDEN.digTicks, host);
        break;
      case "roar":
        if (!this.running.has("roar") && this.has("ROAR_TARGET") && !this.has("ATTACK_TARGET")) this.startBehavior("roar", WARDEN.roarTicks, host);
        break;
      case "fight":
        this.fightBehaviors(host);
        break;
      case "investigate":
        this.setRoarTarget(host);
        this.goToDisturbance(host);
        break;
      case "sniff":
        this.setRoarTarget(host);
        if (!this.running.has("sniffing") && this.has("IS_SNIFFING") && !this.has("ATTACK_TARGET") && !this.walk) this.startBehavior("sniffing", WARDEN.sniffTicks, host);
        break;
      case "idle":
      default:
        this.setRoarTarget(host);
        this.tryToSniff(host);
        this.idleRunOne(host);
        break;
    }
    // тик запущенных поведений (Behavior.tickOrStop)
    for (const [name, b] of [...this.running]) {
      if (T > b.end || !this.canStillUse(name, host)) this.stopBehavior(name, host);
      else this.tickBehavior(name, host);
    }
  }

  setRoarTarget(host) {
    if (this.has("ROAR_TARGET") || this.has("ATTACK_TARGET")) return;
    if (this.isAngry() && this.canTarget(host)) {
      this.setMem("ROAR_TARGET");
      this.erase("CANT_REACH_WALK_TARGET_SINCE");
    }
  }

  tryToSniff(host) {
    if (this.has("SNIFF_COOLDOWN") || !this.has("NEAREST_ATTACKABLE") || this.has("DISTURBANCE_LOCATION")) return;
    this.setMem("IS_SNIFFING");
    this.setMem("SNIFF_COOLDOWN", this.rng.int(WARDEN.sniffCooldownMin, WARDEN.sniffCooldownMax));
    this.eraseWalk();
    this.pose = "sniffing";
    this.idleWaitEnd = -1;
    void host;
  }

  /** RunOne(RandomStroll(0.5) ×2, DoNothing(30, 60) ×1), только без IS_SNIFFING. */
  idleRunOne(host) {
    if (this.has("IS_SNIFFING")) return;
    const T = host.tick;
    if (T <= this.idleWaitEnd) return;
    const order = this.rng.int(0, 2) < 2 ? ["stroll", "wait"] : ["wait", "stroll"];
    for (const what of order) {
      if (what === "stroll") {
        if (this.walk) continue;
        const pos = this.randomLandPos();
        if (!pos) continue;
        this.walk = { x: pos[0], y: pos[1], z: pos[2], speed: WARDEN.speedIdle, closeEnough: 0, entity: false };
        return;
      }
      this.idleWaitEnd = T + this.rng.int(WARDEN.idleWaitMin, WARDEN.idleWaitMax);
      return;
    }
  }

  /** LandRandomPos.getPos(mob, 10, 7): до 10 попыток случайного сдвига, опускание на опору. */
  randomLandPos() {
    const h = WARDEN.strollRadiusXZ;
    const v = WARDEN.strollRadiusY;
    const bx = Math.floor(this.x);
    const by = Math.floor(this.y + 1e-6);
    const bz = Math.floor(this.z);
    for (let k = 0; k < 10; k++) {
      const x = bx + this.rng.int(-h, h);
      const y = by + this.rng.int(-v, v);
      const z = bz + this.rng.int(-h, h);
      if (!this.world.inBounds(x, Math.max(0, y), z)) continue;
      // RandomPos.moveUpOutOfSolid: вверх, пока твёрдо, но не выше границы мира (за ней get() — бедрок)
      let yy = Math.min(y, this.world.sy - 1);
      while (yy < this.world.sy && this.world.solid(x, yy, z)) yy++;
      if (yy >= this.world.sy) continue;
      const node = this.nav.nodeAt(x + 0.5, yy, z + 0.5);
      if (node >= 0) return this.nav.coords(node, [0, 0, 0]);
    }
    return null;
  }

  goToDisturbance(host) {
    if (this.walk || !this.has("DISTURBANCE_LOCATION")) return;
    const d = this.get("DISTURBANCE_LOCATION");
    const bx = Math.floor(this.x);
    const by = Math.floor(this.y + 1e-6);
    const bz = Math.floor(this.z);
    const dd = (d[0] - bx) ** 2 + (d[1] - by) ** 2 + (d[2] - bz) ** 2;
    if (dd < 4) return; // Vec3i.closerThan(pos, 2)
    // GoToTargetLocation.getNearbyPos: ±1 по x и z
    const x = d[0] + this.rng.int(-1, 1);
    const z = d[2] + this.rng.int(-1, 1);
    this.walk = { x, y: d[1], z, speed: WARDEN.speedInvestigate, closeEnough: 2, entity: false };
    void host;
  }

  fightBehaviors(host) {
    // DIG_COOLDOWN_SETTER
    if (this.has("DIG_COOLDOWN")) this.setMem("DIG_COOLDOWN", WARDEN.digCooldown);
    // StopAttackingIfTargetInvalid
    if (!this.has("ATTACK_TARGET")) return;
    if (!this.isAngry() || !this.canTarget(host)) {
      this.erase("ATTACK_TARGET");
      if (!this.canTarget(host)) this.anger = 0;
      if (this.has("DIG_COOLDOWN")) this.setMem("DIG_COOLDOWN", WARDEN.digCooldown);
      host.logEvent?.({ type: "target-lost" });
      return;
    }
    // SetWalkTargetFromAttackTargetIfTargetOutOfReach(1.2)
    const see = this.canSee(host);
    const melee = this.inMeleeRange(host);
    if (see && melee) this.eraseWalk();
    else {
      const p = host.player;
      if (!this.walk || !this.walk.entity) this.walk = { x: 0, y: 0, z: 0, speed: WARDEN.speedFight, closeEnough: 0, entity: true };
      this.walk.x = Math.floor(p.x);
      this.walk.y = Math.floor(p.y + 1e-6);
      this.walk.z = Math.floor(p.z);
      this.walk.speed = WARDEN.speedFight;
    }
    // SonicBoom
    if (!this.running.has("sonicBoom") && !this.has("SONIC_BOOM_COOLDOWN")) {
      const p = host.player;
      if (closerThan(this.x, this.y, this.z, p.x, p.y, p.z, SONIC_BOOM.rangeXZ, SONIC_BOOM.rangeY)) this.startBehavior("sonicBoom", SONIC_BOOM.durationTicks, host);
    }
    // MeleeAttack(18)
    if (!this.has("ATTACK_COOLING_DOWN") && melee && see) {
      this.setMem("SONIC_BOOM_COOLDOWN", SONIC_BOOM.meleeResetCooldown);
      this.stats.melees++;
      host.wardenMelee(this);
      this.setMem("ATTACK_COOLING_DOWN", WARDEN.meleeCooldown);
    }
  }

  updateActivity(host) {
    let next;
    if (this.has("IS_EMERGING")) next = "emerge";
    else if (!this.has("ROAR_TARGET") && !this.has("DIG_COOLDOWN")) next = "dig";
    else if (this.has("ROAR_TARGET")) next = "roar";
    else if (this.has("ATTACK_TARGET")) next = "fight";
    else if (this.has("DISTURBANCE_LOCATION")) next = "investigate";
    else if (this.has("IS_SNIFFING")) next = "sniff";
    else next = "idle";
    if (next !== this.activity) {
      const m = ACTIVITY_MEMORY[this.activity];
      if (m) this.erase(m);
      host.logEvent?.({ type: "activity", from: this.activity, to: next });
      this.activity = next;
    }
  }

  // ---------- движение: MoveToTargetSink + PathNavigation + MoveControl ----------
  walkTargetBlock() {
    return [this.walk.x, this.walk.y, this.walk.z];
  }

  reachedWalk() {
    const t = this.walkTargetBlock();
    const d = Math.abs(t[0] - Math.floor(this.x)) + Math.abs(t[1] - Math.floor(this.y + 1e-6)) + Math.abs(t[2] - Math.floor(this.z));
    return d <= this.walk.closeEnough;
  }

  computePath() {
    const start = this.nav.nodeAt(this.x, this.y, this.z);
    if (start < 0) return false;
    const t = this.walkTargetBlock();
    const w = this.world;
    const goal = w.inBounds(t[0], t[1], t[2]) ? w.idx(t[0], t[1], t[2]) : -1;
    this.nav.maxDrop = this.maxFallDistance();
    const r = this.nav.path(start, goal, {
      target: [t[0] + 0.5, t[1], t[2] + 0.5],
      maxNodes: WARDEN.maxVisitedNodes,
      maxRange: WARDEN.followRange,
      hWeight: 1.5,
    });
    this.stats.pathCalls++;
    this.stats.pathExpanded += r.expanded;
    this.path = r.path;
    this.pathIdx = r.path.length > 1 ? 1 : r.path.length;
    this.speedModifier = this.walk.speed;
    this.lastTargetBlock = t;
    if (!r.reached && !this.has("CANT_REACH_WALK_TARGET_SINCE")) this.setMem("CANT_REACH_WALK_TARGET_SINCE");
    if (r.reached) this.erase("CANT_REACH_WALK_TARGET_SINCE");
    return true;
  }

  navDone() {
    return !this.path || this.pathIdx >= this.path.length;
  }

  navigate(host) {
    void host;
    if (this.walk) {
      if (!this.pathActive) {
        if (this.moveCooldown > 0) this.moveCooldown--;
        else if (this.reachedWalk()) {
          this.walk = null;
          this.erase("CANT_REACH_WALK_TARGET_SINCE");
        } else if (this.computePath() && !this.navDone()) this.pathActive = true;
        else this.walk = null;
      } else {
        if (this.navDone() || this.reachedWalk()) {
          this.eraseWalk();
        } else {
          const t = this.walkTargetBlock();
          const l = this.lastTargetBlock;
          const d2 = (t[0] - l[0]) ** 2 + (t[1] - l[1]) ** 2 + (t[2] - l[2]) ** 2;
          if (d2 > WARDEN.repathDistanceSq) this.computePath();
        }
      }
    } else {
      this.pathActive = false;
      this.path = null;
    }
    // PathNavigation.followThePath + MoveControl
    let dirX = 0;
    let dirZ = 0;
    let jump = false;
    let speed = 0;
    if (this.pathActive && this.path && this.pathIdx < this.path.length && !this.isDiggingOrEmerging() && this.pose !== "roaring") {
      const c = this.nav.coords(this.path[this.pathIdx], [0, 0, 0]);
      const md = WARDEN.width / 2; // maxDistanceToWaypoint: ширина > 0.75 → ширина / 2
      if (Math.abs(this.x - (c[0] + 0.5)) < md && Math.abs(this.z - (c[2] + 0.5)) < md && Math.abs(this.y - c[1]) < 1) {
        this.pathIdx++;
      }
      if (this.pathIdx < this.path.length) {
        const n = this.nav.coords(this.path[this.pathIdx], [0, 0, 0]);
        const dx = n[0] + 0.5 - this.x;
        const dz = n[2] + 0.5 - this.z;
        const dy = n[1] - this.y;
        if (dx * dx + dz * dz + dy * dy >= 2.5e-7) {
          dirX = dx;
          dirZ = dz;
          speed = this.speedModifier * WARDEN.movementSpeed;
          if (dy > WARDEN.stepHeight && dx * dx + dz * dz < Math.max(1, WARDEN.width)) jump = true;
        }
      }
    }
    this.body.tickMob({ dirX, dirZ, speed, jump });
  }

  /** То, что видит бот: позиция, скорость, поза, уровень гнева клиента, здоровье, момент заряда Sonic Boom. */
  observe() {
    return {
      x: this.x,
      y: this.y,
      z: this.z,
      vx: this.body.vx,
      vy: this.body.vy,
      vz: this.body.vz,
      pose: this.pose,
      anger: this.clientAnger,
      health: this.health,
      chargeTick: this.lastChargeTick,
      heardTick: this.lastHeardTick,
      alive: !this.dead && !this.removed,
    };
  }
}
