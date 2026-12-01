import { Vec3 } from "vec3";

const FIRE_BLOCK = /^(fire|soul_fire)$/;
const HOT_BLOCK = /^(fire|soul_fire|lava|flowing_lava)$/;
const AIR_BLOCK = /^(air|cave_air|void_air)$/;
const WET_BLOCK = /^(water|flowing_water|bubble_column)$/;

export function isEntityOnFire(bot) {
  const e = bot?.entity || bot;
  if (!e) return false;
  try {
    if (e.onFire === true) return true;
    if (typeof e.onFire === "function" && e.onFire() === true) return true;
  } catch {}
  const raw = e.metadata?.[0] ?? e.metadata?.shared_flags;
  const v = typeof raw === "number" ? raw : Number(raw?.value ?? raw ?? 0);
  return Number.isFinite(v) && (v & 0x01) !== 0;
}

function blockAtCell(bot, x, y, z) {
  if (typeof bot?.blockAt !== "function") return null;
  try {
    return bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
  }
}

export function touchingBlockCells(bot, pos = null, halfWidth = 0.32) {
  const p = pos || bot?.entity?.position;
  if (!p) return [];
  const y0 = Math.floor(p.y);
  const cells = [];
  const seen = new Set();
  for (const dy of [0, 1]) {
    for (const [ox, oz] of [[0, 0], [halfWidth, halfWidth], [halfWidth, -halfWidth], [-halfWidth, halfWidth], [-halfWidth, -halfWidth]]) {
      const x = Math.floor(p.x + ox);
      const y = y0 + dy;
      const z = Math.floor(p.z + oz);
      const key = `${x},${y},${z}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cells.push({ x, y, z, block: blockAtCell(bot, x, y, z) });
    }
  }
  return cells;
}

export function touchingFireBlocks(bot, pos = null) {
  return touchingBlockCells(bot, pos).filter((c) => FIRE_BLOCK.test(c.block?.name || ""));
}

export function isTouchingFire(bot, pos = null) {
  return touchingFireBlocks(bot, pos).length > 0;
}

export function isTouchingHot(bot, pos = null) {
  return touchingBlockCells(bot, pos).some((c) => HOT_BLOCK.test(c.block?.name || ""));
}

export function activateShieldOnce(bot, offHand = true) {
  if (!bot || typeof bot.activateItem !== "function") return false;
  if (bot._shieldUseActive === true && bot.usingHeldItem !== false) return false;
  try {
    bot.activateItem(offHand);
    try {
      bot._shieldUseActive = true;
      bot.usingHeldItem = true;
    } catch {}
    return true;
  } catch {
    return false;
  }
}

export function deactivateShieldUse(bot) {
  try {
    bot?.deactivateItem?.();
  } catch {}
  try {
    if (bot) bot._shieldUseActive = false;
    if (bot) bot.usingHeldItem = false;
  } catch {}
}

export function isDryStandableCell(bot, x, y, z) {
  const floor = blockAtCell(bot, x, y - 1, z);
  const feet = blockAtCell(bot, x, y, z);
  const head = blockAtCell(bot, x, y + 1, z);
  if (!floor || floor.boundingBox !== "block") return false;
  if (HOT_BLOCK.test(floor.name || "") || WET_BLOCK.test(floor.name || "") || floor.name === "magma_block") return false;
  for (const b of [feet, head]) {
    const n = b?.name || "air";
    if (HOT_BLOCK.test(n) || WET_BLOCK.test(n) || n === "magma_block") return false;
    if (b && !AIR_BLOCK.test(n) && b.boundingBox === "block") return false;
  }
  return !isTouchingFire(bot, { x: x + 0.5, y, z: z + 0.5 });
}

function wait(ms) {
  const k = process.env.SELFTEST_FAST === "1" ? 20 : 1;
  return new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.ceil(ms / k))));
}

function vec3(v) {
  if (!v) return null;
  return typeof v.offset === "function" ? v : new Vec3(v.x, v.y, v.z);
}

export async function controlStepToCell(bot, cell, { facePos = null, timeoutMs = 1400, centerTolerance = 0.28, shouldAbort = null } = {}) {
  const me = bot?.entity?.position;
  if (!me || !cell) return false;
  const cx = cell.x + 0.5;
  const cz = cell.z + 0.5;
  const arrived = () => {
    const q = bot.entity?.position;
    if (!q) return false;
    return (
      Math.floor(q.x) === cell.x &&
      Math.floor(q.z) === cell.z &&
      Math.abs(q.y - cell.y) < 0.95 &&
      Math.hypot(q.x - cx, q.z - cz) <= centerTolerance &&
      !isTouchingHot(bot, q)
    );
  };
  if (arrived()) return true;
  try {
    bot.pathfinder?.setGoal?.(null);
  } catch {}
  const keys = ["forward", "back", "left", "right"];
  const end = Date.now() + timeoutMs;
  try {
    bot.setControlState?.("sprint", false);
    while (Date.now() < end && !arrived()) {
      if (typeof shouldAbort === "function" && shouldAbort()) break;
      const q = bot.entity?.position;
      if (!q) break;
      const dx = cx - q.x;
      const dz = cz - q.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.04) break;
      const face = vec3(facePos);
      let yaw;
      if (face) {
        yaw = Math.atan2(-(face.x - q.x), -(face.z - q.z));
        try {
          await bot.lookAt?.(face.offset ? face.offset(0, 1.2, 0) : new Vec3(face.x, face.y + 1.2, face.z), true);
        } catch {}
      } else {
        yaw = Math.atan2(-dx, -dz);
        try {
          await bot.lookAt?.(new Vec3(cx, cell.y + 0.5, cz), true);
        } catch {}
      }
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      const rx = Math.cos(yaw);
      const rz = -Math.sin(yaw);
      const nx = dx / len;
      const nz = dz / len;
      const fDot = nx * fx + nz * fz;
      const rDot = nx * rx + nz * rz;
      const dirs = {
        forward: fDot > 0.25,
        back: fDot < -0.25,
        right: rDot > 0.25,
        left: rDot < -0.25,
      };
      if (!dirs.forward && !dirs.back && !dirs.right && !dirs.left) {
        if (Math.abs(fDot) >= Math.abs(rDot)) {
          dirs.forward = fDot >= 0;
          dirs.back = fDot < 0;
        } else {
          dirs.right = rDot >= 0;
          dirs.left = rDot < 0;
        }
      }
      bot.setControlState?.("sneak", len < 0.62);
      for (const k of keys) bot.setControlState?.(k, dirs[k]);
      bot.setControlState?.("jump", cell.y > Math.floor(q.y));
      await wait(80);
    }
  } finally {
    try {
      for (const k of keys) bot.setControlState?.(k, false);
      bot.setControlState?.("jump", false);
      bot.setControlState?.("sneak", false);
    } catch {}
  }
  return arrived();
}
