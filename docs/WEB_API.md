# WEB_API: REST и WebSocket show-сервиса

Show-сервис — Node-процесс на Linux-сервере без GUI. Он подключается к мосту плагина Paper и раздаёт:
- оверлей для OBS Browser Source;
- REST и WebSocket для сайта и приложения.

Код — `modules/show-service` (без зависимостей), запуск — `scripts/show-service.mjs`.

```
Paper 1.21.1 + MaincraftBridge ──ws://127.0.0.1:8765/bridge──► show-сервис (127.0.0.1:8790) ──► TLS-прокси (Caddy) ──► OBS, сайт, приложение
            (секрет моста)                     (роль app, один клиент)      (секрет API)          https:// и wss://
```

Плагин видит одного клиента — сервис. Зрители, OBS и сайт подключаются к сервису, а не к плагину:
- сотня вкладок сайта не нагружает главный поток Minecraft;
- токены сайта и оверлея подписаны другим секретом и к мосту плагина не подходят.

Версия API — `v1` (`/api/v1/…`), сервис — `maincraft-show 0.1.0`. В пределах `v1` поля только добавляются.

## 1. Запуск

```bash
node scripts/show-service.mjs --env /etc/maincraft/show.env
```

Параметры `--host` и `--port` сильнее файла. Переменные процесса сильнее файла `--env`. SIGINT и SIGTERM
останавливают сервис штатно: клиенты получают 1001, мост плагина закрывается. Ошибка конфигурации даёт код
выхода 2 и называет переменную, но не печатает значение.

Staging рядом с боевым сервером ставится одной командой:

```bash
sudo scripts/deploy-staging-linux.sh --accept-eula --start
```

Он ставит Paper на 25566, мост на 8767 и сервис на 8791 в `/opt/show-staging`. Порт 25565 не трогается: скрипт
проверяет его до и после (раздел 8).

### Настройки

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `SHOW_HTTP_HOST` | `127.0.0.1` | адрес HTTP и WS сервиса; наружу — через TLS-прокси |
| `SHOW_HTTP_PORT` | `8790` | порт HTTP и WS |
| `SHOW_API_SECRET` | — | секрет токенов API и оверлея, не меньше 32 байт; обязателен |
| `SHOW_BRIDGE_URL` | — | мост плагина, например `ws://127.0.0.1:8765/bridge`; обязателен |
| `MAINCRAFT_BRIDGE_SECRET` | — | секрет моста: сервис сам выпускает себе токен `app` и обновляет его на половине срока |
| `SHOW_BRIDGE_TOKEN` | — | вместо секрета моста — готовый токен роли `app` (сервис его не продлевает) |
| `SHOW_CORS_ORIGINS` | `*` | с каких сайтов браузер может звать REST, через запятую |
| `SHOW_WS_ORIGINS` | любые | с каких сайтов браузер может открыть WebSocket, через запятую |
| `SHOW_EVENTS_KEEP` | `500` | сколько последних событий хранит `/api/v1/events` (10–10000) |
| `SHOW_DIRECTOR` | `0` | `1` — ИИ-Директор в сервисе: в SHOW MODE ведёт мобов командами `control.director` (раздел 4.1) |
| `SHOW_DIRECTOR_SEED` | `show` | сид Директора и личностей мобов, до 64 символов |
| `SHOW_DIRECTOR_LABELS` | `1` | подписи над мобами (дебаг-метки): вид · действие · контрмера · ★ немезида |
| `SHOW_DIRECTOR_STRESS` | `0` | стресс: держать столько мобов (0–64); `0` — сколько и кого звать, решает Директор |
| `SHOW_DIRECTOR_MAX_ALIVE` | `30` | предел мобов Директора (1–64); у плагина свой — `director.max-alive` |
| `CE_LLM_PROVIDER` | `none` | LLM для реплик мобов (Система A): `none`, `anthropic`, `openai`, `ollama` |
| `CE_LLM_BASE_URL`, `CE_LLM_MODEL` | по провайдеру | адрес API и модель |
| `CE_LLM_KEY_ENV` | `OPUS_API_KEY` или `OPENAI_API_KEY` | имя переменной, в которой ключ; сам ключ в `.env` не пишите |
| `SHOW_LLM_TIMEOUT_MS` | `4000` | тайм-аут запроса к LLM |
| `SHOW_LLM_DEADLINE_MS` | `1500` | сколько реплика ждёт LLM; потом звучит фолбэк, а поздний ответ становится мыслью на карточке |

