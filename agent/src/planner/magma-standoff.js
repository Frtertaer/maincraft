const CLOSE_GUARD_DIST = 3.6;
const STANDOFF_MS = 8000;
const HURT_RESET_MS = 4000;
const MIN_SAFE_HP = 12;
const BOT_ANCHOR_DRIFT = 3.5;
const CUBE_CLOSE_DELTA = 0.75;
const PRUNE_MS = 15000;
const SIGHT_DIST = 8.5;
const CLOSE_LOS_DIST = 2.2;

export function isLiveMagmaCube(bot, e) {
  return !!e?.position
    && e !== bot?.entity
    && e.isValid !== false
    && !e.dead
    && Number(e.health ?? e.hp ?? 20) > 0
    && String(e.name ?? e.mobType ?? "").toLowerCase() === "magma_cube";
}

// Conservative two-ray 3D LOS: occlusion only when a confirmed full block
// stops BOTH rays (one clean ray keeps the cube visible). Missing blockAt
// (test mocks / unloaded chunks) and close contact never hide a threat.
export function hasMagmaLineOfSight(bot, me, e) {
  if (!me || !e?.position || typeof bot?.blockAt !== "function") return true;
  const mx = Number(me.x), my = Number(me.y), mz = Number(me.z);
  const ex = Number(e.position.x), ey = Number(e.position.y), ez = Number(e.position.z);
  if (![mx, my, mz, ex, ey, ez].every(Number.isFinite)) return true;
  if (Math.hypot(ex - mx, ey - my, ez - mz) <= CLOSE_LOS_DIST) return true;
  const from = { x: mx, y: my + 1.5, z: mz };
  const floorY = Math.floor(my);
  const Vec = typeof me.floored === "function" && typeof me.constructor === "function" ? me.constructor : null;
  const rayBlocked = (tx, ty, tz) => {
    const dx = tx - from.x, dy = ty - from.y, dz = tz - from.z;
    const len = Math.hypot(dx, dy, dz);
    if (len <= 0.7) return false;
    for (let t = 0.35; t <= len - 0.35; t += 0.5) {
      const k = t / len, x = from.x + dx * k, y = from.y + dy * k, z = from.z + dz * k;
      if (Math.floor(y) < floorY) continue;
      let b = null;
      try { b = bot.blockAt(Vec ? new Vec(x, y, z) : { x, y, z }); } catch { b = null; }
      if (b && b.boundingBox === "block") return true;
    }
    return false;
  };
  return !(rayBlocked(ex, ey + 0.5, ez) && rayBlocked(ex, ey + 1.0, ez));
}

export function isMagmaStandoffIgnored(bot, e, { me, hp, lastHurtAt, now = Date.now() } = {}) {
  if (!bot || !isLiveMagmaCube(bot, e)) return false;
  const p = me || bot.entity?.position;
  if (!p) return false;
  const ex = Number(e.position.x), ey = Number(e.position.y), ez = Number(e.position.z);
  const px = Number(p.x), py = Number(p.y), pz = Number(p.z);
  if (![ex, ey, ez, px, py, pz].every(Number.isFinite)) return false;
  const curHp = Number(hp ?? bot.health ?? 20);
  const hurtAt = Number(lastHurtAt ?? bot._combatReflex?._lastHurtAt ?? bot._combatReflexInstance?._lastHurtAt ?? bot._lastHurtAt ?? bot._magmaStandoffHurtAt ?? 0);
  if (!(bot._magmaStandoff instanceof Map)) bot._magmaStandoff = new Map();
  const store = bot._magmaStandoff;
  if ((curHp > 0 && curHp <= MIN_SAFE_HP) || (hurtAt > 0 && now - hurtAt <= HURT_RESET_MS)) {
    store.clear();
    return false;
  }
  const d = Math.hypot(ex - px, ey - py, ez - pz);
  const key = e.id != null ? String(e.id) : `${Math.round(ex)},${Math.round(ey)},${Math.round(ez)}`;
  if (d <= CLOSE_GUARD_DIST || d > SIGHT_DIST) {
    store.delete(key);
    return false;
  }
  for (const [k, st] of store) if (now - Number(st?.lastSeenAt ?? 0) > PRUNE_MS) store.delete(k);
  let entry = store.get(key);
  if (entry && curHp < Number(entry.lastHp ?? curHp)) {
    store.clear();
    return false;
  }
  if (!entry || Math.hypot(px - entry.botPos.x, py - entry.botPos.y, pz - entry.botPos.z) > BOT_ANCHOR_DRIFT) {
    store.set(key, { firstAt: now, lastSeenAt: now, botPos: { x: px, y: py, z: pz }, minCubeToAnchor: d, lastHp: curHp });
    return false;
  }
  const cubeToAnchor = Math.hypot(ex - entry.botPos.x, ey - entry.botPos.y, ez - entry.botPos.z);
  if (cubeToAnchor < entry.minCubeToAnchor - CUBE_CLOSE_DELTA) {
    entry.firstAt = now;
    entry.minCubeToAnchor = cubeToAnchor;
    entry.lastSeenAt = now;
    entry.lastHp = curHp;
    return false;
  }
  entry.lastSeenAt = now;
  entry.minCubeToAnchor = Math.min(entry.minCubeToAnchor, cubeToAnchor);
  entry.lastHp = curHp;
  return now - entry.firstAt >= STANDOFF_MS;
}

export function isMagmaThreatActive(bot, e, opts = {}) {
  if (!isLiveMagmaCube(bot, e)) return false;
  const me = opts.me || bot?.entity?.position;
  if (!hasMagmaLineOfSight(bot, me, e)) return false;
  if (isMagmaStandoffIgnored(bot, e, { ...opts, me })) return false;
  return true;
}

export function noteMagmaHurt(bot, now = Date.now()) {
  if (!bot) return;
  if (bot._magmaStandoff instanceof Map) bot._magmaStandoff.clear();
  else bot._magmaStandoff = new Map();
  bot._magmaStandoffHurtAt = now;
}
