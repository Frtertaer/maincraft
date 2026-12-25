/**
 * «Плагин Paper» для тестов Директора: мост из modules/bridge с той же семантикой control.director, что у
 * DirectorHost.java, — срез рельефа (op terrain), кадр (spawn, orders, despawn → ack с id, событиями мира и missing),
 * clear. В CLEAN RUN хаб отклоняет control.director сам (clean_mode), а при переходе в clean мобы Директора снимаются.
 */
import { startBridgeServer } from "../../../bridge/src/server.js";
import { CELL } from "../../../ai-director/live/terrain.js";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** Срез как у TerrainSlice.toJson(): ровный пол на refY, стена вдоль z = wallZ (с проходом при |x| < 4). */
function slice({ x0, z0, w, d, refY = 64, wallZ = 30 }) {
  const cls = new Uint8Array(w * d);
  const dy = new Int8Array(w * d);
  let reached = 0;
  for (let gz = 0; gz < d; gz++) {
    for (let gx = 0; gx < w; gx++) {
      const i = gz * w + gx;
      const x = x0 + gx;
      const z = z0 + gz;
      cls[i] = z === wallZ && Math.abs(x) >= 4 ? CELL.wall : CELL.floor;
      if (cls[i] === CELL.floor) reached++;
    }
  }
  return { x0, z0, w, d, y: refY, reached, cls: b64(cls), dy: b64(new Uint8Array(dy.buffer)) };
}

/**
 * Мир 20 Гц со стримером 7 и мобами Директора (флаг 16).
 * @param {string} secret секрет моста
 * @returns {Promise<{srv: object, st: object, close: () => Promise<void>}>} мост, счётчики и сцена, остановка
 */
export async function fakePaper(secret) {
  const st = { tick: 0, nextId: 1000, mobs: new Map(), events: [], frames: 0, terrains: 0, spawned: 0, despawned: 0, endAll: 0, tooMany: 0, maxSpawn: 0, maxOrders: 0, modes: {}, labels: new Map(), kinds: {} };
  const streamer = { id: 7, type: "player", x: 0.5, y: 64, z: 0.5, yaw: 0, hp: 20, maxHp: 20, flags: 0 };
  const frame = (d) => {
    const spawn = Array.isArray(d.spawn) ? d.spawn : [];
    const orders = Array.isArray(d.orders) ? d.orders : [];
    const despawn = Array.isArray(d.despawn) ? d.despawn : [];
    if (spawn.length > 8 || orders.length > 64 || despawn.length > 64) {
      st.tooMany++;
      return { ok: false, reason: "too_many" };
    }
    st.frames++;
    st.maxSpawn = Math.max(st.maxSpawn, spawn.length);
    st.maxOrders = Math.max(st.maxOrders, orders.length);
    for (const id of despawn) if (st.mobs.delete(id)) st.despawned++;
    const spawned = [];
    const failed = [];
    for (const s of spawn) {
      if (st.mobs.size >= 32) {
        failed.push({ did: s.did, reason: "capacity" });
        continue;
      }
      const id = st.nextId++;
      st.mobs.set(id, { id, kind: s.kind, x: s.x, y: s.y, z: s.z, hp: 20, mode: "engage", goal: null, speed: 1, cd: 0 });
      st.kinds[s.kind] = (st.kinds[s.kind] ?? 0) + 1;
      st.spawned++;
      spawned.push({ did: s.did, id });
    }
    const missing = [];
    for (const o of orders) {
      const m = st.mobs.get(o.id);
      if (!m) {
        missing.push(o.id);
        continue;
      }
      m.mode = o.mode;
      if (o.mode === "move") m.goal = { x: o.x, z: o.z };
      if (typeof o.speed === "number") m.speed = o.speed;
      if (typeof o.label === "string") st.labels.set(o.id, o.label);
      st.modes[o.mode] = (st.modes[o.mode] ?? 0) + 1;
    }
    const events = st.events.splice(0, 256);
    return { ok: true, data: { spawned, failed, missing, alive: st.mobs.size, events, dirty: false } };
  };
  const srv = await startBridgeServer({
    secret,
    controls: {
      "control.director": (d) => {
        if (d.op === "terrain") {
          st.terrains++;
          return { ok: true, data: slice(d) };
        }
        if (d.op === "clear") {
          const removed = st.mobs.size;
          st.mobs.clear();
          return { ok: true, data: { removed } };
        }
        if (d.op === "frame") return frame(d);
        return { ok: false, reason: "unknown_op" };
      },
    },
  });
  // как MaincraftBridgePlugin.modeChanged: в CLEAN RUN мобы Директора снимаются
  srv.hub.onMode((mode) => {
    if (mode === "clean") {
      st.endAll++;
      st.mobs.clear();
    }
  });
  const timer = setInterval(() => {
    st.tick++;
    srv.hub.tick = st.tick;
    streamer.x = 0.5 + Math.sin(st.tick / 60) * 3;
    streamer.z = 0.5 + Math.cos(st.tick / 60) * 3;
    for (const m of st.mobs.values()) {
      const tx = m.mode === "engage" ? streamer.x : m.mode === "move" && m.goal ? m.goal.x : null;
      const tz = m.mode === "engage" ? streamer.z : m.mode === "move" && m.goal ? m.goal.z : null;
      if (tx !== null) {
        const dx = tx - m.x;
        const dz = tz - m.z;
        const dist = Math.hypot(dx, dz);
        const v = Math.min(dist, 0.12 * m.speed);
        if (dist > 1e-6) {
          m.x += (dx / dist) * v;
          m.z += (dz / dist) * v;
        }
      }
      if (m.cd > 0) m.cd--;
      if (m.mode === "engage" && Math.hypot(streamer.x - m.x, streamer.z - m.z) < 1.6 && m.cd === 0) {
        m.cd = 20;
        st.events.push({ type: "bot_hurt", by: m.id, amount: 1.5, via: "melee" });
      }
    }
    const ents = [{ ...streamer }];
    for (const m of st.mobs.values()) ents.push({ id: m.id, type: m.kind, x: m.x, y: m.y, z: m.z, yaw: 0, hp: m.hp, maxHp: 20, flags: 16 });
    srv.hub.world(ents);
    if (st.tick % 10 === 0) srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: 20, maxHealth: 20, food: 20, inventory: [], curses: [] });
    srv.hub.flush();
    srv.hub.sweep();
  }, 50);
  return {
    srv,
    st,
    async close() {
      clearInterval(timer);
      await srv.close();
    },
  };
}