Значения по умолчанию рассчитаны на быструю модель. Если модель отвечает дольше дедлайна, реплики звучат
фолбэком. Если дольше тайм-аута, запросы считаются отказами, и после трёх подряд предохранитель на 30 с и дольше
выключает LLM.

Замер M10 на `claude-opus-5` через прокси (ответ 2.4–7.5 с), демо 90 с:

| Тайм-аут / дедлайн | Запросов | Реплик LLM | Реплик фолбэком |
|---|---|---|---|
| 4000 / 1500 (по умолчанию) | 7 | 0 | 37 |
| 12000 / 8000 | 25 | 21 | 22 |

В обоих случаях TPS 20. Клиент LLM шлёт не больше 20 запросов в минуту, сверх лимита реплики идут фолбэком.

`SHOW_API_SECRET` и `MAINCRAFT_BRIDGE_SECRET` обязаны различаться, иначе сервис не стартует. Иначе токен оверлея из
адреса OBS открыл бы мост плагина. Новый секрет:

```bash
node scripts/bridge-token.mjs --gen-secret
```

Файл `.env` держите с правами 600 и не коммитьте.

### Снаружи: TLS-прокси

Сервис слушает 127.0.0.1. Снаружи к нему ходят только через HTTPS. Пример для Caddy, где сертификат выпускается
сам, а WebSocket проксируется без настроек:

```
show.example.com {
	reverse_proxy 127.0.0.1:8790
}
```

Без своего домена OBS можно подключить через туннель:

```bash
ssh -L 8790:127.0.0.1:8790 user@server
```

После этого в OBS указывают `http://127.0.0.1:8790/overlay?token=…`.

## 2. Токены

Формат и проверка те же, что у моста плагина (`docs/CLOUD_ARCHITECTURE.md` §5.6): HMAC-SHA256, срок не больше
24 ч. Подпись — `SHOW_API_SECRET`.

| Роль | REST | WebSocket | Кому |
|---|---|---|---|
| `overlay` | чтение: `/state`, `/events` | каналы оверлея, без команд | OBS, публичные виджеты сайта |
| `tool` | чтение | все каналы, без команд | мониторинг, отладка |
| `app` | чтение и `POST /mode`, `POST /chaos` | все каналы и `control.*` | бэкенд сайта, приложение стримера |

Выпуск на сервере:

```bash
# адрес оверлея для OBS: только чтение
SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 12h --sub obs \
  --overlay-url https://show.example.com
```

```bash
# токен управления для бэкенда сайта
SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role app --ttl 24h --sub site
```

Токен `app` держите на сервере сайта. В браузер зрителей он попадать не должен: страница зрителя обращается к своему
бэкенду, а бэкенд — к сервису. `sub` различает выданные токены: лимит частоты считается на пару роль+`sub`.

## 3. REST

Общие правила:
- База — `/api/v1`. Ответы — JSON в UTF-8 с заголовком `cache-control: no-store`.
- Токен передаётся в `Authorization: Bearer <токен>`. Cookie не используются, поэтому `SHOW_CORS_ORIGINS=*`
  безопасен: чужой сайт не получит токен сам. Предзапрос `OPTIONS` отвечает 204.
- Тело запроса — JSON-объект до 16 КБ.
- Ответ команды — ack сервера как есть: `{ok: true, …}` или `{ok: false, reason}`. HTTP-статус выводится из `reason`,
  см. таблицу кодов.

### GET /api/v1/health

Без токена. Ответ 200, пока жив процесс: перезапуск сервиса не поднимет упавший плагин. Поле `ok` показывает, что
жива вся цепочка.

