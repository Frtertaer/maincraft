import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRevoked, RevocationList } from "../src/revocation.js";

test("файл отзыва: jti по строке, через запятую и пробел, комментарии; мусор считается, но не роняет", () => {
  const { ids, invalid } = parseRevoked("# отозваны\nobs-main-2026\n\n leaked-token-01 , second_token_02   # после утечки\nshort\nс-кириллицей-1\r\nobs-main-2026\n");
  assert.deepEqual([...ids].sort(), ["leaked-token-01", "obs-main-2026", "second_token_02"]);
  assert.equal(invalid, 2);
  assert.deepEqual(parseRevoked("").ids.size, 0);
});

function fakeFs() {
  const files = new Map();
  let clock = 1;
  return {
    write(path, text) {
      files.set(path, { text, mtimeMs: clock++ });
    },
    remove(path) {
      files.delete(path);
    },
    statSync(path) {
      const f = files.get(path);
      if (!f) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { mtimeMs: f.mtimeMs, size: Buffer.byteLength(f.text) };
    },
    readFileSync(path) {
      const f = files.get(path);
      if (!f) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return f.text;
    },
  };
}

test("список отзыва: окружение и файл; refresh отдаёт только новые jti; пропавший файл не снимает отзыв", () => {
  const fs = fakeFs();
  const logs = [];
  const list = new RevocationList({ ids: ["from-env-0001"], file: "/srv/revoked", fs, log: (l) => logs.push(l) });
  assert.equal(list.has("from-env-0001"), true);
  assert.deepEqual(list.refresh(), [], "файла ещё нет");
  assert.equal(list.status().file, "missing");

  fs.write("/srv/revoked", "obs-a-000001\nfrom-env-0001\n");
  assert.deepEqual(list.refresh(), ["obs-a-000001"], "jti из окружения не считается новым");
  assert.deepEqual(list.refresh(), [], "файл не менялся");
  assert.equal(list.has("obs-a-000001"), true);

  fs.write("/srv/revoked", "obs-a-000001\nobs-b-000002\nnot ok\n");
  assert.deepEqual(list.refresh(), ["obs-b-000002"]);
  assert.deepEqual(list.status(), { fromEnv: 1, file: "ok", fromFile: 2, invalid: 2 });

  // файл удалили: последний прочитанный список действует, в журнале — почему
  fs.remove("/srv/revoked");
  assert.deepEqual(list.refresh(), []);
  assert.equal(list.has("obs-b-000002"), true);
  assert.equal(list.status().file, "missing");
  assert.ok(logs.some((l) => /не читается — действует последний прочитанный список \(2\)/.test(l)), logs.join("\n"));

  // снять отзыв — убрать строку из файла
  fs.write("/srv/revoked", "obs-b-000002\n");
  assert.deepEqual(list.refresh(), []);
  assert.equal(list.has("obs-a-000001"), false);
  assert.equal(list.has("obs-b-000002"), true);

  const off = new RevocationList();
  assert.deepEqual(off.refresh(), []);
  assert.equal(off.has("anything-0001"), false);
  assert.equal(off.status().file, "off");
});
