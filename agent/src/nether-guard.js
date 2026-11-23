// Nether/end have no overworld night. Portal memory and a small cobble
// shell live here so progression.js does not import this file (cycle).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { Vec3 } from "vec3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORTAL_FILE = path.resolve(__dirname, "../../logs/nether-portal-pos.json");

const AIR_RE = /^(air|cave_air|void_air)$/;
const HOT_RE = /lava|fire|magma|water/;
// piglin is included: without gold they attack the shell build.
// zombified_piglin and strider stay off this list.
const PORTAL_HOSTILE_RE = /^(ghast|blaze|skeleton|wither_skeleton|hoglin|zoglin|piglin_brute|magma_cube|piglin)$/;
const PLACE_CAP = 8;
const PLACE_MS = 12000;
const REACH = 4.5;

export function isNetherOrEnd(bot) {
  return /nether|end/i.test(String(bot.game?.dimension || ""));
}

function inTheNether(bot) {
  const d = String(bot.game?.dimension || "").toLowerCase();
  if (d.includes("end")) return false;
  return d.includes("the_nether") || d === "nether" || d.endsWith(":nether");
}

function plainPos(p) {
  if (!p) return null;
  const x = Number(p.x);
  const y = Number(p.y);
  const z = Number(p.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return { x, y, z };
}

function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") return a.distanceTo(b);
  return Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0), (a.z ?? 0) - (b.z ?? 0));
}

function visiblePortal(bot) {
  try {
    const hit = bot.findBlock?.({
      matching: (b) => b?.name === "nether_portal",
      maxDistance: 8,
    });
    return hit || null;
  } catch {
    return null;
  }
}

function writePortalFile(pos, dim) {
  const rec = { x: pos.x, y: pos.y, z: pos.z, dim: String(dim || ""), t: Date.now() };
  fs.mkdirSync(path.dirname(PORTAL_FILE), { recursive: true });
  fs.writeFileSync(PORTAL_FILE, JSON.stringify(rec));
  return rec;
}

export function loadNetherPortalPos() {
  try {
    const j = JSON.parse(fs.readFileSync(PORTAL_FILE, "utf8"));
    const pos = plainPos(j);
    if (!pos) return null;
    return { ...pos, dim: j.dim, t: j.t };
  } catch {
    return null;
  }
}

// Feet are the fallback. A visible nether_portal block wins: the return
// walk needs the frame, not the spot the bot was standing.
export function rememberNetherPortal(bot, state) {
  if (!state) return null;
  const portal = visiblePortal(bot);
  let fileExists = false;
  try {
    fileExists = fs.existsSync(PORTAL_FILE);
  } catch {
    fileExists = false;
  }
  if (state.netherPortalPos && fileExists && !portal) return state.netherPortalPos;
  const src = portal?.position || bot?.entity?.position;
  const pos = plainPos(src);
  if (!pos) return state.netherPortalPos || null;
  state.netherPortalPos = pos;
  // selftest calls this with a fake bot. Do not clobber the live return file.
  if (bot?.username === "selftest") return pos;
  try {
    writePortalFile(pos, bot?.game?.dimension);
  } catch {
    /* best-effort */
  }
  return pos;
}

function shellItem(bot) {
  const items = bot.inventory?.items?.() || [];
  return items.find((i) => i?.name === "cobbled_deepslate") || items.find((i) => i?.name === "cobblestone") || null;
}

function hostileNear(bot) {
  const me = bot.entity?.position;
  if (!me) return false;
  for (const e of Object.values(bot.entities || {})) {
    if (!e || e === bot.entity || !e.position || e.isValid === false) continue;
    const n = String(e.name || "").toLowerCase().replace(/^minecraft:/, "");
    if (!PORTAL_HOSTILE_RE.test(n)) continue;
    if (dist(e.position, me) <= 5) return true;
  }
  return false;
}

function isAirBlock(b) {
  return !b || AIR_RE.test(String(b.name || ""));
}

function eyeDist(bot, x, y, z) {
  const p = bot.entity?.position;
  if (!p) return Infinity;
  return Math.hypot(x + 0.5 - p.x, y + 0.5 - (p.y + 1.62), z + 0.5 - p.z);
}

function inReach(bot, x, y, z) {
  return eyeDist(bot, x, y, z) <= REACH;
}

function bodyKey(bot) {
  const p = bot.entity?.position;
  if (!p) return new Set();
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  const z = Math.floor(p.z);
  return new Set([`${x},${y},${z}`, `${x},${y + 1},${z}`]);
}