```json
{
  "ok": true,
  "live": true,
  "service": "maincraft-show",
  "version": "0.1.0",
  "uptimeS": 3600,
  "upstream": "open",
  "mode": { "mode": "clean", "label": "CLEAN RUN", "since": 1797050000000, "source": "welcome" },
  "clients": 3
}
```

| Поле | Смысл |
|---|---|
| `ok` | `true`, когда мост плагина открыт (`upstream === "open"`) |
| `upstream` | состояние моста плагина: `connecting`, `open`, `reconnecting`, `unauthorized`, `protocol_error`, `stopped` |
| `mode` | режим сервера, как его сообщил плагин; до первой связи — `clean` с `source: "startup"` |
| `clients` | подключено к WebSocket сервиса |

### GET /api/v1/state[?world=1]

Токен любой роли. Последнее известное состояние; с `world=1` в ответ добавляется список сущностей.

```json
{
  "mode": { "mode": "show", "label": "SHOW MODE", "since": 1797050100000, "source": "control" },
  "upstream": { "state": "open", "since": 1797050000000, "rttMs": 1, "reconnects": 0, "resumed": 0, "messages": 51234, "tokenExp": 1797093200 },
  "bot": { "username": "Streamer", "entityId": 7, "health": 18, "maxHealth": 20, "food": 17, "inventory": [], "curses": [] },
  "warden": null,
  "director": null,
  "telemetry": { "tps": 20, "mspt": { "p50": 1.9, "p95": 2.4, "p99": 3.1 }, "players": 1, "entities": 13, "mode": "show" },
  "world": { "ready": true, "tick": 73112, "count": 13, "entities": [{ "id": 7, "type": "player", "x": 0.5, "y": 64, "z": -3.25, "yaw": 90, "hp": 18, "maxHp": 20, "flags": 0 }] },
  "events": { "last": 42 },
  "clients": 3
}
```

`bot`, `warden`, `director` и `telemetry` — последние сообщения `bot.status`, `warden.state`, `director.state` и
`telemetry.server` от плагина, поля как в протоколе (`docs/CLOUD_ARCHITECTURE.md` §5.3). Пока плагин их не
присылал, они равны `null`. `flags` сущности — биты: 2 — моб хаоса, 4 — немезида, 8 — охотится на стримера,
16 — моб Директора.

С `SHOW_DIRECTOR=1` в ответе ещё `directorHost` — состояние Директора сервиса:

```json
{
  "enabled": true, "active": true, "seed": "show", "stress": 0, "labels": true,
  "director": { "menace": 0.62, "phase": "pressure", "alive": 14, "pending": 0, "squads": 3, "cheese": null, "adaptations": [], "tickMs": { "p50": 0.24, "p99": 2.9, "max": 7.5 } },
  "loopMs": { "p50": 1, "p99": 3, "max": 10, "n": 1200 },
  "lateMs": { "p50": 0, "p99": 1, "max": 4, "n": 1200 },
  "rttMs": { "p50": 23, "p99": 48.4, "max": 50, "n": 600 },
  "counts": { "activations": 1, "frames": 600, "acked": 600, "failed": {}, "terrain": 6, "personas": 230, "lines": 41, "errors": 0 },
  "engine": { "entities": 14, "lines": 41, "fallback": 41, "llmLines": 0, "llmLate": 0, "llmRequests": 0 },
  "llm": null,
  "lastError": null
}
```

`director` — то же, что `director.state` (раздел 4.1); `loopMs` — время шага Директора, `lateMs` — насколько тик
20 Гц позже срока, `rttMs` — кадр плагину и ответ; все за последние 60 с.

### GET /api/v1/events?after=&limit=&types=

Токен любой роли. Последние события сервиса для ленты на сайте. Опрос: передайте `after` = `last` из прошлого
ответа, придут только новые события.

| Параметр | По умолчанию | Смысл |
|---|---|---|
| `after` | `0` | вернуть события с `id > after` |
| `limit` | `100` | не больше 200 |
| `types` | все | типы через запятую, например `chaos.event,donation.event` |

