/**
 * Поток донатов для замеров оверлея: подписанные вебхуки в show-сервис, как от платёжной площадки. Донат проходит весь
 * путь сервиса — подпись, дедупликацию, модерацию — и одинаково идёт в сервис на Node и на Rust.
 */
import { randomBytes } from "node:crypto";
import { MAX_BATCH, sendWebhook } from "../../modules/donations/src/index.js";

/** Окно модератора в замере: по умолчанию оно 20 с, и тексты не успели бы дойти до оверлея за время замера. */
const TEXT_DELAY_SEC = 3;
/** Пауза между запросами: донаты за неё уходят пачкой, чтобы 20 донатов в секунду не упёрлись в лимит вебхука. */
const STEP_MS = 100;
const DELIVERY_MS = 800;
/** Тексты разные, иначе фильтр примет поток за рейд; числа пятизначные, чтобы среди них не было 1488. */
const text = (n) => `удачи на стриме! донат ${10_000 + n}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Секрет вебхука и настройки сервиса: очередь донатов включена, воздействия в игру из неё не идут. */
export function feedSettings() {
  const secret = randomBytes(32).toString("base64url");
  return { secret, env: { SHOW_DONATIONS: "1", SHOW_DONATIONS_WEBHOOK_SECRET: secret, SHOW_MODERATION_TTS_DELAY_SEC: String(TEXT_DELAY_SEC) } };
}

/**
 * Поток с этого момента и до stop(): dps донатов в секунду и всплеск burst донатов раз в burstEvery секунд; у двух из
 * трёх есть текст.
 * @returns {{cancel: () => void, stop: () => Promise<{sent: {donations: number, texts: number}, refused: string[]}>}}
 */
export function donationFeed(httpUrl, secret, { dps, burst = 0, burstEvery = 0 }) {
  const url = `${httpUrl}/api/v1/donations/webhook`;
  const t0 = performance.now();
  const sent = { donations: 0, texts: 0 };
  const refused = [];
  const inFlight = new Set();

  const donation = () => {
    const n = ++sent.donations;
    const message = n % 3 ? text(n) : "";
    if (message) sent.texts++;
    return { id: `feed-${n}`, user: `донатер ${n}`, amount: 50 + (n % 10) * 50, message };
  };
  const post = async (events) => {
    const { status, body } = await sendWebhook(url, secret, { events });
    if (body?.accepted !== events.length) refused.push(`HTTP ${status}: ${JSON.stringify(body)}`);
  };
  const step = () => {
    const t = (performance.now() - t0) / 1000;
    const due = Math.floor(t * dps) + (burstEvery ? Math.floor(t / burstEvery) * burst : 0);
    while (sent.donations < due) {
      const request = post(Array.from({ length: Math.min(due - sent.donations, MAX_BATCH) }, donation))
        .catch((e) => refused.push(String(e)))
        .finally(() => inFlight.delete(request));
      inFlight.add(request);
    }
  };
  const timer = setInterval(step, STEP_MS);
  const cancel = () => clearInterval(timer);
  return {
    cancel,
    /** Остановить и дождаться, пока всё отправленное, вместе с текстами, дойдёт до оверлея. */
    async stop() {
      cancel();
      await Promise.all(inFlight);
      await sleep(TEXT_DELAY_SEC * 1000 + DELIVERY_MS);
      return { sent, refused };
    },
  };
}