function findPortalBlock(bot) {
  const seen = visiblePortal(bot);
  if (seen) return seen;
  const feet = bot.entity?.position;
  if (!feet || typeof bot.blockAt !== "function") return null;
  const x0 = Math.floor(feet.x);
  const y0 = Math.floor(feet.y);
  const z0 = Math.floor(feet.z);
  let best = null;
  let bestD = Infinity;
  for (let dy = -2; dy <= 3; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        const b = bot.blockAt(new Vec3(x0 + dx, y0 + dy, z0 + dz));
        if (b?.name !== "nether_portal" || !b.position) continue;
        const d = dist(b.position, feet);
        if (d < bestD) {
          best = b;
          bestD = d;
        }
      }
    }
  }
  return best;
}

function blockPos(p) {
  const pos = plainPos(p);
  if (!pos) return null;
  return { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
}

function portalBlocks(bot, seed) {
  const out = [];
  const seen = new Set();
  const start = blockPos(seed?.position);
  if (!start) return [];
  const q = [start];
  while (q.length && out.length < 24) {
    const p = q.pop();
    const k = `${p.x},${p.y},${p.z}`;
    if (seen.has(k)) continue;
    seen.add(k);
    let b = bot.blockAt(new Vec3(p.x, p.y, p.z));
    if (b?.name !== "nether_portal") {
      const sp = blockPos(seed.position);
      if (seed?.name === "nether_portal" && sp && sp.x === p.x && sp.y === p.y && sp.z === p.z) b = seed;
      else continue;
    }
    out.push(b);
    q.push(
      { x: p.x + 1, y: p.y, z: p.z },
      { x: p.x - 1, y: p.y, z: p.z },
      { x: p.x, y: p.y + 1, z: p.z },
      { x: p.x, y: p.y - 1, z: p.z },
      { x: p.x, y: p.y, z: p.z + 1 },
      { x: p.x, y: p.y, z: p.z - 1 }
    );
  }
  return out;
}

// 2-high walls on air (or already solid) faces beside each portal column,
// plus one roof cell above the top of the column nearest the bot.
function shellCells(bot, portals) {
  const columns = new Map();
  for (const b of portals) {
    const pos = blockPos(b.position);
    if (!pos) continue;
    const k = `${pos.x},${pos.z}`;
    const c = columns.get(k) || { x: pos.x, z: pos.z, minY: pos.y, maxY: pos.y };
    c.minY = Math.min(c.minY, pos.y);
    c.maxY = Math.max(c.maxY, pos.y);
    columns.set(k, c);
  }
  const cells = [];
  const seen = new Set();
  const add = (x, y, z, kind) => {
    const k = `${x},${y},${z}`;
    if (seen.has(k)) return;
    seen.add(k);
    cells.push({ x, y, z, kind });
  };
  for (const c of columns.values()) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, 1]) {
        const x = c.x + dx;
        const y = c.minY + dy;
        const z = c.z + dz;
        const b = bot.blockAt(new Vec3(x, y, z));
        if (b?.name === "nether_portal") continue;
        add(x, y, z, "wall");
      }
    }
  }
  let top = null;
  const me = bot.entity?.position;
  for (const c of columns.values()) {
    if (!top || c.maxY > top.maxY) top = c;
    else if (c.maxY === top.maxY && me) {
      const d0 = Math.hypot(c.x + 0.5 - me.x, c.z + 0.5 - me.z);
      const d1 = Math.hypot(top.x + 0.5 - me.x, top.z + 0.5 - me.z);
      if (d0 < d1) top = c;
    }
  }
  if (top) add(top.x, top.maxY + 1, top.z, "roof");
  return cells;
}

function withTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), Math.max(1, ms));
    Promise.resolve(p).then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

