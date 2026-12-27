import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { flatYaml, readRules } from "../lib/rules.mjs";

test("YAML настроек Bukkit читается по ключам", () => {
  const y = flatYaml("# заметка\nspawn-limits:\n  monsters: 20\n  animals: 10\nworld-settings:\n  default:\n    list:\n    - a\n    entity-activation-range:\n      monsters: 32\n    mob-spawn-range: 8\n");
  assert.equal(y["spawn-limits.monsters"], "20");
  assert.equal(y["world-settings.default.entity-activation-range.monsters"], "32");
  assert.equal(y["world-settings.default.mob-spawn-range"], "8");
});

test("облегчённые настройки видны как отличия от обычной игры", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));
  fs.writeFileSync(path.join(dir, "server.properties"), "view-distance=5\nsimulation-distance=4\n");
  fs.writeFileSync(path.join(dir, "bukkit.yml"), "spawn-limits:\n  monsters: 20\n");
  const { diff } = readRules({ dir, difficulty: "normal", hardcore: false, nbtFrom: path.resolve("agent") });
  for (const s of ["view-distance: 5 вместо 10", "simulation-distance: 4 вместо 10", "spawn-limits.monsters: 20 вместо 70"]) assert.ok(diff.some((d) => d.includes(s)), s);
  assert.ok(diff.some((d) => d.startsWith("level.dat")), "без мира гейм-правила не считаются проверенными");
  fs.rmSync(dir, { recursive: true });
});
