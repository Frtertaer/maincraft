import { test } from "node:test";
import assert from "node:assert/strict";
import { startBridgeServer, issueToken } from "../src/server.js";
import { runConformance } from "../conformance/conformance.mjs";

const SECRET = "conformance-test-secret-0123456789-abcdef";

test("сервер моста на Node проходит проверку совместимости протокола (её же проходит Paper-плагин)", async () => {
  const known = new Set(["taunt", "nemesis", "warden_lure", "menace_surge", "inventory_curse", "boss_mutation"]);
  const srv = await startBridgeServer({
    secret: SECRET,
    controls: { "control.chaos": (d) => (known.has(d.effect) ? { ok: true } : { ok: false, reason: "unknown_effect" }) },
  });
  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    srv.hub.tick = tick;
    srv.hub.world([{ id: 1, type: "player", x: Math.sin(tick / 20), y: 64, z: 0, yaw: tick % 360, hp: 20, maxHp: 20, flags: 0 }]);
    if (tick % 20 === 0) srv.hub.publish("telemetry.server", { tps: 20, mspt: { p50: 1, p95: 2, p99: 3 }, players: 1, entities: 1 });
    srv.hub.flush();
    srv.hub.sweep();
  }, 50);
  try {
    const exp = Math.floor(Date.now() / 1000) + 600;
    const tokens = {
      app: issueToken(SECRET, { role: "app", exp }),
      operator: issueToken(SECRET, { role: "operator", exp }),
      overlay: issueToken(SECRET, { role: "overlay", exp }),
      tool: issueToken(SECRET, { role: "tool", exp }),
      foreign: issueToken("conformance-foreign-secret-0123456789abcdef", { role: "app", exp }),
    };
    const r = await runConformance({ url: srv.url, tokens });
    const failed = r.checks.filter((c) => !c.ok);
    assert.deepEqual(failed, [], JSON.stringify(failed, null, 2));
    assert.ok(r.checks.length >= 25, `проверок ${r.checks.length}`);
    assert.equal(r.pass, true);
    assert.equal(srv.hub.mode, "clean", "проверка вернула режим, с которым сервер стартовал");
  } finally {
    clearInterval(timer);
    await srv.close();
  }
});