```json
{
  "events": [
    { "id": 41, "at": 1797050101234, "t": "mode.state", "d": { "mode": "show", "label": "SHOW MODE", "since": 1797050101230, "source": "control" } },
    { "id": 42, "at": 1797050102000, "t": "chaos.event", "d": { "id": "r-17", "source": "site", "effect": "taunt", "status": "executed", "viewer": "Ann", "text": "держись" } }
  ],
  "last": 42,
  "oldest": 1
}
```

Типы событий:
- `chaos.event` — воздействие: `executed`, `failed` или `ended`;
- `persona.update` — карточка моба (Система A);
- `mode.state` — смена режима;
- `service.link` — состояние моста плагина `{state, code}`;
- `donation.event` — донат; его публикует сам сервис.

Если `after` меньше `oldest - 1`, часть событий уже вытеснена из кольца.

### POST /api/v1/mode

Роль `app`. Тело — `{"mode": "clean"}` или `{"mode": "show"}`. Команда уходит плагину (`control.mode`). Ответ —
его ack:

```json
{ "ok": true, "data": { "mode": "show", "label": "SHOW MODE", "since": 1797050101230, "source": "control", "changed": true } }
```

Повтор того же режима даёт `changed: false`. При переходе в `clean` плагин снимает всё, что внесли зрители и
Директор. Смена режима не переживает перезапуск плагина: после него режим снова из `config.yml`.

### POST /api/v1/chaos

Роль `app`, только в SHOW MODE. Воздействие на мир через плагин (`control.chaos`).

```json
{ "effect": "nemesis", "params": { "donor": "Ann", "kind": "zombie" }, "amount": 300, "source": "site" }
```

| Поле | Смысл |
|---|---|
| `effect` | обязательно, см. таблицу ниже |
| `params` | объект параметров воздействия; `donor` — ник зрителя для подписи |
| `amount` | сумма доната (число ≥ 0), если воздействие оплачено; `menace_surge` берёт из неё силу волны |
| `source` | `site` (по умолчанию), `app`, `donation`, `chat`, `vote`, `director`; иное заменяется на `site` |

В CLEAN RUN сервис отвечает 409 `clean_mode` сам и команду плагину не передаёт.

| `effect` | Что делает плагин | Отказы |
|---|---|---|
| `taunt` | реплика `params.text` в чат и надпись над ближайшим мобом на 4 с | — |
| `nemesis` | моб `params.kind` в кольце 14–24 блока вне взгляда стримера, с ником зрителя | `capacity`, `no_spot`, `peaceful` |
| `menace_surge` | волна из 1–4 мобов вне взгляда, сила — `amount` от 0.05 до 1 | `capacity`, `no_spot`, `peaceful` |
| `warden_lure` | вибрация между стримером и Варденом: Варден идёт к ней | `no_warden`, `warden_far`, `warden_busy` |
| `inventory_curse` | `params.variant`: `rotten_food` (еда гниёт на 45 с) или `shuffle_hotbar` | `unknown_variant` |
| `boss_mutation` | характер «босса» на `params.duration` с: `params.archetype` — `berserker`, `stalker` или `food_hunter` | `no_boss`, `unknown_archetype` |

Подробности — `docs/SERVER_PACK.md`. Исполненное воздействие приходит всем как `chaos.event` и попадает в
`/events`.

### Коды ответа

