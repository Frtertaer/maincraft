/**
 * Опрос YouTube Live Chat (сеть, вне Системы B) с интервалом pollingIntervalMillis из ответа и отсевом повторов.
 * Разбор сообщений — parseYouTube (src/adapters/youtube.js).
 */
import { YOUTUBE_API, parseYouTube } from "../src/adapters/youtube.js";

/**
 * Опрос чата трансляции. Интервал — pollingIntervalMillis из ответа (YouTube требует его соблюдать).
 * @param {object} o
 * @param {string} o.liveChatId
 * @param {string} [o.apiKey] ключ API (или token — OAuth)
 * @param {string} [o.token]
 * @param {Function} o.fetch
 * @param {(fn: Function, ms: number) => any} [o.setTimer] setTimeout (в тестах — ручной таймер)
 * @param {(e: object) => void} o.onEvent
 * @param {(s: string, info?: object) => void} [o.onStatus]
 */
export class YouTubeChatPoller {
  constructor({ liveChatId, apiKey = null, token = null, fetch, setTimer = (fn, ms) => setTimeout(fn, ms), onEvent, onStatus = () => {}, api = YOUTUBE_API, memberPrice, rates }) {
    if (!liveChatId || !(apiKey || token)) throw new Error("YouTube: нужны liveChatId и apiKey или token");
    Object.assign(this, { liveChatId, apiKey, token, fetch, setTimer, onEvent, onStatus, api, opts: { memberPrice, rates } });
    this.pageToken = null;
    this.stopped = false;
    this.seen = new Set();
    this.received = 0;
    this.polls = 0;
  }

  url() {
    const q = new URLSearchParams({ liveChatId: this.liveChatId, part: "snippet,authorDetails", maxResults: "2000" });
    if (this.pageToken) q.set("pageToken", this.pageToken);
    if (this.apiKey) q.set("key", this.apiKey);
    return `${this.api}/liveChat/messages?${q}`;
  }

  /** Один опрос; возвращает задержку до следующего, мс. */
  async poll() {
    this.polls++;
    const r = await this.fetch(this.url(), this.token ? { headers: { Authorization: `Bearer ${this.token}` } } : {});
    if (!r.ok) {
      this.onStatus("error", { status: r.status });
      return 10000;
    }
    const res = await r.json();
    this.pageToken = res.nextPageToken ?? this.pageToken;
    for (const e of parseYouTube(res, this.opts)) {
      if (this.seen.has(e.id)) continue;
      this.seen.add(e.id);
      if (this.seen.size > 20000) this.seen.delete(this.seen.values().next().value);
      this.received++;
      this.onEvent(e);
    }
    return Math.max(1000, Number(res.pollingIntervalMillis) || 5000);
  }

  start() {
    this.onStatus("polling");
    const loop = async () => {
      if (this.stopped) return;
      let wait = 10000;
      try {
        wait = await this.poll();
      } catch (err) {
        this.onStatus("error", { message: String(err?.message ?? err) });
      }
      if (!this.stopped) this.timer = this.setTimer(loop, wait);
    };
    return loop();
  }

  stop() {
    this.stopped = true;
    this.onStatus("stopped");
  }
}