async function placeShellBlock(bot, cell, deadline) {
  const target = new Vec3(cell.x, cell.y, cell.z);
  const offs = [
    new Vec3(0, -1, 0),
    new Vec3(1, 0, 0),
    new Vec3(-1, 0, 0),
    new Vec3(0, 0, 1),
    new Vec3(0, 0, -1),
    new Vec3(0, 1, 0),
  ];
  for (const off of offs) {
    const left = deadline - Date.now();
    if (left < 50) return false;
    const refPos = target.plus(off);
    const ref = bot.blockAt(refPos);
    if (!ref || ref.boundingBox !== "block") continue;
    if (HOT_RE.test(String(ref.name || ""))) continue;
    if (eyeDist(bot, refPos.x, refPos.y, refPos.z) > REACH) continue;
    const item = shellItem(bot);
    if (!item || (item.name !== "cobbled_deepslate" && item.name !== "cobblestone")) return false;
    if (bot.heldItem?.name !== item.name) {
      if (typeof bot.equip !== "function") return false;
      try {
        await withTimeout(bot.equip(item, "hand"), left);
      } catch {
        return false;
      }
    }
    const face = new Vec3(-off.x, -off.y, -off.z);
    try {
      await withTimeout(bot.placeBlock(ref, face), deadline - Date.now());
      return true;
    } catch {
      /* next solid face */
    }
  }
  return false;
}

function cellOpen(bot, cell, body) {
  const k = `${cell.x},${cell.y},${cell.z}`;
  if (body.has(k)) return false;
  const b = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
  if (cell.kind === "roof" && isAirBlock(b) && !inReach(bot, cell.x, cell.y, cell.z)) return false;
  if (!isAirBlock(b)) return false;
  if (b && HOT_RE.test(String(b.name || ""))) return false;
  return true;
}

function shellFilled(bot, cells, body) {
  let considered = 0;
  for (const cell of cells) {
    const k = `${cell.x},${cell.y},${cell.z}`;
    if (body.has(k)) continue;
    const b = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
    if (b?.name === "nether_portal") continue;
    if (HOT_RE.test(String(b?.name || ""))) continue;
    if (isAirBlock(b) && !inReach(bot, cell.x, cell.y, cell.z)) continue;
    if (isAirBlock(b)) return false;
    if (b?.boundingBox === "block") considered += 1;
  }
  return considered > 0;
}