| HTTP | `reason` | Когда |
|---|---|---|
| 200 | — | успешно; тело — данные или ack `{ok: true}` |
| 204 | — | предзапрос CORS |
| 400 | `bad_json`, `bad_request`, `bad_mode` | тело не JSON-объект, нет `effect`, неизвестный режим |
| 401 | `no_token`, `malformed`, `too_long`, `bad_signature`, `expired`, `bad_role` | нет токена, токен испорчен, подписан чужим секретом или просрочен |
| 403 | `forbidden` | команда не от роли `app` |
| 404 | `not_found` | нет такого пути |
| 409 | `clean_mode` | воздействие в CLEAN RUN |
| 413 | `too_big` | тело больше 16 КБ |
| 422 | `offline`, `unknown_effect`, `capacity`, `no_spot`, `no_warden`… | плагин разобрал команду и отказал (`offline` — стримера нет на сервере) |
| 429 | `rate_limited` | больше 2 команд в секунду с одного токена (роль+`sub`) или у плагина |
| 500 | `service_error` | ошибка сервиса |
| 503 | `upstream_down` | мост плагина не открыт: команда не отправлялась |
| 504 | `timeout` | плагин не ответил за 5 с |

Повторять стоит при 429 (через секунду), 503 и 504. Остальные отказы окончательны.

### Пример: бэкенд сайта

```js
const SHOW = "https://show.example.com/api/v1";
const headers = { authorization: `Bearer ${process.env.SHOW_APP_TOKEN}`, "content-type": "application/json" };

const health = await (await fetch(`${SHOW}/health`)).json();
if (health.mode.mode === "show") {
  const r = await fetch(`${SHOW}/chaos`, { method: "POST", headers, body: JSON.stringify({ effect: "taunt", params: { text: "привет!", donor: "Ann" } }) });
  const ack = await r.json(); // {ok: true, target: …} или {ok: false, reason}
}

let after = 0;
setInterval(async () => {
  const r = await (await fetch(`${SHOW}/events?after=${after}&types=chaos.event,donation.event`, { headers })).json();
  after = r.last;
  for (const e of r.events) console.log(e.t, e.d);
}, 2000);
```

## 4. WebSocket

Путь — `/api/v1/bridge` (`wss://show.example.com/api/v1/bridge`). Протокол — Bridge Protocol v1, тот же, что у
плагина (`docs/CLOUD_ARCHITECTURE.md` §5):
- конверт `{v: 1, t, seq, tick, ts, d}` и `batch`;
- рукопожатие `hello` → `welcome`;
- `ping` и `pong`;
- `resume` после разрыва;
- `control.*` с `requestId` и `control.ack`;
- коды закрытия 4400, 4401, 4408.

Токены — роли сервиса, подписанные `SHOW_API_SECRET`. Сервис проходит ту же проверку совместимости, что плагин и
JS-хаб (`modules/bridge/conformance/conformance.mjs`, тест `modules/show-service/test/service.test.mjs`).

| Канал | Сообщения | Откуда | `overlay` | `app`, `tool` |
|---|---|---|---|---|
| `world` | `world.keyframe`, `world.delta` | мир плагина; сервис пересобирает его у себя | да | да |
| `bot` | `bot.status` | плагин | да | да |
| `warden` | `warden.state` | плагин | да | да |
| `director` | `director.state` | Директор сервиса (`SHOW_DIRECTOR=1`) или плагин | да | да |
| `persona` | `persona.update` | Директор сервиса (`SHOW_DIRECTOR=1`) или плагин | да | да |
| `chaos` | `chaos.event` | плагин | да | да |
| `mode` | `mode.state` | плагин; сервис зеркалит его режим | да | да |
| `donation` | `donation.event` | сам сервис | да | да |
| `telemetry` | `telemetry.server` | плагин | — | да |

Команды роли `app`:
- `control.mode` уходит плагину, ack приходит от него;
- `control.chaos` уходит плагину; в CLEAN RUN хаб сервиса отвечает `clean_mode` сам;
- `control.director` уходит плагину; в CLEAN RUN отказ `clean_mode`. С Директором в сервисе
  (`SHOW_DIRECTOR=1`) — отказ `service_director`: мобами Директора командует только он.

Источник воздействия проверяется по тому же белому списку, что в REST.

Минимальный клиент в браузере без библиотек:

