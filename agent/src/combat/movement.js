// m2r-core-3a: movement methods installed on CombatReflex.prototype (acyclic leaf).
import { Vec3 } from "vec3";
import { isHostileMobName } from "../world.js";
import { columnScan, hasLosTo, hotBlockName } from "../insurance.js";
import { equipBestWeapon, equipBestShield, pickBestFood } from "../actions.js";
import { isBossMobName } from "../boss-combat.js";
import { isTouchingFire } from "../fire-utils.js";
import { goals, NEVER_ATTACK, SWEEP_RANGE_UNDERGROUND, SWEEP_RANGE_SURFACE, PHANTOM_DIVE_DIST, PHANTOM_CIRCLING_DIST, PHANTOM_DIVE_DY, PHANTOM_COUNTER_RANGE, PHANTOM_HOLD_MAX_MS, CREEPER_STRIKE_MIN, CREEPER_BACKOFF_DIST, SWEEP_IGNORE, MAGMA_WALL, NETHER_MELEE_THREATS, PACK_MELEE_SKIP, NETHER_WALL_ORDER } from "./common.js";

export function installMovement(proto) {
  Object.assign(proto, {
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
  },
  _inNether() {
    return /nether/i.test(String(this.bot?.game?.dimension || ""));
  },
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
  },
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
  },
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
  },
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
  },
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
  },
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
  },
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
  },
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
  },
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
  },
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
  },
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
  },
  _closeVisibleBlaze(maxDistance = 3.4) {
    const blaze = this._closestBlaze(maxDistance);
    if (!blaze?.position) return null;
    try {
      return hasLosTo(this.bot, blaze.position) ? blaze : null;
    } catch {
      return null;
    }
  },
  _criticalBlazeEatWindow(hp, now = Date.now()) {
    const bot = this.bot;
    if (!this._inNether() || hp > 14 || Number(bot.food ?? 20) >= 20 || !pickBestFood(bot)) return false;
    if (this._closeMeleeThreats(8).length) return false;
    if (this._incomingProjectile(12)) return false;
    const hurtAt = Math.max(Number(this._lastHurtAt || 0), Number(bot?._lastHurtAt || 0));
    const quiet = !hurtAt || now - hurtAt >= 1200;
    if (this._blazeLosPressure(16) && !quiet) return false;
    return true;
  },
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
  },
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
  },
  _surfacePacked(radius = 7) { return this._surfacePackInfo(radius).packed; },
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
  },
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
  },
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
  },
  _netherRetreatAway(threat) {
    const pos = threat?.position || threat || null;
    if (!pos) return false;
    const me = this.bot?.entity?.position;
    const name = threat?.position ? this._mobName(threat) : "";
    const d = me ? pos.distanceTo(me) : Infinity;
    if ((NETHER_MELEE_THREATS.has(name) || name === "blaze") && d <= 8) return this._netherFrontStepAway(pos);
    return this._netherStepAway(pos);
  },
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
  },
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
  },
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
  },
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
  },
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
  },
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
  },
  // Duck into the corridor cell and plug its mouth toward the cube with
  // a 2-block MAGMA_WALL wall — then the tick hands back to normal
  // pathing behind the plug (_cubeCoverUntil keeps the tactic from
  // re-stepping every 40ms while it wears).
  _mostWornStonePick() {
    let best = null, bestLeft = Infinity;
    const leftOf = (i) => i?.name === "stone_pickaxe" ? (Number(i.maxDurability || 0) || 131) - Number(i.durabilityUsed ?? i.used ?? i?.nbt?.value?.Damage?.value ?? 0) : 0;
    for (const i of this.bot?.inventory?.items?.() || []) { const left = leftOf(i); if (left > 0 && left < bestLeft) { best = i; bestLeft = left; } }
    return best;
  },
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
  },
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
  },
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
  },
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
  },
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
  },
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
  },
  _weaponChargeMs() {
    const held = this.bot?.heldItem?.name || "";
    if (/_sword$/.test(held)) return 625;
    if (/^(wooden|stone)_axe$/.test(held)) return 1250;
    if (/^iron_axe$/.test(held)) return 1112;
    if (/^(golden|diamond|netherite)_axe$/.test(held)) return 1000;
    return 0;
  },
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
  },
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
  },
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
  },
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
  },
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
  },
  _phantomDiveWindow(entity, me = this.bot?.entity?.position) {
    if (!entity?.position || !me) return false;
    const track = this._phantomTrack?.get(entity.id);
    if (track) return track.diving === true;
    const dy = Number(entity.position.y) - Number(me.y);
    const d = Number(entity.position.distanceTo(me));
    return Number.isFinite(d) && d <= PHANTOM_DIVE_DIST && (Number(entity.velocity?.y ?? 0) < -0.10 || (d <= PHANTOM_CIRCLING_DIST && dy <= PHANTOM_DIVE_DY));
  },
  _divingPhantom() {
    const bot = this.bot, me = bot?.entity?.position;
    if (!me) return null;
    for (const e of Object.values(bot.entities || {})) {
      if (e?.position && e !== bot.entity && e.isValid !== false && this._mobName(e) === "phantom" && this._phantomDiveWindow(e, me)) return e;
    }
    return null;
  },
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
  },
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
  },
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
  },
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
  },
  _blazeSwarmPinActive() {
    return this._blazeSwarmPinInfo().active === true;
  },
  async _swarmPinPostAwaitVeto() {
    const pin = this._blazeSwarmPinInfo();
    if (!pin.active) return null;
    await this._startBlock();
    return pin;
  }
  });
}
