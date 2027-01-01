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

export function hasMagmaLineOfSight(bot, me, e) {
  if (!me || !e?.position || typeof bot?.blockAt !== "function") return true;
  const mx = Number(me.x), my = Number(me.y), mz = Number(me.z);
  const ex = Number(e.position.x), ey = Number(e.position.y), ez = Number(e.position.z);
  if (![mx, my, mz, ex, ey, ez].every(Number.isFinite)) return true;
  if (Math.hypot(ex - mx, ey - my, ez - mz) <= CLOSE_LOS_DIST) return true;
  const from = { x: mx, y: my + 1.5, z: mz };
  const Vec = typeof me.floored === "function" && typeof me.constructor === "function" ? me.constructor : null, cx = Math.floor(ex), cy = Math.floor(ey), cz = Math.floor(ez); let cCell = null; try { cCell = bot.blockAt(Vec ? new Vec(cx, cy, cz) : { x: cx, y: cy, z: cz }); } catch { cCell = null; } if (cCell && cCell.boundingBox === "block") return true;
  const rayBlocked = (tx, ty, tz) => {
    const dx = tx - from.x, dy = ty - from.y, dz = tz - from.z;
    const len = Math.hypot(dx, dy, dz);
    if (len <= 0.7) return false;
    for (let t = 0.35; t <= len - 0.35; t += 0.5) {
      const k = t / len, x = from.x + dx * k, y = from.y + dy * k, z = from.z + dz * k, bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
      let b = null;
      try { b = bot.blockAt(Vec ? new Vec(bx, by, bz) : { x: bx, y: by, z: bz }); } catch { b = null; }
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
  const hurtAt = Math.max(0, [lastHurtAt, bot._combatReflex?._lastHurtAt, bot._combatReflexInstance?._lastHurtAt, bot._lastHurtAt, bot._magmaStandoffHurtAt].reduce((m, v) => { const n = Number(v); return Number.isFinite(n) && n > m ? n : m; }, 0));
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

export function withActiveMagma(bot, opts, fn) { if (!bot?.entities || typeof fn !== "function") return fn();
  const drop = Object.entries(bot.entities).filter(([, e]) => isLiveMagmaCube(bot, e) && !isMagmaThreatActive(bot, e, opts)).map(([k]) => k);
  if (!drop.length) return fn();
  const filtered = { ...bot.entities }; for (const k of drop) delete filtered[k]; const orig = bot.entities; try { bot.entities = filtered; } catch { return fn(); } try { return fn(); } finally { bot.entities = orig; }
}

export function noteMagmaHurt(bot, now = Date.now()) {
  if (!bot) return;
  if (bot._magmaStandoff instanceof Map) bot._magmaStandoff.clear();
  else bot._magmaStandoff = new Map();
  bot._magmaStandoffHurtAt = now;
}