```js
const ws = new WebSocket("wss://show.example.com/api/v1/bridge");
ws.onopen = () => ws.send(JSON.stringify({ v: 1, t: "hello", d: { proto: "mc-bridge/1", token: OVERLAY_TOKEN, role: "overlay", want: ["mode", "chaos", "donation", "bot"] } }));
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  for (const x of m.t === "batch" ? m.d : [m]) {
    if (x.t === "mode.state" || x.t === "welcome") showMode(x.d.mode);
    if (x.t === "chaos.event" && x.d.status === "executed") showChaos(x.d);
    if (x.t === "donation.event") showDonation(x.d);
  }
};
setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ v: 1, t: "ping", d: { ts: Date.now() } })), 5000);
```

Готовый клиент с переподключением, `resume` и миром — `modules/bridge/src/client.js`: ES-модуль без
зависимостей, работает в браузере и Node.

### 4.1 ИИ-Директор в сервисе (`SHOW_DIRECTOR=1`)

Директор (Система B, `modules/ai-director/live`) и личности мобов (Система A) работают в процессе сервиса, плагин
исполняет их приказы: зовёт мобов, ведёт их ванильным ИИ и pathfinder Paper, отдаёт срез рельефа и события. Протокол
приказов — `docs/CLOUD_ARCHITECTURE.md` §5.7.

- Директор включается только в SHOW MODE при живой связи с плагином и стримере на сервере. В CLEAN RUN или при
  обрыве сцена сбрасывается, мобов снимает сам плагин; матрица контрмер и память немезид остаются до следующего show.
- Цикл 20 Гц: мир моста → шаг Директора → кадр плагину (10 Гц) и запрос среза. Ответы плагина цикл не ждёт.
- Система A — отдельным таймером 4 Гц. LLM асинхронная: к дедлайну без ответа звучит детерминированный фолбэк.
  Зависший или медленный провайдер не задерживает ни цикл Директора, ни тик сервера (замер — стресс M10).

Вниз:

| Сообщение | Частота | Поля |
|---|---|---|
| `director.state` | 4 Гц | `menace` 0–1, `phase` (`scout`, `pressure`, `peak`, `relief`), `alive`, `pending` (ждут подтверждения плагина), `squads`, `cheese` (замеченный приём стримера или `null`), `adaptations` — последние 5 проб контрмер `{tactic, counter, outcome, reward}`, `tickMs`, `terrain`, `labels`, `stress`, `stats` |
| `persona.update` | все реплики; карточки без реплики не чаще 4/с | `entityId` (id сущности мира), `name`, `type`, `badge` (архетип), `emotion`, `emotionTitle`, `intent`, `intentTitle`, `traits`, `likes`, `hates`, `fears`, `thought`, `line`, `source` (`fallback`, `llm`, `card`) |

Подписи над мобами (`SHOW_DIRECTOR_LABELS=1`) — «вид · действие · контрмера ★»: красным — в бою, золотым — идёт
к точке, серым — стоит. Видны в игре и в OBS; для чистой картинки — `SHOW_DIRECTOR_LABELS=0`.

Плагин сам `director.state` и `persona.update` не публикует. Приложение (страницы «Директор» и «Стрим») видит
живого Директора, если подключено не к плагину, а к сервису: адрес `wss://…/api/v1/bridge` и токен роли `app`,
подписанный `SHOW_API_SECRET`. Мир, режим и воздействия идут через сервис так же.

Демо одной командой (изолированный Paper, бот-стример, подписи): `scripts/demo-director.sh --accept-eula`.

## 5. Оверлей для OBS

Адрес:

```
https://show.example.com/overlay?token=<токен overlay>
```

Он переадресует на `/m/stream-overlay/overlay.html?source=live&token=…`. Страница подключается к WebSocket того же
сервиса. Сервис отдаёт статикой только модули оверлея из `modules/`, без тестов, скрытых файлов и выхода за корень.

Настройки Browser Source:
- размер 1920×1080;
- FPS — «Custom», 60;
- «Shutdown source when not visible» выключено.

Параметр `stats=1` показывает FPS и P99 кадра в углу, для настройки сцены.

Оверлей показывает:
- радар мобов вокруг стримера;
- HUD (здоровье, голод, угроза Директора и фаза);
- Вардена;
- доску воздействий и реплики;
- карточки мобов;
- очередь донатов;
- плашку режима CLEAN RUN или SHOW MODE.