export async function armorNetherPortal(bot, mcData, log) {
  if (!inTheNether(bot)) return { ok: false, message: "portal armor: not in nether" };
  if (hostileNear(bot)) return { ok: false, message: "portal armor: hostiles nearby" };
  if (!shellItem(bot)) return { ok: false, message: "portal armor: no deepslate" };
  const seed = findPortalBlock(bot);
  if (!seed || typeof bot.blockAt !== "function") return { ok: false, message: "portal armor: no portal" };
  const cells = shellCells(bot, portalBlocks(bot, seed));
  const body = bodyKey(bot);
  const todo = cells
    .filter((c) => cellOpen(bot, c, body))
    .filter((c) => inReach(bot, c.x, c.y, c.z))
    .sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
  if (!todo.length && shellFilled(bot, cells, body)) {
    log?.(`[nether] portal shell placed 0`);
    return { ok: true, message: "portal shell" };
  }
  const deadline = Date.now() + PLACE_MS;
  let placed = 0;
  for (const cell of todo) {
    if (placed >= PLACE_CAP) break;
    if (deadline - Date.now() < 200) break;
    if (hostileNear(bot)) break;
    const live = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
    if (!isAirBlock(live)) continue;
    if (!shellItem(bot)) break;
    const ok = await placeShellBlock(bot, cell, deadline);
    if (ok) placed += 1;
  }
  if (placed >= 1 || shellFilled(bot, cells, body)) {
    log?.(`[nether] portal shell placed ${placed}`);
    return { ok: true, message: "portal shell" };
  }
  if (!shellItem(bot)) return { ok: false, message: "portal armor: no deepslate" };
  if (hostileNear(bot)) return { ok: false, message: "portal armor: hostiles nearby" };
  return { ok: false, message: "portal armor: shell open" };
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

// count of carried shell blocks — the platform+bridge spends ~10+, not the
// single-stack presence shellItem() answers
function shellCount(bot) {
  let n = 0;
  for (const i of bot.inventory?.items?.() || []) {
    if (i?.name === "cobbled_deepslate" || i?.name === "cobblestone") n += i.count || 0;
  }
  return n;
}

// nearest netherrack inside the nether terrain band — the bridge target.
function nearestRack(bot, me) {
  let hits = [];
  try {
    hits =
      bot.findBlocks?.({
        matching: (b) => b && b.name === "netherrack" && b.position && b.position.y >= 48 && b.position.y <= 60,
        maxDistance: 32,
        count: 48,
      }) || [];
  } catch {
    hits = [];
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
  return hits[0];
}

// one sneak-held step toward a horizontal dir — forward (plus a jump when
// stairing), sneak stays on the whole way so the lip can't take the bot
async function sneakStep(bot, dx, dz, ms = 650, jump = false) {
  try {
    await bot.look(Math.atan2(-dx, -dz), jump ? -0.35 : 0, true).catch(() => {});
  } catch {
    /* aim best-effort */
  }
  try {
    bot.setControlState("forward", true);
    if (jump) bot.setControlState("jump", true);
    await sleepMs(ms);
  } finally {
    try {
      bot.setControlState("forward", false);
      bot.setControlState("jump", false);
    } catch {
      /* released anyway */
    }
  }
}

// Nether exits open onto ledges over lava. Once per entry
// (state._portalLanded), sneak held: trace the four sides out of the frame
// (radius ~6) — a side is safe when the first solid it meets is non-hot
// ground with the running drop never deeper than 2, or a wall/ceiling
// dead-end; any lava cell vetoes the side. When all four are drop/lava,
// lay a 3x3 deepslate platform at the threshold and sneak-bridge (same
// level, or stair up 1) toward the nearest netherrack in the y48..60 band,
// <=24 placed blocks. Placement only — the world is never dug here.
export async function portalLandingSafe(bot, mcData, state, log) {
  if (!inTheNether(bot)) return { ok: false, message: "portal landing: not in nether" };
  if (state?._portalLanded) return { ok: true, message: "portal landing done" };
  const seed = findPortalBlock(bot);
  if (!seed || typeof bot.blockAt !== "function") return { ok: false, message: "portal landing: no portal" };
  const me = bot.entity?.position;
  if (!me || dist(me, seed.position) > 8) return { ok: false, message: "portal landing: far" };
  const feet = me.floored();
  const LAVA = /lava|fire|magma/;
  const at = (x, y, z) => {
    try {
      return bot.blockAt(new Vec3(x, y, z));
    } catch {
      return null;
    }
  };
  // a side is safe only when the WHOLE ~6-block ray walks: every column
  // needs solid non-hot ground within a step-down of 2 (a 1-up ledge keeps
  // walking), no lava cell anywhere, and a wall/ceiling dead-end or the
  // radius end accepts it. The old early return read lava 3 cells out as
  // "ground".
  const sideSafe = (dx, dz) => {
    let standY = feet.y; // y of the block the feet would occupy on this ledge
    for (let r = 1; r <= 6; r++) {
      const x = feet.x + dx * r;
      const z = feet.z + dz * r;
      let floor = null;
      for (let y = standY + 1; y >= standY - 4; y--) {
        const b = at(x, y, z);
        if (!b) return false; // unloaded — side unreadable
        if (b.name === "nether_portal") continue;
        if (LAVA.test(b.name || "")) return false; // any lava cell vetoes the side
        if (b.boundingBox === "block") {
          if (b.position.y >= standY + 1) return true; // wall/ceiling dead-end — embedded, no drop
          floor = b.position.y + 1; // ground level = the top face
          break;
        }
      }
      if (floor == null) return false; // open 4+ down — the drop is already >2
      if (standY - floor > 2) return false; // step-down deeper than 2
      standY = floor; // walk on from that ledge (a 1-up ledge included)
    }
    return true;
  };
  const SIDES = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const deadline = Date.now() + 30000;
  try {
    bot.setControlState("sneak", true);
    const dir = SIDES.find(([dx, dz]) => sideSafe(dx, dz));
    if (dir) {
      // exit proven — step off the portal blocks onto it and release
      await sneakStep(bot, dir[0], dir[1], 800);
      if (state) state._portalLanded = true;
      log?.("[nether] portal landing: exit side safe");
      return { ok: true, message: "portal landing: exit safe" };
    }
    // every side drops or burns — build. The bridge aims at the nearest
    // netherrack inside the band; default +x when the scan is blind. The
    // platform alone needs ~9 — verify a real stack is aboard (deepslate
    // preferred, cobblestone fallback), not a single stray block.
    if (!shellItem(bot)) return { ok: false, message: "portal landing: no deepslate" };
    if (shellCount(bot) < 10) return { ok: false, message: "portal landing: thin shell" };
    const target = nearestRack(bot, me);
    let dx = 1;
    let dz = 0;
    if (target) {
      if (Math.abs(target.x - feet.x) >= Math.abs(target.z - feet.z)) dx = Math.sign(target.x - feet.x) || 1;
      else {
        dx = 0;
        dz = Math.sign(target.z - feet.z) || 1;
      }
    }
    // to the frame lip in the build dir (sneak holds the edge), then lay
    // the 3x3 threshold platform at foot level under the step-out
    await sneakStep(bot, dx, dz, 700);
    const cx = feet.x + dx;
    const cz = feet.z + dz;
    let placed = 0;
    let miss = 0;
    const ours = new Set();
    const lay = async (cell) => {
      const b = at(cell.x, cell.y, cell.z);
      if (b && (b.boundingBox === "block" || b.name === "nether_portal" || LAVA.test(b.name || ""))) return false;
      const ok = await placeShellBlock(bot, cell, deadline);
      if (ok) {
        ours.add(`${cell.x},${cell.y},${cell.z}`);
        placed += 1;
      }
      return ok;
    };
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        await lay(new Vec3(cx + ox, feet.y - 1, cz + oz));
      }
    }
    log?.(`[nether] portal landing: 3x3 platform placed=${placed} shell=${shellCount(bot)}`);
    // sneak-bridge toward the rack: place the floor cell ahead-under
    // (bridge) or a cap at body level on it (stair up 1), walk on, repeat
    let steps = 0;
    while (placed < 24 && steps < 24 && miss <= 6 && Date.now() < deadline && !hostileNear(bot)) {
      const f = bot.entity?.position?.floored?.();
      if (!f) break;
      let sdx = dx;
      let sdz = dz;
      if (target) {
        if (Math.abs(target.x - f.x) >= Math.abs(target.z - f.z)) {
          sdx = Math.sign(target.x - f.x) || sdx;
          sdz = 0;
        } else {
          sdz = Math.sign(target.z - f.z) || sdz;
          sdx = 0;
        }
      }
      if (!sdx && !sdz) sdx = 1;
      const nx = f.x + sdx;
      const nz = f.z + sdz;
      // a non-hot wall ahead = embedded in terrain — done
      const ahead = at(nx, f.y, nz);
      if (ahead && ahead.boundingBox === "block" && !LAVA.test(ahead.name || "")) break;
      // solid non-hot ground under the next cell that we did not place =
      // real terrain reached (an owned block just means keep bridging)
      let ground = null;
      for (let dy = 1; dy <= 3; dy++) {
        const g = at(nx, f.y - dy, nz);
        if (!g) break;
        if (LAVA.test(g.name || "")) break;
        if (g.boundingBox === "block") {
          ground = g;
          break;
        }
      }
      if (ground && !ours.has(`${ground.position.x},${ground.position.y},${ground.position.z}`)) break;
      const stair = !!(target && target.y >= f.y + 1);
      if (!ground) {
        if (!(await lay(new Vec3(nx, f.y - 1, nz)))) {
          // the face under the step can't take a block — try the other axis
          miss += 1;
          const alt = sdx !== 0 ? [0, Math.sign((target?.z ?? f.z + 1) - f.z) || 1] : [Math.sign((target?.x ?? f.x + 1) - f.x) || 1, 0];
          dx = alt[0];
          dz = alt[1];
          steps += 1;
          continue;
        }
        miss = 0;
      }
      if (stair) await lay(new Vec3(nx, f.y, nz));
      await sneakStep(bot, sdx, sdz, 650, stair);
      steps += 1;
    }
    // landed only when the bot ends on REAL terrain — an unfinished bridge
    // over the void is not a landing; a spent budget retries next step,
    // bounded by _portalLandTries so one entry can't burn 3x24 blocks
    const f = bot.entity?.position?.floored?.();
    const under = f ? at(f.x, f.y - 1, f.z) : null;
    const reached = !!(
      under &&
      under.boundingBox === "block" &&
      !LAVA.test(under.name || "") &&
      !ours.has(`${under.position.x},${under.position.y},${under.position.z}`)
    );
    if (reached || (steps > 0 && hostileNear(bot))) {
      // reached real ground, or a hostile cut the work — call it landed
      // either way so nothing re-walks the half bridge back
      if (state) state._portalLanded = true;
      log?.(`[nether] portal landing: bridged steps=${steps} placed=${placed}${reached ? "" : " (hostile cut)"}`);
      return { ok: true, message: `portal landing: bridged ${steps}` };
    }
    if (state) {
      state._portalLandTries = (state._portalLandTries || 0) + 1;
      if (state._portalLandTries >= 3) state._portalLanded = true;
    }
    return { ok: false, message: `portal landing: bridge spent placed=${placed}` };
  } finally {
    try {
      bot.setControlState("sneak", false);
      bot.setControlState("forward", false);
      bot.setControlState("jump", false);
    } catch {
      /* controls released anyway */
    }
  }
}
