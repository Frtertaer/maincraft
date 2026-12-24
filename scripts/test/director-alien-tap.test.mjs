// Перехват команд Директора в director-alien.mjs: заходы охотников (windup → lunge) и удары по стримеру. Плагин
// отдаёт в ack кадра события, накопленные до приказов этого кадра (DirectorHost.frame), поэтому удар относится к
// заходу, открытому до кадра, даже если в этом кадре мобу уже дан новый windup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tapDirector, fightShort, FIGHT_EXTRA, guarding, FIGHT_GUARD } from "../../server-pack/scripts/director-alien.mjs";

/** Поддельный upstream: ack каждого вызова — следующий из очереди. */
function fakeUpstream(acks) {
  const calls = [];
  return {
    calls,
    async control(type, data) {
      calls.push({ type, data });
      return acks.shift() ?? { ok: true, data: { events: [] } };
    },
  };
}
const frame = (orders) => ({ op: "frame", orders });
const ack = (events) => ({ ok: true, data: { events } });
const hit = (by, windup, amount = 2) => ({ type: "bot_hurt", via: "melee", by, amount, windup });

test("удар из рывка в ack кадра с новым windup — прошлому заходу, время — от его windup", async () => {
  let clock = 0;
  const up = fakeUpstream([ack([]), ack([]), ack([hit(7, 22, 2.5)]), ack([])]);
  const t = tapDirector(up, () => clock);
  await up.control("control.director", frame([{ id: 7, mode: "windup" }]));
  clock = 800;
  await up.control("control.director", frame([{ id: 7, mode: "lunge" }]));
  clock = 1300;
  // Директор уже начал новый заход, а удар из прошлого рывка пришёл только сейчас
  await up.control("control.director", frame([{ id: 7, mode: "windup" }]));
  clock = 1400;
  await up.control("control.director", frame([{ id: 7, mode: "windup" }]));

  const s = t.summary(10, 400);
  assert.equal(s.melee, 1);
  assert.equal(s.shortMs, 0, "время удара — от windup прошлого захода, а не нового");
  assert.deepEqual(s.list, [{ by: 7, amount: 2.5, windup: 22, sinceWindupMs: 1300 }]);
  const ep = t.episodes();
  assert.equal(ep.windups, 2);
  assert.equal(ep.lunged, 1);
  assert.equal(ep.hit, 1, "удар засчитан заходу с рывком");
  assert.equal(ep.missed.total, 0);
  assert.equal(ep.noLunge.total, 1, "новый заход ещё без рывка");
});

test("удар без захода, удары других видов, урон мобу и чужие команды", async () => {
  let clock = 0;
  const up = fakeUpstream([
    ack([hit(3, 15)]),
    ack([{ type: "bot_hurt", via: "arrow", by: 4, amount: 3 }, { type: "mob_hurt", id: 5, byBot: true }]),
    { ok: true, data: { slice: 1 } },
    ack([{ type: "mob_hurt", id: 5, byBot: true }, { type: "noise", kind: "step" }]),
  ]);
  const t = tapDirector(up, () => clock);
  await up.control("control.director", frame([{ id: 5, mode: "move" }]));
  await up.control("control.director", frame([{ id: 5, mode: "windup", look: { x: 1, y: 2, z: 3 } }]));
  await up.control("control.director", { op: "terrain" });
  clock = 300;
  await up.control("control.director", frame([{ id: 5, mode: "windup" }]));

  const s = t.summary(10, 400);
  assert.equal(s.melee, 1);
  assert.equal(s.noOrder, 1, "моб 3 не получал windup — время не определено");
  assert.deepEqual(s.other, { arrow: 1 });
  assert.equal(t.tap.frames, 3, "terrain — не кадр");
  assert.equal(t.tap.looks, 1);
  assert.deepEqual(t.tap.modes, { move: 1, windup: 2 });
  assert.deepEqual(t.tap.events, { bot_hurt: 2, mob_hurt: 2, noise: 1 });
  const [ep] = t.tap.episodes;
  assert.equal(t.tap.episodes.length, 1, "windup подряд — один заход");
  assert.equal(ep.hurtWindup, 1, "удар по мобу до его стойки не в счёт, в стойке — в счёт");
  t.restore();
  await up.control("control.director", frame([{ id: 5, mode: "lunge" }]));
  assert.equal(t.tap.frames, 3, "после restore перехвата нет");
});

test("рывок в последнюю секунду окна без удара — «в конце окна», рывок после окна не считается", async () => {
  let clock = 0;
  const up = fakeUpstream([]);
  const t = tapDirector(up, () => clock);
  await up.control("control.director", frame([{ id: 1, mode: "windup" }, { id: 2, mode: "windup" }]));
  clock = 9500;
  await up.control("control.director", frame([{ id: 1, mode: "lunge" }]));
  clock = 10500;
  await up.control("control.director", frame([{ id: 2, mode: "lunge" }]));
  const ep = t.episodes(10000);
  assert.equal(ep.windups, 2);
  assert.equal(ep.lunged, 1, "рывок моба 2 приказан после конца окна");
  assert.deepEqual(ep.missed, { total: 1, late: 1, botHitMob: 0, untouched: 0 });
  assert.deepEqual(ep.noLunge, { total: 1, botHitMob: 0 });
});

test("окно боя продлевается, только когда заходов или ударов мало для проверок", () => {
  assert.equal(fightShort({ windups: 3, lunges: 1 }, 1), null);
  assert.equal(fightShort({ windups: 12, lunges: 8 }, 6), null);
  // прогон 7b1cd21, повтор 4: один заход за 120 с
  assert.equal(fightShort({ windups: 1, lunges: 1 }, 1), "windups");
  // прогон 7b1cd21, повтор 3: три рывка, все сбиты кулаком стримера
  assert.equal(fightShort({ windups: 3, lunges: 3 }, 0), "hits");
  assert.equal(fightShort({ windups: 0, lunges: 0 }, 0), "windups+lunges+hits");
  assert.equal(fightShort(undefined, undefined), "windups+lunges+hits");
  assert.deepEqual(FIGHT_EXTRA, { seconds: 60, max: 2 });
});

test("стример отбивается через раз по FIGHT_GUARD, начиная с защиты", () => {
  const g = FIGHT_GUARD.seconds;
  assert.equal(guarding(0), true);
  assert.equal(guarding(g - 0.1), true);
  assert.equal(guarding(g), false);
  assert.equal(guarding(2 * g - 0.1), false);
  assert.equal(guarding(2 * g), true);
  assert.equal(guarding(-1), true);
  // за окно 120 с — поровну защиты и затишья
  let on = 0;
  for (let s = 0; s < 120; s += 0.25) if (guarding(s)) on++;
  assert.equal(on, 240);
});
