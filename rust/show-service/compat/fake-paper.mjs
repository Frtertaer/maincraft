/**
 * «Плагин Paper» для проверок Директора без Minecraft: мост из modules/bridge с семантикой DirectorHost.java
 * (срез рельефа, кадр spawn/orders/despawn → ack, op clear, CLEAN RUN снимает мобов), мир 20 Гц со стримером 7.
 * Его используют director.compat.test.mjs и проверки веб-панели (modules/web-panel/test).
 */
import { startBridgeServer } from "../../../modules/bridge/src/server.js";
import { CELL } from "../../../modules/ai-director/live/terrain.js";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** Срез как у TerrainSlice.toJson(): ровный пол, стена вдоль z = 30 с проходом при |x| < 4. */
export function slice({ x0, z0, w, d, refY = 64 }) {
  const cls = new Uint8Array(w * d);
  const dy = new Int8Array(w * d);
  let reached = 0;
  for (let gz = 0; gz < d; gz++) {
    for (let gx = 0; gx < w; gx++) {
      const i = gz * w + gx;
      cls[i] = z0 + gz === 30 && Math.abs(x0 + gx) >= 4 ? CELL.wall : CELL.floor;
      if (cls[i] === CELL.floor) reached++;
    }
  }
  return { x0, z0, w, d, y: refY, reached, cls: b64(cls), dy: b64(new Uint8Array(dy.buffer)) };
}

/** Мост «как у плагина»: мир 20 Гц со стримером 7 и мобами Директора (флаг 16), control.director как в Java. */
export async function fakePaper({ secret }) {
  const st = { tick: 0, nextId: 1000, mobs: new Map(), events: [], frames: 0, terrains: 0, spawned: 0, endAll: 0, framesInClean: 0 };
  const streamer = { id: 7, type: "player", x: 0.5, y: 64, z: 0.5, yaw: 0, hp: 20, maxHp: 20, flags: 0 };
  let srv;
  const frame = (d) => {
    if (srv.hub.mode !== "show") st.framesInClean++;
    st.frames++;
    for (const id of d.despawn ?? []) st.mobs.delete(id);
    const spawned = [];
    const failed = [];
    for (const s of d.spawn ?? []) {
      if (st.mobs.size >= 32) {
        failed.push({ did: s.did, reason: "capacity" });
        continue;
      }
      const id = st.nextId++;
      st.mobs.set(id, { id, kind: s.kind, x: s.x, y: s.y, z: s.z, mode: "engage", goal: null });
      st.spawned++;
      spawned.push({ did: s.did, id });
    }
    const missing = [];
    for (const o of d.orders ?? []) {
      const m = st.mobs.get(o.id);
      if (!m) missing.push(o.id);
      else {
        m.mode = o.mode;
        if (o.mode === "move") m.goal = { x: o.x, z: o.z };
      }
    }
    return { ok: true, data: { spawned, failed, missing, alive: st.mobs.size, events: st.events.splice(0, 256), dirty: false } };
  };
  srv = await startBridgeServer({
    secret,
    controls: {
      "control.director": (d) => {
        if (d.op === "terrain") {
          st.terrains++;
          return { ok: true, data: slice(d) };
        }
        if (d.op === "clear") {
          st.mobs.clear();
          return { ok: true, data: { removed: 0 } };
        }
        if (d.op === "frame") return frame(d);
        return { ok: false, reason: "unknown_op" };
      },
    },
  });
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
      const tx = m.mode === "engage" ? streamer.x : m.goal?.x;
      const tz = m.mode === "engage" ? streamer.z : m.goal?.z;
      if (tx != null) {
        const dx = tx - m.x;
        const dz = tz - m.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 1e-6) {
          m.x += (dx / dist) * Math.min(dist, 0.12);
          m.z += (dz / dist) * Math.min(dist, 0.12);
        }
      }
    }
    const ents = [{ ...streamer }];
    for (const m of st.mobs.values()) ents.push({ id: m.id, type: m.kind, x: m.x, y: m.y, z: m.z, yaw: 0, hp: 20, maxHp: 20, flags: 16 });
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

