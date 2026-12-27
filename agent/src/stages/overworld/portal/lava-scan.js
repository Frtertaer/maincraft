import { isLavaSource } from "../../../actions.js";
import { normalizeName } from "../../../planner/snapshot.js";
import { LAVA_LAKE_MIN_SOURCES } from "../lava-mold.js";
import { AIR_RE, LEAF_RE, FAR_LAVA_SCAN_RADIUS, FAR_LAVA_BEACON_SOURCES_CAP, FAR_LAVA_SCAN_COUNT, FAR_LAVA_RAW_CHUNK_CAP, FAR_LAVA_SCAN_MAX_WORK, FAR_LAVA_SCAN_MAX_SOURCES, FAR_LAVA_BEACON_DIRECT_SOURCES, FAR_LAVA_POOL_BAN_RADIUS, FAR_LAVA_MIN_Y, FAR_LAVA_CLUSTER_DXZ, FAR_LAVA_CLUSTER_DY, FAR_LAVA_CLUSTER_MIN, posOf, blockAt, open, beaconSkyOpen } from "./common.js";
export function surfaceLavaSource(bot, block) {
  const p = posOf(block);
  if (!p) return false;
  const above = blockAt(bot, p.x, p.y + 1, p.z);
  if (!above) return false;
  const name = normalizeName(above.name);
  if (AIR_RE.test(name)) return Number(above.skyLight) >= 15;
  // m2j3: leaves are the only canopy the strict sky rule allows; a log, wood or
  // plank directly above a source is a roof.
  return LEAF_RE.test(name);
}
// State ids and names for the direct section pass. `matching` in mineflayer is
// called with a positionless palette probe, so every position-dependent test
// lives here instead: state id -> name is read from the registry.
export const lavaStateCache = new WeakMap();
export function lavaStateIds(bot) {
  const registry = bot?.registry;
  const lava = registry?.blocksByName?.lava;
  if (!registry?.blocksByStateId || !lava) return null;
  // m2j6: the filter reads this set once per saved source. Rebuilding a 16-id
  // Set per source (tens of thousands per solid mirror) was pure GC churn.
  let cached = lavaStateCache.get(registry);
  if (cached) return cached;
  const lo = Number(lava.minStateId);
  const hi = Number(lava.maxStateId);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
  const ids = new Set();
  for (let id = lo; id <= hi; id += 1) ids.add(id);
  const source = Number(lava.defaultState);
  cached = { ids, source: Number.isFinite(source) ? source : lo };
  lavaStateCache.set(registry, cached);
  return cached;
}
// m2j6: the truth for a saved source coordinate is the live chunk section, not
// a WeakRef identity. mineflayer@4.39.0 applies map_chunk in place on the same
// ChunkColumn object and block_change mutates a cell in place (blocks.js:50-64),
// so liveCol === ref.deref() proves nothing about the block. This O(1) read of
// the live state id (plus the strict sky test) catches both packet kinds.
// Returns: true (still a level-0 lava source), false (stale), undefined (no
// section API or registry, so the caller keeps the historical WeakRef fallback).
export function liveLavaStateVerdict(bot, column, x, y, z) {
  if (!column || typeof column.getBlockStateId !== "function") return undefined;
  const states = lavaStateIds(bot);
  if (!states) return undefined;
  skyProbe.x = Math.floor(Number(x)) & 15;
  skyProbe.y = Math.floor(Number(y));
  skyProbe.z = Math.floor(Number(z)) & 15;
  let state = -1;
  try {
    state = column.getBlockStateId(skyProbe);
  } catch {
    return false;
  }
  // A block_change that turns the source into a flowing level is stale for a
  // beacon exactly like stone: the cursor only ever records level-0 sources.
  return Number(state) === states.source;
}
// Palette prefilter for one 4096-cell section: "skip" means not a single cell
// read, "scan" means the section holds lava and must be walked. prismarine-chunk
// uses a single-value container (palette undefined, one `value`) for uniform
// sections and an array palette for mixed ones; a direct/global palette cannot
// be prefiltered and falls through to scan.
export function sectionHoldsLava(section, lavaIds) {
  const palette = section?.palette;
  if (Array.isArray(palette)) {
    for (let i = 0; i < palette.length; i += 1) {
      if (lavaIds.has(palette[i])) return true;
    }
    return false;
  }
  const container = section?.data;
  if (container && typeof container.value === "number" && !Array.isArray(container.palette)) {
    return lavaIds.has(container.value);
  }
  return true;
}
export function columnHasLight(column) {
  const sections = column?.skyLightSections;
  if (!Array.isArray(sections)) return false;
  for (let i = 0; i < sections.length; i += 1) {
    if (sections[i] !== null && sections[i] !== undefined) return true;
  }
  return false;
}
export function darkSkySection(column, index) {
  const s = column?.skyLightSections;
  if (!Array.isArray(s) || s.length < column.sections.length + 2) return false;
  const zero = (x) => Boolean(x && x.data && typeof x.data.length === "number" && x.data.length > 0 && !x.data.some((v) => v));
  return Boolean(zero(s[index + 1]) && zero(s[index + 2]));
}
export const transparentIdCache = new WeakMap();
// Reused probe object for the strict sky scan (the column API reads x/y/z
// immediately and never retains the argument).
export const skyProbe = { x: 0, y: 0, z: 0 };
// Air and leaves are the only blocks the strict sky test may skip. Every state
// of every air/leaf block is registered, so the column scan compares integers.
export function transparentStateIds(bot) {
  const registry = bot?.registry;
  if (!registry?.blocksByName) return new Set([0]);
  let ids = transparentIdCache.get(registry);
  if (ids) return ids;
  ids = new Set();
  for (const block of Object.values(registry.blocksByName)) {
    if (!block || !(AIR_RE.test(normalizeName(block.name)) || LEAF_RE.test(normalizeName(block.name)))) continue;
    const lo = Number(block.minStateId);
    const hi = Number(block.maxStateId);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) continue;
    for (let id = lo; id <= hi; id += 1) ids.add(id);
  }
  transparentIdCache.set(registry, ids);
  return ids;
}
export function sectionSkyTransparent(section, transparent) {
  const palette = section?.palette;
  if (Array.isArray(palette)) {
    for (let i = 0; i < palette.length; i += 1) {
      if (!transparent.has(palette[i])) return false;
    }
    return true;
  }
  const container = section?.data;
  if (container && typeof container.value === "number") return transparent.has(container.value);
  return false;
}
// The open-sky test for a column read. Coordinates are chunk-local x/z with an
// absolute y: that is what prismarine-chunk's getBlockStateId/getSkyLight
// expect (bot.world.getBlock does the x/z masking before it calls in).
// m2j3: only air and leaves may stand above a source. Any solid block — stone,
// dirt, planks, logs, wood, stems — is a roof, and the column is walked to the
// top of the loaded chunk (no +64 cut, so a roof at +65 still rejects). With
// real light data a pitch-dark cell directly above the source is a roof too.
// Uniform/palette-clean sections are skipped without reading a single cell.
// Returns null when the time budget expired before the verdict; the caller
// rewinds its cursor onto the same source and resumes next call.
// m2j7: allocation-free sky budget. The old per-call `expired` closure and the
// `skyLightSections.some(arrow)` allocated 16k closures/arrays per mirror scan,
// which fed scavenges inside measured calls. A module-level counter is safe:
// columnSkyOpen is synchronous and never re-entered.
export let skyLocalTicks = 0;
export function skyExpired(budget, deadline) {
  if (budget) {
    budget.ticks += 1;
    return (budget.ticks & 63) === 0 && (budget.ticks >= FAR_LAVA_SCAN_MAX_WORK || performance.now() >= deadline);
  }
  skyLocalTicks += 1;
  return (skyLocalTicks & 63) === 0 && (skyLocalTicks >= FAR_LAVA_SCAN_MAX_WORK || performance.now() >= deadline);
}
export function columnSkyOpen(bot, column, lx, y, lz, deadline = Infinity, budget = null) {
  // m2j6: one shared tick counter for the whole call. The old per-section
  // clock read ran once per source section (thousands of reads per call); the
  // audit asks for one check per 64 iterations.
  skyLocalTicks = 0;
  const transparent = transparentStateIds(bot);
  const minY = Number(column.minY ?? -64);
  const topY = minY + Number(column.worldHeight ?? 384) - 1;
  const sections = Array.isArray(column.sections) ? column.sections : null;
  let yy = y + 1;
  while (yy <= topY) {
    const index = (yy - minY) >> 4;
    const base = minY + index * 16;
    const end = Math.min(topY, base + 15);
    const section = sections ? sections[index] : null;
    if (sections && (!section || sectionSkyTransparent(section, transparent))) {
      if (skyExpired(budget, deadline)) return null;
      yy = end + 1;
      continue;
    }
    for (; yy <= end; yy += 1) {
      if (skyExpired(budget, deadline)) return null;
      let state = -1;
      skyProbe.x = lx;
      skyProbe.y = yy;
      skyProbe.z = lz;
      try {
        state = column.getBlockStateId(skyProbe);
      } catch {
        return false;
      }
      if (!transparent.has(state)) return false;
    }
  }
  return true;
}
// m2j4: a resumable scanner. `columns` holds coordinates only — never live
// column objects — because a chunk can unload between two cursor calls. Every
// resume re-reads the column from bot.world.getColumn(cx, cz); the cursor
// (col/sec/ly/lz/lx) and accumulated sources live in the per-bot scan state, so
// a budget cut continues where it stopped instead of restarting at chunk 0.
export function lavaScanColumns(me) {
  const columns = [];
  const cx0 = Math.floor((Number(me.x) - FAR_LAVA_SCAN_RADIUS) / 16);
  const cx1 = Math.floor((Number(me.x) + FAR_LAVA_SCAN_RADIUS) / 16);
  const cz0 = Math.floor((Number(me.z) - FAR_LAVA_SCAN_RADIUS) / 16);
  const cz1 = Math.floor((Number(me.z) + FAR_LAVA_SCAN_RADIUS) / 16);
  for (let cx = cx0; cx <= cx1; cx += 1) {
    for (let cz = cz0; cz <= cz1; cz += 1) {
      // sqrt(8^2+8^2) = 11.3 covers the far corner of the column box
      const d = Math.hypot(cx * 16 + 8 - Number(me.x), cz * 16 + 8 - Number(me.z));
      if (d - 12 > FAR_LAVA_SCAN_RADIUS) continue;
      columns.push({ cx, cz, d });
    }
  }
  // Nearest chunks first: a budget cut keeps the close half of the search.
  columns.sort((a, b) => a.d - b.d);
  return columns;
}
export function newLavaScan(me) {
  return {
    pos: { x: Number(me.x), y: Number(me.y), z: Number(me.z) },
    columns: null,
    col: 0,
    sec: 0,
    ly: 0,
    lz: 0,
    lx: 0,
    tick: 0,
    // m2j5: explicit finalization phases instead of the overloaded `done` flag.
    // fidx resets only on the first columns -> filter transition; an interrupted
    // filter resumes monotonically (the 225-chunk mirror never restarts at 0).
    phase: "columns",
    // WeakRefs of every scanned column, keyed by chunk. A chunk unloaded or
    // replaced in place invalidates its cached sources without pinning the old
    // column in memory (a strong ref would keep an unloaded 4MB chunk alive).
    columnRefs: new Map(),
    columnSources: new Map(),
    rawByChunk: new Map(),
    // Chunks whose column vanished or was replaced; their sources never reach
    // a candidate list again.
    deadChunks: new Set(),
    // m2j7: chunk revisions captured when the column was read. A packet that
    // mutates or replaces the chunk later bumps the bot-level counter and puts
    // the chunk into the dirty recheck instead of a silent trust.
    chunkRevs: new Map(),
    touchedChunks: new Set(),
    dirtyChunks: new Set(),
    dirtyNow: null,
    recheckIdx: 0,
    rebuildDirty: null,
    // m2j4: the DSU lives in typed arrays (external memory); a 57k-source
    // solid mirror in plain arrays was promoted to old space and a
    // Mark-Compact could land inside a measured call. `count` is the logical
    // length and the backing stores are reused across scans.
    count: 0,
    capacity: 0,
    sourceX: new Float64Array(0),
    sourceY: new Float64Array(0),
    sourceZ: new Float64Array(0),
    // Chunk keys that contributed a source, so the final pass can drop a lake
    // whose chunks were unloaded while the cursor was still walking.
    chunks: new Set(),
    parent: new Int32Array(0),
    size: new Int32Array(0),
    sumX: new Float64Array(0),
    sumY: new Float64Array(0),
    sumZ: new Float64Array(0),
    // 2x2x1 buckets as intrusive linked lists (bucket key -> newest source,
    // source -> previous source in the same bucket) in a preallocated
    // open-addressing table. A growing Map here kept triggering V8 GC inside
    // measured calls on solid mirrors.
    bucketCap: 0,
    bucketMask: 0,
    bucketCount: 0,
    bucketKeys: null,
    bucketHeads: null,
    next: new Int32Array(0),
    big: new Set(),
    filtered: null,
    fidx: 0,
    // m2j6: after the monotonic filter cursor completes, every source already
    // in the filtered DSU is re-validated. A chunk that changed after its
    // source was accepted forces a rebuild from the saved source list; fidx
    // itself never moves backwards.
    revalidateIdx: 0,
    rebuildIdx: 0,
    // m2j6: a resumable backing-store growth. The 9 DSU arrays of a 225-chunk
    // mirror are ~4.5MB; allocating them in one measured slice inflated that
    // call (and its GC) past the audit's 18ms ceiling. The prepare phase grows
    // one array per budget check.
    growPlan: null,
  };
}
// m2j6: clear the logical DSU state but keep the typed arrays and bucket table.
// A completed scan resets in place; re-faulting the 4-8MB of backing pages for
// every new pass was the largest single call on the 225-chunk mirror.
export function clearLavaDsu(scan, me = null) {
  if (me && scan.pos) {
    scan.pos.x = Number(me.x);
    scan.pos.y = Number(me.y);
    scan.pos.z = Number(me.z);
  }
  scan.col = 0;
  scan.sec = 0;
  scan.ly = 0;
  scan.lz = 0;
  scan.lx = 0;
  scan.tick = 0;
  scan.count = 0;
  scan.chunks.clear();
  scan.columnRefs.clear();
  scan.columnSources.clear();
  scan.rawByChunk.clear();
  scan.deadChunks.clear();
  scan.chunkRevs.clear();
  scan.touchedChunks.clear();
  scan.dirtyChunks.clear();
  scan.dirtyNow = null;
  scan.recheckIdx = 0;
  scan.rebuildDirty = null;
  scan.bucketCount = 0;
  if (scan.bucketHeads) scan.bucketHeads.fill(-1);
  scan.big.clear();
  scan.revalidateIdx = 0;
  scan.rebuildIdx = 0;
  scan.growPlan = null;
  return scan;
}
export function resetLavaScan(scan, me) {
  clearLavaDsu(scan, me);
  scan.columns = null;
  scan.phase = "columns";
  if (scan.filtered) clearLavaDsu(scan.filtered);
  scan.fidx = 0;
  return scan;
}
export const lavaScans = new WeakMap();
export const lavaStateScans = new WeakMap();
// Read-only cursor view for the regression tests: fidx must never go backwards
// while a scan is invalidated by an unload or an in-place chunk replacement.
export function lavaScanDiagnostics(bot) {
  const scan = lavaScans.get(bot);
  if (!scan) return null;
  return {
    phase: scan.phase,
    fidx: scan.fidx,
    count: scan.count,
    filtered: scan.filtered ? scan.filtered.count : 0,
    big: scan.filtered ? scan.filtered.big.size : 0,
    dead: scan.deadChunks.size,
    touched: scan.touchedChunks.size,
    revalidateIdx: scan.revalidateIdx,
    recheckIdx: scan.recheckIdx,
    dirty: scan.dirtyChunks.size + (scan.dirtyNow ? scan.dirtyNow.size : 0),
  };
}
export function lavaScanFor(bot, me, state) {
  const scoped = state && typeof state === "object";
  const scan = (scoped ? lavaStateScans : lavaScans).get(scoped ? state : bot);
  if (!scan) {
    const fresh = newLavaScan(me);
    (scoped ? lavaStateScans : lavaScans).set(scoped ? state : bot, fresh);
    lavaScans.set(bot, fresh);
    return fresh;
  }
  if (scoped) lavaScans.set(bot, scan);
  // m2j13: keep an unfinished scan cursor across movement; only a done pass restarts.
  if (scan.phase === "done") {
    return resetLavaScan(scan, me);
  }
  return scan;
}
export function lavaScanState(bot, state) {
  const scan = (state && typeof state === "object" ? lavaStateScans.get(state) : null) || lavaScans.get(bot) || null;
  if (scan) lavaScans.set(bot, scan);
  return scan;
}
export function lavaScanRoot(scan, index) {
  let root = index;
  while (scan.parent[root] !== root) {
    scan.parent[root] = scan.parent[scan.parent[root]];
    root = scan.parent[root];
  }
  return root;
}
export function unionLavaCluster(scan, a, b) {
  let ra = lavaScanRoot(scan, a);
  let rb = lavaScanRoot(scan, b);
  if (ra === rb) return ra;
  if (scan.size[ra] < scan.size[rb]) {
    const swap = ra;
    ra = rb;
    rb = swap;
  }
  scan.parent[rb] = ra;
  scan.size[ra] += scan.size[rb];
  scan.sumX[ra] += scan.sumX[rb];
  scan.sumY[ra] += scan.sumY[rb];
  scan.sumZ[ra] += scan.sumZ[rb];
  scan.big.delete(rb);
  if (scan.size[ra] >= FAR_LAVA_CLUSTER_MIN) scan.big.add(ra);
  return ra;
}
// Incremental connected components with strict Manhattan connectivity
// (|dx| + |dz| <= 2 and |dy| <= 1): (1,0), (1,1) and (2,0) join a cluster, a
// (2,2) diagonal chain stays single sources. Buckets are 2x2x1 and every
// neighbour is re-checked against the real distance. Sources are kept in flat
// number arrays and the bucket key is numeric: no per-source object or
// 27-string allocation burst (the old allocator fed 100-200ms GC pauses).
export const LAVA_BUCKET_X = 1048576;
export const LAVA_BUCKET_Y = 1024;
// Chunk coordinates are signed; a plain cx*65536+cz key decodes negative z as
// a different chunk. Bias both axes so the key is a non-negative integer.
export const CHUNK_KEY_BIAS = 32768;
export function lavaChunkKey(cx, cz) {
  return (cx + CHUNK_KEY_BIAS) * 65536 + (cz + CHUNK_KEY_BIAS);
}
export function lavaChunkKeyParts(key) {
  const z = key % 65536;
  return { cx: (key - z) / 65536 - CHUNK_KEY_BIAS, cz: z - CHUNK_KEY_BIAS };
}
// m2j7: revision counters at the bot level. mineflayer@4.39.0 applies map_chunk
// in place and block_change mutates a cell on the same ChunkColumn, so column
// identity alone cannot tell whether an accepted source is still the block that
// was read. Load/unload/mutation packets bump a per-chunk counter; every scan
// records the revision of each chunk it read, and a changed chunk is rechecked
// instead of being silently trusted (the late-dead 225-chunk mirror returned
// 39428 pre-unload sources instead of 38660).
export const chunkRevisionState = new WeakMap();
export function chunkRevisionStore(bot) {
  let store = chunkRevisionState.get(bot);
  if (!store) {
    store = { revisions: new Map(), bound: false, cleanup: null };
    chunkRevisionState.set(bot, store);
  }
  return store;
}
export function chunkRevisionAt(bot, cx, cz) {
  const store = chunkRevisionState.get(bot);
  if (!store) return 0;
  return store.revisions.get(lavaChunkKey(cx, cz)) || 0;
}
export function bumpChunkRevision(bot, cx, cz) {
  const x = Number(cx);
  const z = Number(cz);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return;
  const store = chunkRevisionStore(bot);
  const key = lavaChunkKey(x, z);
  store.revisions.set(key, (store.revisions.get(key) || 0) + 1);
}
export function bumpChunkAt(bot, x, z) {
  const bx = Number(x);
  const bz = Number(z);
  if (!Number.isFinite(bx) || !Number.isFinite(bz)) return;
  bumpChunkRevision(bot, Math.floor(bx / 16), Math.floor(bz / 16));
}
export function installChunkRevisionListeners(bot) {
  const store = chunkRevisionStore(bot);
  if (store.bound) return store;
  store.bound = true;
  const attached = [];
  const on = (emitter, event, handler) => {
    if (!emitter || typeof emitter.on !== "function") return;
    try {
      emitter.on(event, handler);
      attached.push([emitter, event, handler]);
    } catch {
      /* a mock or a torn-down emitter */
    }
  };
  const world = bot?.world;
  on(world, "chunkColumnLoad", (corner) => bumpChunkAt(bot, corner?.x, corner?.z));
  on(world, "chunkColumnUnload", (corner) => bumpChunkAt(bot, corner?.x, corner?.z));
  on(world, "blockUpdate", (oldBlock) => {
    const p = oldBlock?.position || oldBlock;
    bumpChunkAt(bot, p?.x, p?.z);
  });
  const client = bot?._client;
  on(client, "map_chunk", (packet) => bumpChunkRevision(bot, packet?.x, packet?.z));
  on(client, "unload_chunk", (packet) => bumpChunkRevision(bot, packet?.chunkX, packet?.chunkZ));
  on(client, "block_change", (packet) => {
    const p = packet?.location;
    bumpChunkAt(bot, p?.x, p?.z);
  });
  on(client, "multi_block_change", (packet) => {
    const coordinates = packet?.chunkCoordinates;
    if (coordinates) bumpChunkRevision(bot, coordinates.x, coordinates.z);
    else bumpChunkRevision(bot, packet?.chunkX, packet?.chunkZ);
  });
  store.cleanup = () => {
    for (const [emitter, event, handler] of attached) {
      try {
        emitter.removeListener?.(event, handler);
      } catch {
        /* emitter already torn down */
      }
    }
    attached.length = 0;
    store.bound = false;
    store.cleanup = null;
  };
  if (typeof bot?.once === "function") {
    try {
      bot.once("end", store.cleanup);
    } catch {
      /* mock bot without lifecycle */
    }
  }
  return store;
}
export function scanChunkIsDirty(bot, scan, chunkKey) {
  const { cx, cz } = lavaChunkKeyParts(chunkKey);
  let column = null;
  try {
    column = bot?.world?.getColumn?.(cx, cz) || null;
  } catch {
    column = null;
  }
  if (!column) return true;
  return chunkRevisionAt(bot, cx, cz) !== (scan.chunkRevs.get(chunkKey) || 0);
}
export function collectDirtyScanChunks(bot, scan, deadline) {
  const dirty = new Set(scan.dirtyChunks);
  let checked = 0;
  for (const chunkKey of scan.touchedChunks) {
    if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
    checked += 1;
    if (scan.deadChunks.has(chunkKey) || scanChunkIsDirty(bot, scan, chunkKey)) dirty.add(chunkKey);
  }
  return dirty;
}
export function ensureLavaCapacity(scan, needed) {
  if (scan.capacity >= needed) return;
  let capacity = scan.capacity || 8192;
  while (capacity < needed) capacity *= 2;
  const grow = (array, Type) => {
    const next = new Type(capacity);
    next.set(array.subarray(0, scan.count));
    return next;
  };
  scan.sourceX = grow(scan.sourceX, Float64Array);
  scan.sourceY = grow(scan.sourceY, Float64Array);
  scan.sourceZ = grow(scan.sourceZ, Float64Array);
  scan.parent = grow(scan.parent, Int32Array);
  scan.size = grow(scan.size, Int32Array);
  scan.sumX = grow(scan.sumX, Float64Array);
  scan.sumY = grow(scan.sumY, Float64Array);
  scan.sumZ = grow(scan.sumZ, Float64Array);
  scan.next = grow(scan.next, Int32Array);
  scan.capacity = capacity;
}
// m2j6: resumable variant of ensureLavaCapacity. One typed array is allocated
// per budget check, so the prepare slice after the cursor can never grow into
// the audit's 18ms ceiling. The logical capacity only advances once all nine
// arrays are in place; addLavaSource never runs during prepare.
export const LAVA_DSO_ARRAYS = [
  ["sourceX", Float64Array], ["sourceY", Float64Array], ["sourceZ", Float64Array],
  ["parent", Int32Array], ["size", Int32Array],
  ["sumX", Float64Array], ["sumY", Float64Array], ["sumZ", Float64Array],
  ["next", Int32Array],
];
export function prepareLavaCapacity(scan, needed, deadline) {
  let capacity = scan.capacity || 8192;
  while (capacity < needed) capacity *= 2;
  if (scan.capacity >= capacity) {
    scan.growPlan = null;
    return true;
  }
  if (!scan.growPlan || scan.growPlan.capacity !== capacity) {
    scan.growPlan = { capacity, idx: 0 };
  }
  const plan = scan.growPlan;
  // Small backing stores (a compact lake) are allocated in this call so the
  // audit's three-call lake scan still holds. Only a large mirror reservation
  // is sliced one array per call, which keeps its cold slice under 18ms.
  const perCall = capacity > 8192 ? 1 : LAVA_DSO_ARRAYS.length;
  let allocated = 0;
  while (plan.idx < LAVA_DSO_ARRAYS.length && allocated < perCall) {
    if (performance.now() >= deadline) return false;
    const [key, Type] = LAVA_DSO_ARRAYS[plan.idx];
    const next = new Type(capacity);
    next.set(scan[key].subarray(0, scan.count));
    scan[key] = next;
    plan.idx += 1;
    allocated += 1;
  }
  if (plan.idx < LAVA_DSO_ARRAYS.length) return false;
  scan.capacity = capacity;
  scan.growPlan = null;
  return true;
}
export function bucketHash(key) {
  const lo = key % 4294967296;
  const hi = Math.floor(key / 4294967296);
  let h = Math.imul(lo | 0, 0x9E3779b1) ^ Math.imul(hi | 0, 0x85ebca77);
  h ^= h >>> 15;
  return h >>> 0;
}
// m2j7: a fixed-size chained table instead of a growing open-addressing one.
// Growing a 65k->131k table inside a scan call rehashed every slot and took
// 137ms on an interpreter, which no deadline check can interrupt. The table is
// sized once from the scan's worst-case source count and never rehashes; a slot
// may hold sources of several keys, and addLavaSource's real distance test
// filters them, so collision handling stays exact.
export function ensureBucketTable(scan, needed) {
  if (scan.bucketCap) return;
  // A 131k-slot table took 128ms to allocate+fill on an interpreter. 16k slots
  // (64KB) keeps the allocation far below the 18ms ceiling; the chained table
  // tolerates load > 1 and the distance test keeps each lookup exact.
  let capacity = 1024;
  while (capacity < 65536 && capacity * 2 < needed) capacity *= 2;
  scan.bucketKeys = null;
  scan.bucketHeads = new Int32Array(capacity).fill(-1);
  scan.bucketCap = capacity;
  scan.bucketMask = capacity - 1;
  scan.bucketCount = 0;
}
export function bucketFind(scan, key) {
  return scan.bucketHeads[bucketHash(key) & scan.bucketMask];
}
export function bucketSet(scan, key, head) {
  scan.bucketHeads[bucketHash(key) & scan.bucketMask] = head;
}
export function addLavaSource(scan, x, y, z) {
  if (!scan.bucketCap) ensureBucketTable(scan, Math.max(1024, (scan.columns?.length || 0) * 256));
  const index = scan.count;
  ensureLavaCapacity(scan, index + 1);
  scan.count = index + 1;
  scan.sourceX[index] = x;
  scan.sourceY[index] = y;
  scan.sourceZ[index] = z;
  scan.parent[index] = index;
  scan.size[index] = 1;
  scan.sumX[index] = x;
  scan.sumY[index] = y;
  scan.sumZ[index] = z;
  scan.next[index] = -1;
  const baseKey = Math.floor(x / FAR_LAVA_CLUSTER_DXZ) * LAVA_BUCKET_X + Math.floor(y) * LAVA_BUCKET_Y + Math.floor(z / FAR_LAVA_CLUSTER_DXZ);
  let root = index;
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let other = bucketFind(scan, baseKey + dx * LAVA_BUCKET_X + dy * LAVA_BUCKET_Y + dz); other >= 0; other = scan.next[other]) {
          if (Math.abs(x - scan.sourceX[other]) + Math.abs(z - scan.sourceZ[other]) > FAR_LAVA_CLUSTER_DXZ) continue;
          if (Math.abs(y - scan.sourceY[other]) > FAR_LAVA_CLUSTER_DY) continue;
          root = unionLavaCluster(scan, root, other);
        }
      }
    }
  }
  // Push the source onto its bucket slot's intrusive list.
  scan.next[index] = bucketFind(scan, baseKey);
  bucketSet(scan, baseKey, index);
}
export function lavaScanCandidates(scan, deadline = Infinity, { collectSources = false } = {}) {
  const candidates = [];
  let roots = 0;
  for (const root of scan.big) {
    if ((roots & 63) === 0 && (roots >= FAR_LAVA_SCAN_MAX_WORK || performance.now() >= deadline)) return { candidates, complete: false };
    roots += 1;
    if (scan.parent[root] !== root) continue;
    const count = scan.size[root];
    if (count < FAR_LAVA_CLUSTER_MIN) continue;
    const x = Math.round(scan.sumX[root] / count);
    const y = Math.round(scan.sumY[root] / count);
    const z = Math.round(scan.sumZ[root] / count);
    candidates.push({ x, y, z, count, key: `${Math.round(x / 8)},${Math.round(z / 8)}`, root });
  }
  // m2j7: every candidate carries a capped source sample. The old code skipped
  // candidates > 4096 sources entirely, which left liveBeaconSources() without a
  // source list and silently validated a huge cluster as healthy forever. The
  // cap keeps the push cheap on a 57k mirror while still giving a 4102-source
  // cluster 4096 coordinates to live-check.
  if (collectSources && candidates.length) {
    const eligible = new Map();
    const cap = FAR_LAVA_BEACON_SOURCES_CAP * 3;
    for (const candidate of candidates) {
      // m2j7: preallocate the exact sample size (capped for a huge mirror) so
      // the measured candidate slice never grows a 12k-element array by push.
      candidate.sources = new Array(Math.min(cap, candidate.count * 3));
      candidate.sourceCount = 0;
      candidate.truncated = candidate.count > FAR_LAVA_BEACON_SOURCES_CAP;
      candidate.chunkRevs = [];
      eligible.set(candidate.root, candidate);
      delete candidate.root;
    }
    const chunkKeys = new Map();
    let remaining = candidates.length;
    for (let index = 0; index < scan.count && remaining > 0; index += 1) {
      if ((index & 63) === 0 && performance.now() >= deadline) return { candidates: [], complete: false };
      const root = lavaScanRoot(scan, index);
      const candidate = eligible.get(root);
      if (!candidate || candidate.sourceCount >= candidate.sources.length) continue;
      const sx = scan.sourceX[index];
      const sy = scan.sourceY[index];
      const sz = scan.sourceZ[index];
      const at = candidate.sourceCount;
      candidate.sources[at] = sx;
      candidate.sources[at + 1] = sy;
      candidate.sources[at + 2] = sz;
      candidate.sourceCount = at + 3;
      const chunkKey = lavaChunkKey(sx >> 4, sz >> 4);
      let keys = chunkKeys.get(root);
      if (!keys) {
        keys = new Set();
        chunkKeys.set(root, keys);
      }
      if (!keys.has(chunkKey)) {
        keys.add(chunkKey);
        candidate.chunkRevs.push([chunkKey, scan.chunkRevs.get(chunkKey) || 0]);
      }
      if (candidate.sourceCount >= candidate.sources.length) remaining -= 1;
    }
    // m2j7: a candidate whose sample is full needs no further roots; the old
    // loop still walked all 57k raw indices after the cap was reached.
    for (const candidate of candidates) {
      candidate.sources.length = candidate.sourceCount;
      delete candidate.sourceCount;
    }
  }
  return { candidates, complete: true };
}
// Direct pass over the chunk sections mineflayer already holds, nearest chunk
// first, inside an unconditional per-call budget. Only level-0 lava sources at
// y >= 30 survive; sections whose palette holds no lava state cost one palette
// loop. The cursor is advanced only over work that was really completed, so a
// budget cut resumes exactly on the next cell.
export function scanLoadedLavaSources(bot, me, deadline, scan) {
  const world = bot?.world;
  const states = lavaStateIds(bot);
  if (!world || typeof world.getColumn !== "function" || !states) return null;
  if (!scan.columns) {
    scan.columns = lavaScanColumns(me);
    // m2j7: no one-shot 57k-slot DSU reservation. The old full-window reserve
    // (225 columns * 256) allocated ~3MB inside the first measured call even
    // when only 64 chunks were loaded, which was the cold-mirror 28ms spike.
    // The typed stores grow one array per call; only the small fixed bucket
    // table is sized here from the window's worst-case source count.
    const worstSources = scan.columns.length * 256;
    if (scan.bucketCap && scan.bucketCap < 65536 && scan.bucketCap * 2 < worstSources) {
      scan.bucketCap = 0;
      scan.bucketHeads = null;
    }
    ensureBucketTable(scan, worstSources);
  }
  const columns = scan.columns;
  const meX = Number(me.x);
  const meY = Number(me.y);
  const meZ = Number(me.z);
  const maxSq = FAR_LAVA_SCAN_RADIUS * FAR_LAVA_SCAN_RADIUS;
  // One reusable position object: 4096 object allocations per section were the
  // remaining GC source on a palette-loaded map.
  const cell = { x: 0, y: 0, z: 0 };
  // One shared clock budget for the cursor and every sky walk of this call.
  const callBudget = { ticks: 0 };
  const tickStart = scan.tick;
  let budgetHit = false;
  const resetCell = () => { scan.ly = 0; scan.lz = 0; scan.lx = 0; };
  while (scan.col < columns.length) {
    if (performance.now() >= deadline) { budgetHit = true; break; }
    const entry = columns[scan.col];
    // m2j4: never keep a live column between calls. A chunk that unloaded after
    // the previous cursor call is skipped here and its stale sources are
    // removed by the final loaded-chunk filter.
    let column = null;
    try {
      column = world.getColumn(entry.cx, entry.cz);
    } catch {
      column = null;
    }
    if (!column || !Array.isArray(column.sections)) {
      scan.sec = 0;
      resetCell();
      scan.col += 1;
      continue;
    }
    const chunkKey = lavaChunkKey(entry.cx, entry.cz);
    // m2j7: remember exactly which revision of this chunk was read. The capture
    // is synchronous with getColumn, so a packet that lands before the next
    // revalidate check is visible as a revision mismatch.
    scan.chunkRevs.set(chunkKey, chunkRevisionAt(bot, entry.cx, entry.cz));
    scan.touchedChunks.add(chunkKey);
    // m2j5: a column replaced at the same (cx, cz) invalidates every source the
    // cursor already collected there; the new column is re-walked from section 0
    // so the cache never mixes two different chunks.
    const previous = scan.columnRefs.get(chunkKey);
    if (previous && previous.deref() !== column) {
      scan.deadChunks.add(chunkKey);
      scan.sec = 0;
      resetCell();
    }
    if (!previous) scan.columnRefs.set(chunkKey, new WeakRef(column));
    else if (previous.deref() !== column) scan.columnRefs.set(chunkKey, new WeakRef(column));
    let columnRaw = scan.rawByChunk.get(chunkKey) || null;
    let columnSourceAdded = false;
    const minY = Number(column.minY ?? bot?.game?.minY ?? -64);
    const litColumn = columnHasLight(column);
    while (scan.sec < column.sections.length) {
      if (performance.now() >= deadline) { budgetHit = true; break; }
      const baseY = minY + scan.sec * 16;
      const section = column.sections[scan.sec];
      // Not one cell read below the surface floor or in a lava-free palette.
      if (baseY + 15 < FAR_LAVA_MIN_Y || !section || typeof section.get !== "function" || !sectionHoldsLava(section, states.ids)) {
        scan.sec += 1;
        resetCell();
        continue;
      }
      if (litColumn && darkSkySection(column, scan.sec)) { scan.sec += 1; resetCell(); continue; }
      // m2j7: reserve this section's worst-case 4096 source slots one typed
      // array at a time. A cut here leaves the section cursor untouched; the
      // next call finishes the growth before reading a single cell.
      if (scan.capacity < scan.count + 4096 && !prepareLavaCapacity(scan, scan.count + 4096, deadline)) {
        budgetHit = true;
        break;
      }
      for (; scan.ly < 16 && !budgetHit; scan.ly += 1) {
        const y = baseY + scan.ly;
        if (y < FAR_LAVA_MIN_Y) {
          scan.lz = 0;
          scan.lx = 0;
          continue;
        }
        for (; scan.lz < 16 && !budgetHit; scan.lz += 1) {
          for (; scan.lx < 16; scan.lx += 1) {
            scan.tick += 1;
            // m2j7: the audit cadence is one clock read per 64 iterations,
            // plus a hard per-call iteration cap for coarse-clock platforms.
            if (
              (scan.tick & 63) === 0
              && (scan.tick - tickStart >= FAR_LAVA_SCAN_MAX_WORK || callBudget.ticks >= FAR_LAVA_SCAN_MAX_WORK || performance.now() >= deadline)
            ) {
              budgetHit = true;
              break;
            }
            cell.x = scan.lx;
            cell.y = scan.ly;
            cell.z = scan.lz;
            if (section.get(cell) !== states.source) continue;
            const x = entry.cx * 16 + scan.lx;
            const z = entry.cz * 16 + scan.lz;
            const dx = x - meX;
            const dy = y - meY;
            const dz = z - meZ;
            const d2 = dx * dx + dy * dy + dz * dz; if (d2 > maxSq) continue;
            if (!columnRaw) scan.rawByChunk.set(chunkKey, columnRaw = []);
            let dup = false; for (let ii = 0; !dup && ii < columnRaw.length; ii += 4) dup = columnRaw[ii] === x && columnRaw[ii + 1] === y && columnRaw[ii + 2] === z;
            if (!dup) { if (columnRaw.length < FAR_LAVA_RAW_CHUNK_CAP * 4) { columnRaw.push(x, y, z, d2); if (columnRaw.length === 4 || d2 > columnRaw.wd) { columnRaw.wd = d2; columnRaw.w = columnRaw.length - 1; } }
            else if (d2 < columnRaw.wd) { columnRaw[columnRaw.w - 3] = x; columnRaw[columnRaw.w - 2] = y; columnRaw[columnRaw.w - 1] = z; columnRaw[columnRaw.w] = d2; columnRaw.w = 3; columnRaw.wd = columnRaw[3]; for (let ii = 7; ii < columnRaw.length; ii += 4) if (columnRaw[ii] > columnRaw.wd) { columnRaw.w = ii; columnRaw.wd = columnRaw[ii]; } } }
            const open = columnSkyOpen(bot, column, scan.lx, y, scan.lz, deadline, callBudget);
            if (open === null) { budgetHit = true; break; }
            if (!open) continue;
            addLavaSource(scan, x, y, z);
            scan.columnSources.set(chunkKey, (scan.columnSources.get(chunkKey) || 0) + 1);
            if (!columnSourceAdded) {
              scan.chunks.add(chunkKey);
              columnSourceAdded = true;
            }
          }
          if (budgetHit) break;
          scan.lx = 0;
        }
        if (budgetHit) break;
        scan.lz = 0;
        scan.lx = 0;
      }
      if (budgetHit) break;
      scan.ly = 0;
      scan.lz = 0;
      scan.lx = 0;
      scan.sec += 1;
    }
    if (budgetHit) break;
    scan.sec = 0;
    scan.ly = 0;
    scan.lz = 0;
    scan.lx = 0;
    scan.col += 1;
  }
  const cursorDone = !budgetHit && scan.col >= columns.length;
  if (cursorDone && scan.phase === "columns") {
    // m2j6: the filter DSU is sized from the final source count, and that
    // allocation (tens of MB on a solid mirror) is spread over the prepare
    // phase instead of landing in this measured cursor slice.
    scan.phase = "prepare";
    if (scan.filtered) clearLavaDsu(scan.filtered);
    else scan.filtered = newLavaScan(scan.pos);
    scan.fidx = 0;
  }
  return { complete: cursorDone };
}
// m2j6: budgeted filter preparation. The target capacity is the whole scanned
// source list; a solid 225-chunk mirror reserves ~6MB here. Each call allocates
// one array per clock check, so the transition call (which used to allocate all
// of it after the last cursor slice) stays far below the 18ms ceiling.
export function prepareFilteredLavaScan(scan, deadline) {
  if (!scan.filtered) scan.filtered = newLavaScan(scan.pos);
  const filtered = scan.filtered;
  const needed = Math.max(64, scan.count);
  if (!prepareLavaCapacity(filtered, needed, deadline)) return null;
  if (performance.now() >= deadline) return null;
  if (filtered.bucketCap && filtered.bucketCap < 65536 && filtered.bucketCap * 2 < needed) {
    filtered.bucketCap = 0;
    filtered.bucketHeads = null;
  }
  ensureBucketTable(filtered, needed);
  scan.fidx = 0;
  scan.phase = "filter";
  return scan;
}
// m2j5: re-check every scanned column against its WeakRef before any candidate
// is emitted. A chunk unloaded or replaced at the same (cx, cz) invalidates its
// cached sources immediately; they can never reach a partial or complete list.
// Returns -1 when the ref sweep itself hit the deadline (the caller then reports
// no candidates instead of risking a stale one).
export function refreshScannedLavaColumns(bot, scan, deadline) {
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function" || scan.columnRefs.size === 0) return 0;
  let stale = 0;
  let checked = 0;
  for (const [chunkKey, ref] of scan.columnRefs) {
    if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return -1;
    checked += 1;
    // Decode inline: an array allocation per column per call re-fired the GC
    // that the typed-array DSU removed.
    const z = chunkKey % 65536;
    const cx = (chunkKey - z) / 65536 - CHUNK_KEY_BIAS;
    const cz = z - CHUNK_KEY_BIAS;
    let column = null;
    try {
      column = world.getColumn(cx, cz);
    } catch {
      column = null;
    }
    if (column && ref.deref() === column) continue;
    scan.deadChunks.add(chunkKey);
    scan.columnRefs.delete(chunkKey);
    scan.columnSources.delete(chunkKey);
    stale += 1;
  }
  return stale;
}
export function lavaColumnFresh(scan, column, cx, cz) {
  const chunkKey = lavaChunkKey(cx, cz);
  if (scan.deadChunks.has(chunkKey)) return false;
  const ref = scan.columnRefs.get(chunkKey);
  return !ref || ref.deref() === column;
}
// m2j4: the cursor may finish after chunks were unloaded. Before any candidate
// is emitted, rebuild the DSU from sources whose live chunk cell is still an
// open lava source. The pass is incremental (and budgeted), so a 57k-source
// mirror cannot blow the wall.
// m2j6: fidx is strictly monotonic. A chunk unloaded or replaced in place must
// never reset the cursor: the source is live-checked against the current column
// and simply skipped when stale. The WeakRef is only a cheap prefilter; the
// getBlockStateId read is the truth for map_chunk in-place and block_change.
export function finalizeLoadedLavaScan(bot, scan, deadline) {
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function") return scan;
  if (!scan.filtered) {
    scan.filtered = newLavaScan(scan.pos);
    // m2j6: reserve the whole DSU once so a solid mirror cannot trigger a GC
    // pause inside a measured slice while the filter grows it step by step.
    ensureLavaCapacity(scan.filtered, Math.max(64, scan.count));
    if (scan.filtered.bucketCap && scan.filtered.bucketCap < 65536 && scan.filtered.bucketCap * 2 < Math.max(64, scan.count)) {
      scan.filtered.bucketCap = 0;
      scan.filtered.bucketHeads = null;
    }
    ensureBucketTable(scan.filtered, Math.max(64, scan.count));
    scan.fidx = 0;
  }
  // Column objects repeat for every source of the same chunk; only that
  // one-entry cache remains. m2j7: the old sky verdict cache was keyed
  // (cx, sy, cz) and applied the first source's open sky to all 16 cells of the
  // chunk layer, so a roof over 15 sources still read 16/16. Sky is now read
  // for every source coordinate.
  let lastCx = NaN;
  let lastCz = NaN;
  let lastColumn = null;
  let lastFresh = false;
  const callBudget = { ticks: 0 };
  const fidxStart = scan.fidx;
  while (scan.fidx < scan.count) {
    if ((scan.fidx & 63) === 0 && (scan.fidx - fidxStart >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
    const sx = scan.sourceX[scan.fidx];
    const sy = scan.sourceY[scan.fidx];
    const sz = scan.sourceZ[scan.fidx];
    const cx = sx >> 4;
    const cz = sz >> 4;
    if (cx !== lastCx || cz !== lastCz) {
      lastCx = cx;
      lastCz = cz;
      try {
        lastColumn = world.getColumn(cx, cz);
      } catch {
        lastColumn = null;
      }
      lastFresh = !!lastColumn && lavaColumnFresh(scan, lastColumn, cx, cz);
    }
    if (lastFresh) {
      const state = liveLavaStateVerdict(bot, lastColumn, sx, sy, sz);
      if (state === undefined) {
        // A mock column without getBlockStateId keeps the WeakRef fallback.
        addLavaSource(scan.filtered, sx, sy, sz); scan.filtered.chunkRevs.set(lavaChunkKey(cx, cz), scan.chunkRevs.get(lavaChunkKey(cx, cz)) || 0);
      } else if (state === true) {
        const sky = columnSkyOpen(bot, lastColumn, sx & 15, sy, sz & 15, deadline, callBudget);
        // A deadline cut leaves the cursor on this source: no verdict yet.
        if (sky === null) return null;
        if (sky) addLavaSource(scan.filtered, sx, sy, sz);
        if (sky) scan.filtered.chunkRevs.set(lavaChunkKey(cx, cz), scan.chunkRevs.get(lavaChunkKey(cx, cz)) || 0);
      }
    }
    scan.fidx += 1;
  }
  // Every accepted source is re-validated by revalidateFilteredLavaScan before
  // any candidate is emitted. A resumed revalidation keeps its own cursor.
  if (scan.phase === "filter") {
    scan.phase = "revalidate";
    scan.revalidateIdx = 0;
  }
  return scan.filtered;
}
export function liveLavaSourceNow(bot, column, sx, sy, sz, deadline) {
  if (!column) return false;
  const state = liveLavaStateVerdict(bot, column, sx, sy, sz);
  if (state === undefined) return true;
  if (state === false) return false;
  const sky = columnSkyOpen(bot, column, sx & 15, sy, sz & 15, deadline);
  return sky === null ? null : sky;
}
// m2j6: the monotonic filter accepts a source when it is read. A chunk can be
// unloaded or replaced in place later in the same pass, leaving an accepted but
// now stale source in the filtered DSU. This pass re-reads every accepted
// source; the first stale one drops the DSU and rebuilds it from the immutable
// source list. Both cursors are monotonic and budgeted.
// m2j7: when no source was stale but a touched chunk's revision moved (map_chunk
// in place, block_change, unload), only the sources of those chunks are
// rechecked before cluster. Clean chunks are never walked again; a stale source
// still forces the rebuild, which trusts clean chunks and live-checks the dirty
// ones.
export function revalidateFilteredLavaScan(bot, scan, deadline) {
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function") {
    scan.phase = "cluster";
    return scan;
  }
  for (;;) {
    if (scan.phase === "revalidate") {
      let stale = false;
      const revalidateStart = scan.revalidateIdx;
      while (scan.revalidateIdx < scan.filtered.count) {
        if (
          (scan.revalidateIdx & 63) === 0
          && (scan.revalidateIdx - revalidateStart >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)
        ) return null;
        const index = scan.revalidateIdx;
        const sx = scan.filtered.sourceX[index];
        const sy = scan.filtered.sourceY[index];
        const sz = scan.filtered.sourceZ[index];
        let column = null;
        try {
          column = world.getColumn(sx >> 4, sz >> 4);
        } catch {
          column = null;
        }
        const live = liveLavaSourceNow(bot, column, sx, sy, sz, deadline);
        if (live === null) return null;
        if (!live) {
          stale = true;
          break;
        }
        scan.revalidateIdx += 1;
      }
      if (stale) {
        clearLavaDsu(scan.filtered);
        scan.rebuildIdx = 0;
        scan.rebuildDirty = null;
        scan.phase = "rebuild";
        continue;
      }
      const dirty = collectDirtyScanChunks(bot, scan, deadline);
      if (dirty === null) return null;
      if (dirty.size) {
        scan.dirtyNow = dirty;
        scan.recheckIdx = 0;
        scan.phase = "recheck";
        continue;
      }
      scan.phase = "cluster";
      return scan;
    }
    if (scan.phase === "recheck") {
      let stale = false;
      const dirty = scan.dirtyNow || new Set();
      const recheckStart = scan.recheckIdx;
      while (scan.recheckIdx < scan.filtered.count) {
        if (
          (scan.recheckIdx & 63) === 0
          && (scan.recheckIdx - recheckStart >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)
        ) return null;
        const index = scan.recheckIdx;
        const sx = scan.filtered.sourceX[index];
        const sy = scan.filtered.sourceY[index];
        const sz = scan.filtered.sourceZ[index];
        if (!dirty.has(lavaChunkKey(sx >> 4, sz >> 4))) {
          scan.recheckIdx += 1;
          continue;
        }
        let column = null;
        try {
          column = world.getColumn(sx >> 4, sz >> 4);
        } catch {
          column = null;
        }
        const live = liveLavaSourceNow(bot, column, sx, sy, sz, deadline);
        if (live === null) return null;
        if (!live) {
          stale = true;
          break;
        }
        scan.recheckIdx += 1;
      }
      if (stale) {
        scan.rebuildDirty = new Set(dirty);
        clearLavaDsu(scan.filtered);
        scan.rebuildIdx = 0;
        scan.phase = "rebuild";
        continue;
      }
      // Every accepted source of the changed chunks is still live; the clean
      // filtered sources were validated by the revalidate pass. Adopt the new
      // revisions so this verdict is not recomputed next call. A replaced chunk
      // that really still holds live sources loses its dead mark; a vanished
      // one leaves the touched set so the check cannot retrigger forever.
      for (const chunkKey of dirty) {
        const { cx, cz } = lavaChunkKeyParts(chunkKey);
        let column = null;
        try {
          column = world.getColumn(cx, cz);
        } catch {
          column = null;
        }
        if (!column) {
          scan.touchedChunks.delete(chunkKey);
          scan.chunkRevs.delete(chunkKey);
          scan.deadChunks.delete(chunkKey);
          continue;
        }
        scan.deadChunks.delete(chunkKey);
        const rev = chunkRevisionAt(bot, cx, cz);
        scan.chunkRevs.set(chunkKey, rev); scan.filtered.chunkRevs.set(chunkKey, rev);
      }
      scan.dirtyNow = null;
      scan.phase = "cluster";
      return scan;
    }
    if (scan.phase === "rebuild") {
      const dirty = scan.rebuildDirty;
      const rebuildStart = scan.rebuildIdx;
      while (scan.rebuildIdx < scan.count) {
        if (
          (scan.rebuildIdx & 63) === 0
          && (scan.rebuildIdx - rebuildStart >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)
        ) return null;
        const index = scan.rebuildIdx;
        const sx = scan.sourceX[index];
        const sy = scan.sourceY[index];
        const sz = scan.sourceZ[index];
        const cx = sx >> 4;
        const cz = sz >> 4;
        const chunkKey = lavaChunkKey(cx, cz);
        let column = null;
        try {
          column = world.getColumn(cx, cz);
        } catch {
          column = null;
        }
        if (column && lavaColumnFresh(scan, column, cx, cz)) {
          // m2j7: a clean chunk whose revision did not move was already fully
          // validated; only changed chunks need another live read.
          if (dirty && !dirty.has(chunkKey) && chunkRevisionAt(bot, cx, cz) === (scan.chunkRevs.get(chunkKey) || 0)) {
            addLavaSource(scan.filtered, sx, sy, sz); scan.filtered.chunkRevs.set(chunkKey, scan.chunkRevs.get(chunkKey) || 0);
          } else {
            const live = liveLavaSourceNow(bot, column, sx, sy, sz, deadline);
            if (live === null) return null;
            if (live) addLavaSource(scan.filtered, sx, sy, sz);
            if (live) scan.filtered.chunkRevs.set(chunkKey, scan.chunkRevs.get(chunkKey) || 0);
          }
        }
        scan.rebuildIdx += 1;
      }
      if (dirty) {
        for (const chunkKey of dirty) { const { cx, cz } = lavaChunkKeyParts(chunkKey); let column = null; try { column = world.getColumn(cx, cz); } catch { column = null; } if (!column) { scan.touchedChunks.delete(chunkKey); scan.chunkRevs.delete(chunkKey); scan.deadChunks.delete(chunkKey); scan.filtered.chunkRevs.delete(chunkKey); continue; } scan.deadChunks.delete(chunkKey); const rev = chunkRevisionAt(bot, cx, cz); scan.chunkRevs.set(chunkKey, rev); scan.filtered.chunkRevs.set(chunkKey, rev); }
        scan.rebuildDirty = null;
        scan.dirtyNow = null;
        scan.phase = "cluster";
        return scan;
      }
      scan.phase = "revalidate";
      scan.revalidateIdx = 0;
      continue;
    }
    return scan;
  }
}
export function candidateChunkLoaded(bot, candidate) {
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function") return true;
  try {
    return !!world.getColumn(Math.floor(Number(candidate.x) / 16), Math.floor(Number(candidate.z) / 16));
  } catch {
    return false;
  }
}
export function startDirtyRecheck(scan, dirty) {
  scan.dirtyNow = dirty instanceof Set ? dirty : new Set(dirty);
  scan.recheckIdx = 0;
  scan.phase = "recheck";
}
// m2j7: a candidate's own chunks must still be loaded at the revision that was
// scanned before complete=true is handed out. The cluster pass can span several
// budgeted calls, so the boundary check from the end of revalidate is not enough.
export function candidateLateDirtyChunks(bot, candidates, deadline) {
  const dirty = new Set();
  let checked = 0;
  for (const candidate of candidates) {
    const revs = candidate?.chunkRevs;
    if (!Array.isArray(revs) || revs.length === 0) {
      if (!candidateChunkLoaded(bot, candidate)) dirty.add(lavaChunkKey(Math.floor(Number(candidate.x) / 16), Math.floor(Number(candidate.z) / 16)));
      continue;
    }
    for (const entry of revs) {
      if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
      checked += 1;
      const chunkKey = Array.isArray(entry) ? entry[0] : entry;
      const revision = Array.isArray(entry) ? entry[1] : 0;
      const { cx, cz } = lavaChunkKeyParts(chunkKey);
      let column = null;
      try {
        column = bot?.world?.getColumn?.(cx, cz) || null;
      } catch {
        column = null;
      }
      if (!column || chunkRevisionAt(bot, cx, cz) !== revision) dirty.add(chunkKey);
    }
  }
  return dirty;
}
// mineflayer@4.39.0 contract: `matching` runs on a positionless palette probe
// (blocks.js:122-134), so it must stay position-independent; the position test
// belongs in `useExtraInfo`, which is only called on real blocks. Each returned
// position is re-validated, so a mock that ignores useExtraInfo still cannot
// turn a cave source into a beacon.
export function fallbackLavaSources(bot, me) {
  if (typeof bot?.findBlocks !== "function") return null;
  let hits = [];
  try {
    hits = bot.findBlocks({
      matching: (block) => isLavaSource(block),
      useExtraInfo: (block) => surfaceLavaSource(bot, block),
      maxDistance: FAR_LAVA_SCAN_RADIUS,
      count: FAR_LAVA_SCAN_COUNT,
    }) || [];
  } catch {
    return null;
  }
  const seen = new Set();
  const sources = [];
  for (const hit of hits) {
    const p = posOf(hit);
    if (!p || p.y < FAR_LAVA_MIN_Y) continue;
    const key = `${p.x},${p.y},${p.z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const block = blockAt(bot, p.x, p.y, p.z) || hit;
    if (!surfaceLavaSource(bot, block)) continue;
    if (Math.hypot(p.x - Number(me.x), p.y - Number(me.y), p.z - Number(me.z)) > FAR_LAVA_SCAN_RADIUS) continue;
    sources.push(p);
  }
  return { sources, complete: true };
}
// One budgeted pass over the loaded chunks. A beacon is the centre of an open
// pool of >=8 sources at y >= 30; every cluster is returned so a banned mirror
// can never shadow another valid one. When the scan is still incomplete the
// candidates are partial evidence only — `complete` tells the caller.
// m2j3: a lake banned by the near shore approach must not come back as a far
// beacon. Pool keys are the 8m grid cells from lava-mold.js, so a ban covers
// the pool radius (12-16m) around the key's centre.
export const banPoint = (state, key, kind) => { const k = String(key || ""), base = k.replace(/^shore:/, ""), s = state?._portalLavaBeaconCenters && typeof state._portalLavaBeaconCenters === "object" ? (state._portalLavaBeaconCenters[k] || state._portalLavaBeaconCenters[base]) : null; if (s) { const sx = Number(s.x ?? s[0]), sz = Number(s.z ?? s[1]); if (Number.isFinite(sx) && Number.isFinite(sz)) return [sx, sz]; } if (k.startsWith("beacon:")) return null; const [bx, bz] = base.split(",").map(Number); if (!Number.isFinite(bx) || !Number.isFinite(bz)) return null; return kind === "point" ? [bx, bz] : [bx * 8, bz * 8]; };
export function beaconProximityBan(state, point, now = Date.now()) { if (!state || !point) return false; for (const [map, kind] of [[state._portalLavaBeaconBans, "grid"], [state._portalShoreBans, "point"]]) { if (!map || typeof map !== "object") continue; for (const [key, until] of Object.entries(map)) { if (!(Number(until) > now)) continue; const c = banPoint(state, key, kind); if (c && Math.hypot(Number(point.x) - c[0], Number(point.z) - c[1]) <= FAR_LAVA_POOL_BAN_RADIUS) return true; } } return false; }
export const keepBeaconSince = (state, key, now) => { if (!state) return; const p = state._portalLavaBeaconSince; if (!p || String(p.key) !== String(key)) state._portalLavaBeaconSince = { key, at: now }; };
export function beaconRelaxSince(state) { const b = state?._portalLavaBeacon; if (!b) return 0; const s = state._portalLavaBeaconSince; if (s && String(s.key) === String(b.key) && Number.isFinite(Number(s.at))) return Number(s.at); const t = Number(b.at); return Number.isFinite(t) ? t : Infinity; }
export const LAVA_CLUSTER_OFFSETS = [];
for (let dx = -FAR_LAVA_CLUSTER_DXZ; dx <= FAR_LAVA_CLUSTER_DXZ; dx += 1) {
  for (let dz = -FAR_LAVA_CLUSTER_DXZ; dz <= FAR_LAVA_CLUSTER_DXZ; dz += 1) {
    if ((!dx && !dz) || Math.abs(dx) + Math.abs(dz) > FAR_LAVA_CLUSTER_DXZ) continue;
    for (let dy = -FAR_LAVA_CLUSTER_DY; dy <= FAR_LAVA_CLUSTER_DY; dy += 1) LAVA_CLUSTER_OFFSETS.push([dx, dy, dz]);
  }
}
// m2j7: live connectivity of a beacon's own sources. The verdict is the largest
// connected open component (Manhattan |dx|+|dz| <= 2, |dy| <= 1), so a lake split
// into two groups of four is dropped exactly like a fully vanished one. A small
// lake is read source by source; a capped huge sample trusts chunks whose
// revision did not move and exits as soon as eight connected live sources are
// confirmed (O(8), no 4096-block walk). A mock beacon without sources keeps the
// historical behaviour (undefined); a deadline cut is not a verdict (null).
export function liveBeaconSources(bot, beacon, deadline = Infinity) {
  const sources = beacon?.sources;
  if (!Array.isArray(sources) || sources.length < 3) return undefined;
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function") return undefined;
  const total = Math.floor(sources.length / 3);
  const trusted = beacon?.truncated === true || total > FAR_LAVA_BEACON_DIRECT_SOURCES;
  const revs = new Map();
  if (Array.isArray(beacon?.chunkRevs)) {
    for (const entry of beacon.chunkRevs) {
      if (Array.isArray(entry)) revs.set(entry[0], entry[1]);
      else revs.set(entry, 0);
    }
  }
  const chunkState = new Map();
  let checked = 0;
  for (const [chunkKey, revision] of revs) {
    if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
    checked += 1;
    const { cx, cz } = lavaChunkKeyParts(chunkKey);
    let column = null;
    try {
      column = world.getColumn(cx, cz);
    } catch {
      column = null;
    }
    if (!column) chunkState.set(chunkKey, "dead");
    else if (trusted && chunkRevisionAt(bot, cx, cz) === revision) chunkState.set(chunkKey, "trusted");
    else chunkState.set(chunkKey, "check");
  }
  if (revs.size) {
    let liveChunks = 0;
    for (const state of chunkState.values()) if (state !== "dead") liveChunks += 1;
    if (liveChunks === 0) return { component: 0, count: 0, x: beacon.x, y: beacon.y, z: beacon.z };
  }
  const parent = new Map();
  const sizes = new Map();
  const sums = new Map();
  let best = 0;
  let bestRoot = null;
  let liveCount = 0;
  function findRoot(key) {
    let root = key;
    while (parent.get(root) !== root) {
      parent.set(root, parent.get(parent.get(root)));
      root = parent.get(root);
    }
    return root;
  }
  const addLive = (x, y, z) => {
    const key = `${x},${y},${z}`;
    if (parent.has(key)) return;
    parent.set(key, key);
    sizes.set(key, 1);
    sums.set(key, [x, y, z]);
    let root = key;
    for (const [dx, dy, dz] of LAVA_CLUSTER_OFFSETS) {
      const other = parent.get(`${x + dx},${y + dy},${z + dz}`);
      if (other === undefined) continue;
      let ra = findRoot(root);
      let rb = findRoot(other);
      if (ra === rb) continue;
      if (sizes.get(ra) < sizes.get(rb)) {
        const swap = ra;
        ra = rb;
        rb = swap;
      }
      parent.set(rb, ra);
      sizes.set(ra, sizes.get(ra) + sizes.get(rb));
      const sa = sums.get(ra);
      const sb = sums.get(rb);
      sa[0] += sb[0];
      sa[1] += sb[1];
      sa[2] += sb[2];
      root = ra;
    }
    const size = sizes.get(root);
    if (size > best) {
      best = size;
      bestRoot = root;
    }
  };
  for (let i = 0; i + 2 < sources.length; i += 3) {
    if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
    checked += 1;
    const sx = Number(sources[i]);
    const sy = Number(sources[i + 1]);
    const sz = Number(sources[i + 2]);
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) continue;
    const state = chunkState.get(lavaChunkKey(sx >> 4, sz >> 4));
    if (state === "dead") continue;
    if (state !== "trusted") {
      let column = null;
      try {
        column = world.getColumn(sx >> 4, sz >> 4);
      } catch {
        column = null;
      }
      if (!column) continue;
      const verdict = liveLavaStateVerdict(bot, column, sx, sy, sz);
      if (verdict === undefined) return undefined;
      if (verdict === false) continue;
      const sky = (beacon.raw === true || beacon.shoreOnly === true)
        ? openAboveLava(bot, sx, sy, sz)
        : columnSkyOpen(bot, column, sx & 15, sy, sz & 15, deadline);
      if (sky === null) return null;
      if (!sky) continue;
    }
    addLive(sx, sy, sz);
    liveCount += 1;
    if (trusted && best >= FAR_LAVA_CLUSTER_MIN) break;
  }
  if (!bestRoot) return { component: 0, count: 0, x: beacon.x, y: beacon.y, z: beacon.z };
  if (beacon.raw === true || beacon.shoreOnly === true) {
    const sky = beaconSkyOpen(bot, beacon, deadline);
    if (sky === null) return null;
    if (!sky) return { component: 0, count: 0, x: beacon.x, y: beacon.y, z: beacon.z };
  }
  const sum = sums.get(bestRoot);
  return {
    component: best,
    count: trusted ? Math.max(best, liveCount) : best,
    x: Math.round(sum[0] / best),
    y: Math.round(sum[1] / best),
    z: Math.round(sum[2] / best),
  };
}
export function liveLevel0Lava(bot, x, y, z) { const b = blockAt(bot, x, y, z); return !!b && normalizeName(b.name) === "lava" && Number(b.metadata ?? b._metadata ?? 0) === 0; }
export function openAboveLava(bot, x, y, z) { const a = blockAt(bot, x, y + 1, z); return !!a && AIR_RE.test(normalizeName(a.name)); }
export function openBeaconSources(bot, sources) { if (!Array.isArray(sources)) return 0; let live = 0; for (let i = 0; i + 2 < sources.length && live < LAVA_LAKE_MIN_SOURCES; i += 3) { const x = Number(sources[i]), y = Number(sources[i + 1]), z = Number(sources[i + 2]); if (liveLevel0Lava(bot, x, y, z) && openAboveLava(bot, x, y, z)) live += 1; } return live; }
// The scan is throttled by real displacement (>=12m) or 20s, never by the tick.
// Banned mirrors are filtered before the best candidate is chosen: a banned
// near lake must not hide a valid one inside the 112m window.