Если связи нет дольше 2 с, оверлей пишет «оверлей: нет связи с сервером», а при отказе токена (4401) — «оверлей:
токен не принят». Срок токена не больше 24 ч: перед стримом выпустите новый адрес.

## 6. Бенчмарк 60 FPS на Linux без GUI

```bash
scripts/bench-linux-overlay.sh
```

Команда собирает цепочку: эмулятор моста плагина → show-сервис → оверлей по `/overlay?token=…` в headless Chromium,
как его открывает OBS.

Сценарии:
- `live-nominal` — 20 мобов, 4 доната/с со всплесками, воздействие раз в 2 с;
- `live-heavy` — 100 мобов, 20 донатов/с, 2 воздействия/с.

Пороги:
- P99 работы кадра ≤ 16.67 мс;
- 0 кадров > 33.3 мс;
- FPS ≥ 58;
- 0 long tasks и 0 ошибок консоли;
- связь не рвалась;
- донатов и воздействий опубликовано столько же, сколько дошло до воркера оверлея и до виджетов;
- на радаре все сущности мира;
- ретрансляция плагин → сервис → клиент: P99 ≤ 250 мс.

Нужны Node.js 22+ и Playwright с Chromium:

```bash
npm install -g playwright && npx playwright install --with-deps chromium
```

На настоящем сервисе тот же замер кадров без эмулятора:

```bash
scripts/bench-linux-overlay.sh --url "http://127.0.0.1:8790/overlay?token=…" --seconds 30
```

Результаты — `docs/CLOUD_DELIVERY_REPORT.md` §10.3, JSON — `docs/bench/m9/`.

## 7. Безопасность

- Два секрета: мост плагина знает только сервис, токены сайта и OBS подписаны секретом API.
- Токен `overlay` в адресе OBS только читает. Команды — только `app`.
- Вне localhost — только `https://` и `wss://` через TLS-прокси. Сам сервис TLS не делает.
- Браузеры можно ограничить списком сайтов: `SHOW_WS_ORIGINS` для WebSocket, `SHOW_CORS_ORIGINS` для REST.
- Лимиты:
  - команды REST — 2 в секунду на токен;
  - `control.chaos` — 2 в секунду на сессию у плагина;
  - тело запроса — 16 КБ;
  - кадр WebSocket — 64 КБ.
- В логах сервиса нет секретов и токенов. Ошибки конфигурации называют переменную, но не значение.
- CLEAN RUN проверяется дважды:
  - сервис не передаёт воздействия плагину в `clean`;
  - плагин отклоняет их сам (`docs/INVARIANTS.md`, R9).

## 8. Staging рядом с боевым сервером

`scripts/deploy-staging-linux.sh` ставит отдельный стек и ничего не меняет в боевом:

| | Боевой | Staging |
|---|---|---|
| Minecraft | 25565, свой каталог и миры | 25566, `/opt/show-staging/paper`, мир `world-staging` |
| мост плагина | 8765 (по умолчанию) | 8767 |
| show-сервис | — | 8791 |
| службы | как настроено владельцем | `show-staging-paper`, `show-staging-show` (systemd) |

Проверки до установки:
- кто слушает 25565: PID и каталог процесса;
- свободны ли порты staging;
- не пересекается ли каталог staging с боевым;
- место на диске, память, Java 21+, Node 22+;
- SHA-256 сборки Paper 1.21.1-133.

`--dry-run` выполняет только эти проверки и печатает план и файлы (без секретов).

После установки скрипт сверяет, что на 25565 слушает тот же процесс, что и до: тот же PID и то же время старта.
Если процесс сменился, код выхода 3.

Службы staging работают с `ProtectSystem=strict` и `ReadWritePaths=/opt/show-staging`: писать вне своего каталога
они не могут. Порт 25565 скрипт запрещает всегда. Каталог, который не пуст и не помечен как staging, не
перезаписывается.
