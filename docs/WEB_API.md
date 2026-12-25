# WEB_API: REST и WebSocket show-сервиса

Show-сервис — Node-процесс на Linux-сервере без GUI. Он подключается к мосту плагина Paper и раздаёт:
- оверлей для OBS Browser Source;
- REST и WebSocket для сайта и приложения;
- очередь донатов: вебхук, Boosty, DonationAlerts, эмулятор (раздел 9).

Код — `modules/show-service` (без зависимостей), запуск — `scripts/show-service.mjs`.

```
Paper 1.21.1 + MaincraftBridge ──ws://127.0.0.1:8765/bridge──► show-сервис (127.0.0.1:8790) ──► TLS-прокси (Caddy) ──► OBS, сайт, приложение
            (секрет моста)                (роль operator, один клиент)      (секрет API)          https:// и wss://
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

На уже работающий боевой сервер сервис ставится службой `maincraft-show` на 8790, а плагин — в `plugins/` сервера:

```bash
sudo scripts/deploy-show-linux.sh --prod-dir /srv/minecraft
```

Сервер скрипт не перезапускает: плагин и секрет моста тот подхватит при своём перезапуске, а
`deploy-show-linux.sh --check` подтвердит цепочку сервер ↔ плагин ↔ сервис (`docs/SERVER_PACK.md`, раздел 4).

### Сервис на Rust

`rust/crates/show` — тот же сервис одной программой: те же настройки, адреса, ответы, события и файлы. Обе реализации
проходят одни и те же тесты (раздел 9.7). Node ему нужен только для ИИ-Директора (раздел 4.1).

```bash
cargo build --release -p maincraft-show --manifest-path rust/Cargo.toml
rust/target/release/maincraft-show --env /etc/maincraft/show.env
```

Для сборки нужны Rust 1.97 и компилятор C (криптография TLS). Две переменные есть только у него:
- `SHOW_STATIC_ROOT` — каталог `modules/` с оверлеем; по умолчанию ищется рядом с запуском и с программой;
- `SHOW_DIRECTOR_NODE` — программа Node 22 для процесса Директора; по умолчанию `node` из `PATH`.

### Настройки

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `SHOW_HTTP_HOST` | `127.0.0.1` | адрес HTTP и WS сервиса; наружу — через TLS-прокси |
| `SHOW_HTTP_PORT` | `8790` | порт HTTP и WS |
| `SHOW_API_SECRET` | — | секрет токенов API и оверлея, не меньше 32 байт; обязателен |
| `SHOW_BRIDGE_URL` | — | мост плагина, например `ws://127.0.0.1:8765/bridge`; обязателен |
| `MAINCRAFT_BRIDGE_SECRET` | — | секрет моста: сервис сам выпускает себе токен `operator` и обновляет его на половине срока |
| `SHOW_BRIDGE_TOKEN` | — | вместо секрета моста — готовый токен роли `operator` (сервис его не продлевает; с ролью `app` режим через сервис не переключить) |
| `SHOW_OVERLAY_TOKEN_MAX_DAYS` | `90` | сколько суток может жить токен оверлея с номером `jti` (раздел 2.1); `0` — только 24 ч, как у плагина; до 366 |
| `SHOW_REVOKED_TOKENS` | — | отозванные токены: номера `jti` через запятую (читается при запуске) |
| `SHOW_REVOKED_TOKENS_FILE` | — | файл отзыва: `jti` по строке; сервис перечитывает его сам и закрывает соединения с отозванными токенами |
| `SHOW_CORS_ORIGINS` | `*` | с каких сайтов браузер может звать REST, через запятую |
| `SHOW_WS_ORIGINS` | любые | с каких сайтов браузер может открыть WebSocket, через запятую |
| `SHOW_WS_MAX` | `256` | сколько WebSocket открыто сразу (1–10000): оверлеи и страницы сайта. Лишний получает `503` с `Retry-After`, остальные работают дальше |
| `SHOW_EVENTS_KEEP` | `500` | сколько последних событий хранит `/api/v1/events` (10–10000) |
| `SHOW_DIRECTOR` | `0` | `1` — ИИ-Директор в сервисе: в SHOW MODE ведёт мобов командами `control.director` (раздел 4.1) |
| `SHOW_DIRECTOR_SEED` | `show` | сид Директора и личностей мобов, до 64 символов |
| `SHOW_DIRECTOR_LABELS` | `0` | подписи над мобами (дебаг-метки): вид · действие · контрмера · ★ немезида; видны в эфире, поэтому по умолчанию выключены, `scripts/demo-director.sh` включает |
| `SHOW_DIRECTOR_STRESS` | `0` | стресс: держать столько мобов (0–64); `0` — сколько и кого звать, решает Директор |
| `SHOW_DIRECTOR_MAX_ALIVE` | `30` | предел мобов Директора (1–64); у плагина свой — `director.max-alive` |
| `SHOW_DIRECTOR_STYLE` | `alien` | охота (M16): `alien` — 1–3 охотника, предупреждение перед ударом, уход в тень на пике угрозы; `horde` — отряды и волны. Стресс (`SHOW_DIRECTOR_STRESS` > 0) — всегда `horde` |
| `SHOW_DIRECTOR_NO_LOOK` | пусто | зоны без взгляда в координатах мира, JSON `[{"x":120,"z":-40,"r":12}]` (до 32 зон, `r` 1–64): там охотники не ищут, не ждут в засаде и не появляются. Ошибка формата — сервис не стартует |
| `SHOW_DIRECTOR_PROFILE_SEC` | `120` | раз во сколько секунд LLM (Система A) настраивает профиль охотников (60–300); без LLM профиль раз в минуту ведут правила Директора |
| `CE_LLM_PROVIDER` | `none` | LLM для реплик мобов (Система A): `none`, `anthropic`, `openai`, `ollama` |
| `CE_LLM_BASE_URL`, `CE_LLM_MODEL` | по провайдеру | адрес API и модель |
| `CE_LLM_KEY_ENV` | `OPUS_API_KEY` или `OPENAI_API_KEY` | имя переменной, в которой ключ; сам ключ в `.env` не пишите |
| `SHOW_LLM_TIMEOUT_MS` | `4000` | тайм-аут запроса к LLM за репликой моба (у классификатора донатов — свой, `docs/MODERATION.md`) |
| `SHOW_LLM_DEADLINE_MS` | `1500` | сколько реплика ждёт LLM; потом звучит фолбэк, а поздний ответ становится мыслью на карточке |
| `SHOW_DONATIONS`, `SHOW_DONATIONS_*`, `DONATIONALERTS_*` | выключено | очередь донатов, флаги `donations.triggerGameplay` и `donations.showTextInWorld`, вебхук, DonationAlerts, эмулятор, антиспам — раздел 9 |

Полный список переменных с пояснениями — `modules/show-service/.env.example` (тест сверяет его с таблицей в
`config.js`).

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
24 ч. Подпись — `SHOW_API_SECRET`. Исключение одно — долгий токен оверлея для OBS (раздел 2.1).

| Роль | REST | WebSocket | Кому |
|---|---|---|---|
| `overlay` | чтение: `/state`, `/events` | каналы оверлея, без команд | OBS, публичные виджеты сайта |
| `tool` | чтение | все каналы, без команд | мониторинг, отладка |
| `app` | чтение и `POST /chaos`, `POST /donations/emulate` | все каналы, `control.chaos`, `control.director`, `control.bot` | бэкенд сайта |
| `operator` | всё, что `app`, и `POST /mode`, `/moderation` | всё, что `app`, и `control.mode` | консоль владельца: приложение стримера, скрипты владельца |
| `moderator` | `/moderation`: очередь текстов, снять, выпустить, стоп-лист (раздел 9.8) | каналы `mode` и `donation`, без команд | модератор текстов зрителей (M15) |

Режим clean ↔ show меняет только `operator`. Токен сайта (`app`) управляет шоу, но SHOW MODE не включает: утечка
токена сайта не превращает честный забег в шоу. Так же разделены роли у моста плагина (`docs/CLOUD_ARCHITECTURE.md`
§5.6). Сам сервис ходит к плагину с ролью `operator`: через него переключает режим консоль владельца.

Выпуск на сервере:

```bash
# адрес оверлея для OBS: только чтение
SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 12h --sub obs \
  --overlay-url https://show.example.com
```

```bash
# токен управления шоу для бэкенда сайта (без смены режима)
SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role app --ttl 24h --sub site
```

```bash
# консоль владельца: шоу и режим clean ↔ show
SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role operator --ttl 12h --sub owner
```

```bash
# модератор текстов: очередь и кнопка «снять», без управления игрой
SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role moderator --ttl 12h --sub mod-1
```

Токены `app`, `operator` и `moderator` держите на своём сервере и в приложении. В браузер зрителей он попадать не должен: страница зрителя обращается к своему
бэкенду, а бэкенд — к сервису. `sub` различает выданные токены: лимит частоты считается на пару роль+`sub`.

### 2.1 Долгий токен оверлея и отзыв

Адрес Browser Source в OBS неудобно менять каждый день, поэтому токену оверлея можно жить дольше 24 ч:

```bash
SHOW_API_SECRET=… node scripts/bridge-token.mjs --secret-env SHOW_API_SECRET --role overlay --ttl 90d \
  --overlay-url https://show.example.com
```

- Только роль `overlay` (только чтение) и только у show-сервиса. Мост плагина такой токен не примет (`too_long`), а
  `bridge-token.mjs` с секретом моста его не выпустит.
- Срок — не больше `SHOW_OVERLAY_TOKEN_MAX_DAYS` (по умолчанию 90 сут, предел 366). Скрипт читает ту же переменную;
  токен дольше, чем разрешил сервис, сервис не примет (`too_long`).
- У токена есть номер `jti`: `--jti ID` или случайный `obs-…`. Скрипт печатает номер в stderr, рядом с адресом.

Отзыв — по номеру. Допишите `jti` строкой в файл `SHOW_REVOKED_TOKENS_FILE` (после `#` — комментарий). Сервис
перечитывает файл сам, раз в 2 с:
- открытые соединения с этим токеном закрываются кодом 4401 с причиной `revoked`, оверлей пишет «токен не принят»;
- REST с этим токеном отвечает 401 `revoked`;
- в журнале событий — `service.tokens` с числом закрытых соединений, в `/api/v1/state` — `tokens`.

Если файл пропал или не читается, действует последний прочитанный список: случайное удаление не возвращает
отозванный токен. Снять отзыв — убрать строку. Номера из `SHOW_REVOKED_TOKENS` читаются только при запуске.
Отзывать можно и короткие токены, если у них есть `jti`. Staging (`scripts/deploy-staging-linux.sh`) создаёт файл
`/opt/show-staging/revoked-tokens` и прописывает его в `show.env`.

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
  "enabled": true, "active": true, "seed": "show", "stress": 0, "labels": true, "style": "alien", "noLook": 1,
  "director": { "menace": 0.62, "phase": "pressure", "alive": 2, "pending": 0, "squads": 1, "cheese": null, "adaptations": [], "tickMs": { "p50": 0.24, "p99": 2.9, "max": 7.5 }, "style": "alien", "alien": { "area": { "x": 131.4, "z": -52.0, "r": 19 }, "backstage": 0 } },
  "tuner": { "enabled": true, "everySec": 120, "inFlight": false, "lastReject": null, "stats": { "asked": 3, "accepted": 2, "rejected": 1, "failed": 0, "late": 0, "skipped": 0, "clamped": 1, "dropped": 0 } },
  "warmup": { "steps": 2000, "ms": 500 },
  "loopMs": { "p50": 0.466, "p99": 1.414, "max": 2.946, "n": 1200 },
  "stepMs": { "p50": 0.332, "p99": 1.077, "max": 2.584, "n": 1200 },
  "stepRunMs": { "p50": 0.331, "p99": 1.073, "max": 2.584, "n": 1200 },
  "cpuWait": { "steps": 4, "maxMs": 1.083, "n": 1200 },
  "observeMs": { "p50": 0.053, "p99": 0.103, "max": 2.533, "n": 1200 },
  "slowSteps": [{ "tick": 218, "ms": 1.624, "waitMs": 0, "gcMs": 0, "mobs": 24, "fields": 1, "cells": 2538, "macro": false }],
  "lateMs": { "p50": 0, "p99": 1, "max": 4, "n": 1200 },
  "rttMs": { "p50": 23, "p99": 48.4, "max": 50, "n": 600 },
  "counts": { "activations": 1, "frames": 600, "acked": 600, "failed": {}, "terrain": 6, "personas": 230, "lines": 41, "errors": 0 },
  "engine": { "entities": 14, "lines": 41, "fallback": 41, "llmLines": 0, "llmLate": 0, "llmRequests": 0 },
  "llm": null,
  "lastError": null
}
```

У сервиса на Rust Директор — отдельный процесс, и в `directorHost` есть ещё
`"process": { "running": true, "restarts": 0, "link": "open" }`: идёт ли он, сколько раз пришлось запускать его заново,
его связь с мостом плагина. Остальное процесс сообщает раз в секунду. Пока процесса нет, остаются `enabled`,
`active: false` и `lastError` — почему его нет.

`director` — то же, что `director.state` (раздел 4.1). Замеры — за последние 60 с, по `performance.now`, в долях
миллисекунды (в примере `loopMs`, `stepMs`, `stepRunMs`, `cpuWait`, `observeMs` — из полного стресса, сид 8675309,
лес: `docs/bench/m16/director-stress.json`; `slowSteps` — из `docs/bench/m14/director-stress-quick.json`, лес):
- `stepMs` — шаг Системы B (`LiveDirector.step`: прокси мобов, тик Директора, приказы, кадр); порог p99 < 2 мс
  проверяет живой стресс;
- `stepRunMs` и `cpuWait` (Linux) — шаг без ожидания процессора и сколько шагов поток его ждал, пока ОС отдавала ядро
  другим процессам (`steps`; самое долгое ожидание — `maxMs`). Ожидание берётся из счётчика ядра
  (`/proc/thread-self/schedstat`, время в очереди к CPU), он точен до наносекунд. Разница между `stepMs` и
  `stepRunMs` — нагрузка машины, а не работа Директора. `process.threadCpuUsage` для этого не годится: у работающего
  потока ядро обновляет его время только по тику таймера (4 мс), и короткий шаг почти всегда получает 0. Без
  счётчика (не Linux) оба поля — `null`;
- `observeMs` — разбор мира моста;
- `loopMs` — весь тик: разбор, шаг, кадр и его отправка наверх;
- `slowSteps` — три самых долгих шага и из чего они сложились: ожидание процессора (`waitMs`), пауза сборщика мусора
  внутри шага (`gcMs`), мобов на сцене, начатых полей путей (`fields`), посчитанных клеток полей (`cells`), был ли
  это макро-тик. Долгий шаг, у которого всё это мало, — не работа Директора: V8 пересобирал код или гипервизор отдал
  ядро соседней машине;
- `director.tickMs` — только тик ядра Директора внутри шага.

`warmup` — прогрев Системы B после запуска (`docs/AI_DIRECTOR.md`, §12): итог `{steps, ms}`; пока он идёт —
`{steps, of}`, и на сцену Директор ещё не выходит; `null` — прогрев выключен или не удался (причина в `lastError`).

`lateMs` — насколько тик 20 Гц позже срока, `rttMs` — кадр плагину и ответ. `tuner` — настройщик профиля охотников
(M16): сколько раз спросил LLM, сколько ответов принято, отклонено (не JSON, лишний ключ, не те типы), не дошло,
опоздало к дедлайну, пропущено (клиент LLM занят); `clamped` — чисел, обрезанных по границам; `dropped` — веток без
доказанной привычки.

В ответе всегда есть `donations`: с `SHOW_DONATIONS=1` — состояние очереди донатов (раздел 9.6), иначе
`{"enabled": false}`.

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
- `chaos.event` — воздействие: `executed`, `failed` или `ended`; у заказов очереди донатов — весь путь заказа
  (раздел 9.6);
- `persona.update` — карточка моба (Система A);
- `mode.state` — смена режима;
- `service.link` — состояние моста плагина `{state, code}`;
- `donation.event` — донат, ровно один раз на донат; его публикует сам сервис (раздел 9.6).

Если `after` меньше `oldest - 1`, часть событий уже вытеснена из кольца.

### POST /api/v1/mode

Роль `operator` (токен сайта `app` получает 403 `forbidden`). Тело — `{"mode": "clean"}` или `{"mode": "show"}`. Команда уходит плагину (`control.mode`). Ответ —
его ack:

```json
{ "ok": true, "data": { "mode": "show", "label": "SHOW MODE", "since": 1797050101230, "source": "control", "changed": true } }
```

Повтор того же режима даёт `changed: false`. При переходе в `clean` плагин снимает всё, что внесли зрители и
Директор. Смена режима не переживает перезапуск плагина: после него режим снова из `config.yml`.

### POST /api/v1/chaos

Роль `app` или `operator`, только в SHOW MODE. Воздействие на мир через плагин (`control.chaos`).

```json
{ "effect": "nemesis", "params": { "donor": "Ann", "kind": "zombie" }, "amount": 300, "source": "site" }
```

| Поле | Смысл |
|---|---|
| `effect` | обязательно, см. таблицу ниже |
| `params` | объект параметров воздействия; `donor` — ник зрителя для подписи |
| `amount` | сумма доната (число ≥ 0), если воздействие оплачено; `menace_surge` берёт из неё силу волны |
| `source` | обязательно, строго одно из: `app`, `site`, `director` (команды владельца), `donation`, `chat`, `vote` (от зрителей). Пустой, незнакомый или написанный иначе (`Donation`, `SITE`) — 400 `bad_source`, плагину ничего не уходит |

Источник решает, применит ли плагин флаги донатов (раздел 9.1): командой владельца плагин считает только `app`,
`site` и `director`, всё остальное — зрителями. Поэтому сервис источник не придумывает и не исправляет: ошибка
интеграции видна сразу как 400, а не превращает донат в команду владельца.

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
| 400 | `bad_json`, `bad_request`, `bad_mode`, `bad_source` | тело не JSON-объект, нет `effect`, неизвестный режим, нет или незнакомый `source` |
| 401 | `no_token`, `malformed`, `too_long`, `bad_signature`, `expired`, `bad_role`, `revoked` | нет токена, токен испорчен, подписан чужим секретом, просрочен или отозван (раздел 2.1) |
| 401 | `no_signature`, `bad_signature`, `stale` | вебхук донатов: нет подписи, подпись не сошлась или старше 300 с |
| 403 | `forbidden` | роль токена не та: `POST /mode` — только `operator`; `POST /chaos` и эмулятор — `app` или `operator`; `/moderation` — `operator` или `moderator` |
| 404 | `not_found`, `webhook_off`, `emulator_off`, `moderation_off` | нет такого пути или текста в очереди модерации; вебхук, эмулятор или очередь донатов выключены |
| 409 | `clean_mode` | воздействие в CLEAN RUN |
| 413 | `too_big` | тело больше 16 КБ |
| 422 | `offline`, `unknown_effect`, `capacity`, `no_spot`, `no_warden`… | плагин разобрал команду и отказал (`offline` — стримера нет на сервере) |
| 429 | `rate_limited` | больше 2 команд в секунду с одного токена (роль+`sub`) или у плагина; у модерации своё ведро — 10 в секунду |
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

| Канал | Сообщения | Откуда | `overlay` | `app`, `operator`, `tool` | `moderator` |
|---|---|---|---|---|---|
| `world` | `world.keyframe`, `world.delta` | мир плагина; сервис пересобирает его у себя | да | да | — |
| `bot` | `bot.status` | плагин | да | да | — |
| `warden` | `warden.state` | плагин | да | да | — |
| `director` | `director.state` | Директор сервиса (`SHOW_DIRECTOR=1`) или плагин | да | да | — |
| `persona` | `persona.update` | Директор сервиса (`SHOW_DIRECTOR=1`) или плагин | да | да | — |
| `chaos` | `chaos.event` | плагин; очередь донатов сервиса (путь заказа) | да | да | — |
| `mode` | `mode.state` | плагин; сервис зеркалит его режим | да | да | да |
| `donation` | `donation.event`, `donation.text` | сам сервис | да | да | да |
| `telemetry` | `telemetry.server` | плагин | — | да | — |

`welcome` сервиса несёт `labels`: `{ai: true}` — площадка требует помечать ИИ-контент (Kick, `docs/MODERATION.md`
§3); оверлей рисует пометку «ИИ».

Команды ролей `app` и `operator`:
- `control.mode` — только `operator` (у `app` — `forbidden`); уходит плагину, ack приходит от него;
- `control.chaos` уходит плагину; в CLEAN RUN хаб сервиса отвечает `clean_mode` сам; без верного `source` —
  `bad_source`;
- `control.director` уходит плагину; в CLEAN RUN отказ `clean_mode`. С Директором в сервисе
  (`SHOW_DIRECTOR=1`) — отказ `service_director`: мобами Директора командует только он.

Источник воздействия проверяется по тому же списку, что в REST: только из списка, как есть.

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
- Охотники (M16, `SHOW_DIRECTOR_STYLE=alien`): Директор знает, где стример, но мобам подсказывает только район
  радиусом 16–24 блока; мобы находят стримера сами — зрением (конус, темнота, подкрадывание), слухом (шумы
  плагина) и осязанием. Перед каждым ударом ближнего боя — предупреждение 0.5–1 с, плагин сам не пропускает удар без
  него и сквозь стену. Раз в `SHOW_DIRECTOR_PROFILE_SEC` Система A спрашивает LLM о профиле охотников (несколько
  чисел в границах и ветки поведения); ответ строго проверяется, при ошибке остаётся прежний профиль, мобами LLM не
  управляет. Привычки стримера и профиль переходят в следующий show, как матрица контрмер. Подробно —
  `docs/AI_DIRECTOR.md` §13.

В сервисе на Rust Директор — отдельный процесс Node 22 (`modules/show-service/src/director-process.js`) со своей сессией
моста. Сервис за ним присматривает:
- процесс упал или молчит 15 с — новый через 1 с, при повторных падениях пауза растёт до 30 с. Оверлеи, сайт и донаты
  этого не замечают; брошенных мобов убирает новый Директор, а без него — плагин (кадров нет дольше `orphan-seconds`);
- матрица контрмер, немезиды и привычки живут в процессе и его перезапуска не переживают;
- сервис остановлен или убит — процесс завершается сам;
- Node не нашёлся — сервис не запускается и называет `SHOW_DIRECTOR_NODE`;
- секреты API и донатов процесс не получает.

Вниз:

| Сообщение | Частота | Поля |
|---|---|---|
| `director.state` | 4 Гц | `menace` 0–1, `phase` (`scout`, `pressure`, `peak`, `relief`), `alive`, `pending` (ждут подтверждения плагина), `squads`, `cheese` (замеченный приём стримера или `null`), `adaptations` — последние 5 проб контрмер `{tactic, counter, outcome, reward}`, `tickMs`, `terrain`, `labels`, `stress`, `stats` (с M16 — ещё `windups`, `lunges`, `dropped.vanished`); M16: `style` (`alien`, `horde`), `alien` — `{area: {x, z, r}` (район, который Директор подсказал охотникам, координаты мира), `profile`, `habits`, `branches`, `backstage` (сколько охотников в тени), `stats}`, `senses` — что плагин сообщает о стримере (`plugin`, `sneaking`, `invisible`, `light`), `tuner` — как в `directorHost.tuner` |
| `persona.update` | все реплики; карточки без реплики не чаще 4/с | `entityId` (id сущности мира), `name`, `type`, `badge` (архетип), `emotion`, `emotionTitle`, `intent`, `intentTitle`, `traits`, `likes`, `hates`, `fears`, `thought`, `line`, `source` (`fallback`, `llm`, `card`) |

Подписи над мобами (`SHOW_DIRECTOR_LABELS=1`) — «вид · действие · контрмера ★»: красным — в бою, золотым — идёт
к точке, серым — стоит. Видны в игре и в OBS, поэтому по умолчанию выключены: включайте для отладки и демо
(`scripts/demo-director.sh` включает сам, `--no-labels` — без них).

Плагин сам `director.state` и `persona.update` не публикует. Приложение (страницы «Директор» и «Стрим») видит
живого Директора, если подключено не к плагину, а к сервису: адрес `wss://…/api/v1/bridge` и токен роли
`operator`, подписанный `SHOW_API_SECRET` (с ролью `app` — без смены режима). Мир, режим и воздействия идут через сервис так же.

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
токен не принят». Обычный токен живёт до 24 ч, тогда перед стримом нужен новый адрес. Долгий токен оверлея
(`--ttl 90d`, раздел 2.1) избавляет от этого; если адрес утёк в эфир, отзовите токен по номеру и выпустите новый.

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
- 0 кадров > 33.3 мс; одиночных пропусков vsync ≤ 1 % кадров;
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

### 6.1 Рядом с живым Paper и кодировщиком (M14)

Замер выше идёт без сервера. Этот запускает на одной машине всё, что работает у стримера:
- Paper 1.21.1 с плагином;
- бота и Директора в SHOW MODE;
- show-сервис;
- оверлей в Chromium;
- кодировщик x264.

Он отвечает на два вопроса: сколько CPU и памяти занимают оверлей и кодировщик и держит ли каждый свой темп.

```bash
node server-pack/scripts/overlay-colocated.mjs --accept-eula [--seconds 30] [--mobs 24] [--x264-preset veryfast]
     [--no-x264] [--x264-strict] [--json <отчёт.json>]
```

Фазы по `--seconds` каждая:
- A — Paper, бот-стример, 24 моба Директора, show-сервис; донаты 4 в секунду и насмешка раз в 2 с;
- B — плюс оверлей 1920×1080 в headless Chromium, как OBS Browser Source;
- C — плюс ffmpeg с libx264: 1080p60, 6 Мбит/с, в реальном времени.

Изоляция — как у `paper-it.mjs`: временный каталог, случайные порты на 127.0.0.1, 25565 не трогается. Перед
фазой A скрипт ждёт, пока сервер прогреется: P99 MSPT < 25 мс и TPS ≥ 19.8 за 5 с.

Нужны:
- Java 21, Paper и плагин — как для `paper-it.mjs`;
- ffmpeg с libx264;
- Playwright с Chromium.

CPU и память читаются из `/proc` по группам процессов (`server-pack/scripts/proc-sampler.mjs`):
- Paper — JVM;
- Chromium — все процессы браузера;
- ffmpeg;
- Node — бот, show-сервис, Директор и драйвер Playwright в одном процессе.

CPU указан в процентах одного ядра: 100 % — одно ядро целиком.

Пороги — как у стресса Директора и рубрики критика:
- в каждой фазе TPS ≥ 19.5 и P99 MSPT < 35 мс;
- оверлей ≥ 58 FPS, P99 работы кадра ≤ 16.67 мс, 0 long tasks, 0 ошибок консоли.

Если x264 не успевает в реальном времени, это предупреждение, а не провал: так ведёт себя машина, проект тут ни
при чём. С `--x264-strict` это ошибка.

Итог на 4 vCPU (Xeon 2.3 ГГц, 16 ГБ), Chromium 158, ffmpeg 6.1, фазы по 30 с (`docs/bench/m14/overlay-colocated.json`):

| Фаза | TPS | MSPT p99 (max) | Paper: CPU, PSS | Chromium: CPU, PSS (сумма RSS) | x264: CPU, темп | Оверлей |
|---|---|---|---|---|---|---|
| A | 20 | 6.10 (8.35) мс | 25 % (p95 38), 1643 МБ | — | — | — |
| B | 20 | 4.69 (5.69) мс | 20.5 % (p95 30), 1653 МБ | 40.5 % (p95 51), 266 МБ (524 МБ, 6 процессов) | — | 60 FPS, работа кадра p99 1.0 мс, 0 long tasks |
| C | 20 | 4.01 (5.00) мс | 16.6 % (p95 21), 1655 МБ | 44.2 % (p95 52), 264 МБ (524 МБ) | 90 % (p95 100), 60 к/с | 60 FPS, работа кадра p99 1.6 мс, 0 long tasks |

Node: 6–7 % CPU и 164–208 МБ PSS во всех фазах. В фазе C всё вместе занимает около 1.6 ядра из 4 и 2.2 ГБ PSS.
Прогон по 30 с до правки порога (тогда P99 MSPT < 50 мс) дал те же выводы: 11/11, Chromium 41.8–45.8 % ядра,
x264 88 % и 60 к/с, MSPT p99 не выше 7.39 мс. Нынешний порог 35 мс он тоже прошёл бы.

Как читать:
- **Paper не замедляется.** TPS 20 во всех фазах, MSPT p99 не растёт. CPU Paper в фазах B и C даже ниже, чем в
  фазе A. Скорее всего, в фазе A ещё догружаются чанки вокруг стримера, да и нагрузка Директора колеблется сама по
  себе. На вывод это не влияет.
- **CPU оверлея — оценка сверху.** Chromium без окна рисует на CPU, а OBS обычно рисует источник на GPU.
- **Кадры x264 синтетические** (`testsrc2`): захватить экран без GUI нельзя. CPU кодировщик нагружает так же, как
  при настоящем стриме. NVENC и другие аппаратные кодировщики почти не тратят CPU, так что x264 — худший случай.
- **PSS и RSS.** PSS делит общие страницы процессов браузера между ними. Сумма RSS считает такие страницы по разу
  в каждом процессе, поэтому у Chromium она вдвое больше PSS.

В CI тот же скрипт с фазами по 20 с — задание `overlay-colocated` в `.github/workflows/linux-ci.yml`.

## 7. Безопасность

- Два секрета: мост плагина знает только сервис, токены сайта и OBS подписаны секретом API. Третий, свой, —
  у вебхука донатов (`SHOW_DONATIONS_WEBHOOK_SECRET`): сервис не стартует, если он совпадает с одним из первых двух.
- Токен `overlay` в адресе OBS только читает. Шоу — `app` и `operator`, режим clean ↔ show — только `operator`.
- Дольше 24 ч живёт только токен `overlay` у show-сервиса, с номером `jti`; утёкший токен отзывается строкой в файле
  отзыва, и его соединения закрываются без перезапуска (раздел 2.1).
- Вне localhost — только `https://` и `wss://` через TLS-прокси. Сам сервис TLS не делает.
- Браузеры можно ограничить списком сайтов: `SHOW_WS_ORIGINS` для WebSocket, `SHOW_CORS_ORIGINS` для REST.
- Лимиты:
  - команды REST — 2 в секунду на токен;
  - `control.chaos` — 2 в секунду на сессию у плагина;
  - тело запроса — 16 КБ;
  - кадр WebSocket — 64 КБ;
  - вебхуки донатов — 20 в секунду (запас 40), пакет — до 20 донатов.
- В логах сервиса нет секретов и токенов (в том числе токена DonationAlerts). Ошибки конфигурации называют
  переменную, но не значение.
- Деньги трогают игру, только если владелец сам включил `donations.triggerGameplay` и в сервисе, и в плагине;
  текст и ники зрителей попадают в мир только с `donations.showTextInWorld` (раздел 9.1).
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
- место на диске, Java 21+, Node 22+;
- память: если `MemAvailable` меньше, чем нужно staging (куча + 768 МБ на JVM + 256 МБ на сервис), установка
  отказывается — `--allow-low-memory` ставит всё равно;
- SHA-256 сборки Paper 1.21.1-133.

`--dry-run` выполняет только эти проверки и печатает план и файлы (без секретов).

После установки скрипт сверяет, что на 25565 слушает тот же процесс, что и до: тот же PID и то же время старта.
Если процесс сменился, код выхода 3.

Службы staging работают с `ProtectSystem=strict` и `ReadWritePaths=/opt/show-staging`: писать вне своего каталога
они не могут. Ресурсы они уступают боевому серверу: потолок памяти без свопа, `CPUQuota`, половинный вес CPU и
диска, `Nice=10`, `OOMScoreAdjust=500` (без systemd — `nice`, `ionice` и `oom_score_adj`); таблица —
`docs/SERVER_PACK.md`, раздел про staging. Порт 25565 скрипт запрещает всегда. Каталог, который не пуст и не помечен как staging, не
перезаписывается.

Обновление (повторный запуск) ставит новый выпуск кода в `/opt/show-staging/releases`, прежний остаётся для
`--rollback`; `--uninstall` убирает staging, оставляя мир и секреты (`docs/SERVER_PACK.md`, раздел про staging).
Обновление и откат сохраняют мир и секреты, а в `/opt/show-staging/show.env` и
`/opt/show-staging/paper.env` — строки, которые владелец дописал сам: скрипт управляет только своими ключами
(секреты, адреса и порты). Состояние сервиса между перезапусками скрипт кладёт в `/opt/show-staging/state`: журнал
донатов (раздел 9.9), стоп-лист и журнал модерации. Свой путь владельца в `show.env` (или пустое значение —
«только в памяти») обновление сохраняет. Донаты на staging включаются так:
- `show.env`: `SHOW_DONATIONS=1`, `SHOW_DONATIONS_TRIGGER_GAMEPLAY=1`, `SHOW_DONATIONS_WEBHOOK_SECRET=…`;
- `paper.env`: `MAINCRAFT_DONATIONS_TRIGGER_GAMEPLAY=1` — переменная окружения сильнее `config.yml`, который
  обновление перезаписывает поставочным.

## 9. Донаты

Очередь донатов работает в процессе сервиса (`SHOW_DONATIONS=1`, код — `modules/donations` и
`modules/show-service/src/donation-host.js`):

```
вебхук (подпись HMAC) ─┐                                                              ┌─► control.chaos ─► плагин ─► мир
пресет Boosty ─────────┤                                                              │   (source "donation")
DonationAlerts ────────┼─► шина (дубли) ─► антиспам и модерация ─► ворота ─────────────┼─► donation.event, chaos.event ─► оверлей, сайт, /events
эмулятор (роль app) ───┘                   (текст — окно 20 с) ──────────────────────┴─► donation.text (текст после окна)
```

Каждый донат ровно один раз попадает на оверлей (`donation.event`) и учитывается в `/api/v1/state`. Текст доната и
ник зрителя проходят фильтр для стрим-площадок (`docs/MODERATION.md`): ник — сразу, текст — после окна модератора
отдельным событием `donation.text`. В игру он
идёт только через ворота, ниже. Дальше им распоряжается Chaos Director (Система B): цены, копилки, кулдауны,
предупреждения, паузы при риске для стримера (`docs/CHAOS_DIRECTOR.md`). Голосования у очереди сервиса нет.

### 9.1 Флаги и ворота

| Флаг | Где | По умолчанию | Смысл |
|---|---|---|---|
| `donations.triggerGameplay` | сервис: `SHOW_DONATIONS_TRIGGER_GAMEPLAY`; плагин: `config.yml` или `MAINCRAFT_DONATIONS_TRIGGER_GAMEPLAY` | выключен | донаты запускают воздействия в игре |
| `donations.showTextInWorld` | сервис: `SHOW_DONATIONS_SHOW_TEXT_IN_WORLD`; плагин: `config.yml` или `MAINCRAFT_DONATIONS_SHOW_TEXT_IN_WORLD` | выключен | текст доната и ник зрителя попадают в мир: чат, надпись над мобом, имя немезиды |

В консоли сервера флаги плагина переключаются до перезапуска: `/bridge donations gameplay on|off` и
`/bridge donations text on|off`. Плагин сообщает свои флаги в `telemetry.server.donations`, а сервис учитывает их
в воротах.

Донат трогает игру, только если выполнены все условия:
1. сервер в SHOW MODE;
2. `triggerGameplay` включён в сервисе и не выключен в плагине;
3. связь с плагином есть;
4. антиспам пропускает.

Иначе донат получает статус `overlay_only` с причиной: он показан и учтён, но в мир не попадает ничего, и
позже он тоже не сработает.

| `reason` | Когда |
|---|---|
| `clean_mode` | CLEAN RUN |
| `gameplay_off` | `SHOW_DONATIONS_TRIGGER_GAMEPLAY=0` |
| `donations_off` | `triggerGameplay` выключен в плагине |
| `upstream_down` | нет связи с плагином |
| `below_min` | меньше `SHOW_DONATIONS_MIN_RUB` |
| `queue_full` | в очереди `SHOW_DONATIONS_QUEUE_MAX` живых заказов |
| `rate_viewer`, `rate_global` | больше `SHOW_DONATIONS_PER_VIEWER_PER_MIN` от зрителя или `SHOW_DONATIONS_PER_MIN` от всех за минуту |
| `restart`, `restart_unconfirmed` | донат не закрыт до перезапуска сервиса: принят давно или заказ ушёл в плагин без ответа (раздел 9.9) |

Переход в CLEAN RUN (или выключение донатов в плагине) отменяет всё живое в очереди:
- заказы в ожидании, в предупреждении и в работе получают `chaos.event` со статусом `cancelled` и причиной;
- копилки закрываются, их донаты учтены как `cancelled`;
- жетоны опасности возвращаются, кулдауны остаются.

Плагин применяет флаги ещё раз, сам. Откуда пришли деньги, он не знает — это знает сервис (поле `source`), поэтому
плагин верит полю только в одну сторону: командой владельца считаются лишь `app`, `site` и `director` (точно, с
учётом регистра), всё остальное — пустой, незнакомый, иначе написанный источник, `donation`, `chat`, `vote` —
зрители. От зрителей при выключенном `triggerGameplay` приходит отказ `donations_off`. При выключенном
`showTextInWorld` плагин снимает `text`, `name` и `donor`: насмешка звучит фразой «Зритель передаёт привет»,
немезида зовётся «Немезида». Команды владельца (`app`, `site`) и Директора это не трогает. Выдать донат за команду
владельца может только тот, у кого есть секрет моста (токен роли `app` или `operator`), — а он и без этого
управляет сервером.

### 9.2 Вебхук

`POST /api/v1/donations/webhook` — свой формат. `POST /api/v1/donations/webhook/boosty` — тот же формат с
источником `boosty`. Токен не нужен, вместо него подпись тела:

```
X-Maincraft-Signature: t=<unix-секунды>,v1=<hex HMAC-SHA256(SHOW_DONATIONS_WEBHOOK_SECRET, "<t>." + тело)>
```

- Подпись старше 300 с отклоняется (`stale`).
- Подписей `v1=` может быть несколько: так меняют секрет без простоя.
- Тело — один донат или `{"events": [...]}`, не больше 20 штук.

| Поле | Обязательно | Смысл |
|---|---|---|
| `id` | да | `[A-Za-z0-9_.:-]{1,80}` или целое; повтор того же `id` не считается второй раз |
| `type` | нет | `donation` (по умолчанию), `sub` или `subscription` |
| `amount` | да | больше 0 и не больше 10⁷; число или строка (`"99,5"`) |
| `currency` | нет | `RUB` по умолчанию; три буквы или `BITS` |
| `user` | нет | ник: `user`, `username`, `name` или `user.name`; пусто — «Аноним» |
| `message` | нет | текст доната; команды «!немезида Гриша», «!угроза», «!насмешка текст»… (`docs/CHAOS_DIRECTOR.md`) |
| `ts`, `created_at` | нет | время доната: `ts` — мс Unix; `created_at` — ISO 8601 или `ГГГГ-ММ-ДД ЧЧ:ММ:СС`, без пояса — UTC. Нет или не дата («30 февраля») — время приёма |

Ценность доната в рублях считает сервис по своим курсам (`SHOW_DONATIONS_RATES` поверх стандартных); поле `value`
из тела не берётся.

| HTTP | Тело | Когда |
|---|---|---|
| 200 | `{ok: true, accepted, duplicates, invalid, errors}` | принято (`errors` — номера отклонённых в пакете) |
| 400 | `bad_json`, `bad_request` с `errors` | не JSON или ни одного годного доната |
| 401 | `no_signature`, `bad_signature`, `stale` | подпись не сошлась |
| 404 | `webhook_off` | `SHOW_DONATIONS_WEBHOOK_SECRET` не задан |
| 413 | `too_big` | тело больше 16 КБ |
| 429 | `rate_limited` | больше 20 вебхуков в секунду (запас 40) |

Подпись из оболочки:

```bash
BODY='{"id":"d-1001","user":"Вася","amount":100,"message":"!насмешка привет"}'
TS=$(date +%s)
SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SHOW_DONATIONS_WEBHOOK_SECRET" -hex | sed 's/^.* //')
curl -s -X POST http://127.0.0.1:8790/api/v1/donations/webhook -H "content-type: application/json" \
  -H "x-maincraft-signature: t=$TS,v1=$SIG" --data "$BODY"
```

То же одной командой: `node scripts/donation-emulator.mjs webhook --env show.env --user Вася --amount 100 --message "!насмешка привет"`.

### 9.3 Boosty

У Boosty нет официального публичного API донатов и нет вебхуков. Это проверено 12.12.2026
([crmindex.ru](https://crmindex.ru/services/boosty), [a2is.ru](https://a2is.ru/catalog/servisy-priyoma-donatov/boosty),
[вопрос на Хабре](https://qna.habr.com/user/Alex_Python/comments), [статья на Хабре](https://habr.com/ru/amp/publications/832478)).

Поэтому адаптер Boosty — пресет вебхука: посредник владельца шлёт подписанный донат на
`/api/v1/donations/webhook/boosty`. Посредником может быть свой скрипт, сервис автоматизации или уведомления
Boosty. Подписка — `type: "subscription"`.

Ник и текст проходят ту же модерацию и антиспам. Неофициальные клиенты Boosty в сервис не встроены: их протокол может
поменяться без предупреждения.

### 9.4 DonationAlerts

`DONATIONALERTS_TOKEN` — OAuth-токен стримера со scope `oauth-user-show oauth-donation-subscribe`. Сервис:
1. получает `socket_connection_token`;
2. подключается к Centrifugo;
3. подписывается на канал донатов.

После обрыва сервис переподключается с паузой 1, 2, 4… до 60 с (±25 %). Обрывом считается не только закрытый сокет:
- подключение не ответило за 15 с;
- после 25 с тишины сервис спросил «ты жив?» (ping Centrifugo), и за 5 с не пришло ни кадра;
- сервер отказал в подписке или снял её.

Донаты, сделанные, пока связи не было, DonationAlerts повторно не присылает, и сервис их не запрашивает: в кабинете
DonationAlerts они есть, на оверлее и в игре их не будет. Состояние видно в `/api/v1/state` →
`donations.adapters.donationalerts`: `state`, `connects`, `reconnects`, `received`, `lastError`. Токен там не
показывается и в логи не пишется.

Настоящий DonationAlerts из облачного контейнера недоступен. Протокол сверен с кодом официального клиента Centrifugo
(`centrifuge` 2.8.5: команды, ping, несколько сообщений в кадре) и проверен на двойнике `FakeDonationAlerts`
(`modules/donations/src/emulator.js`): REST API v1, Centrifugo, обрыв, замолчавшее соединение, отказ в подписке и
переподключение.

### 9.5 Эмулятор

С `SHOW_DONATIONS_EMULATOR=1` донаты без денег принимает `POST /api/v1/donations/emulate` (роль `app` или `operator`,
2 запроса в секунду на токен). Тело — как у вебхука, `id` можно не давать. Ответ — тот же, плюс `ids` (`sim:<id>`).

```bash
node scripts/donation-emulator.mjs emulate --env show.env --user Тест --amount 600 --message "!немезида Гриша"
node scripts/donation-emulator.mjs burst --env show.env --count 10        # поток тестовых донатов
node scripts/donation-emulator.mjs sign --env show.env --body '{"id":"x","amount":1}'   # заголовок для посредника
```

### 9.6 События для сайта и оверлея

`donation.event` — ровно один на донат:

```json
{ "id": "webhook:d-1001", "viewer": "Вася", "amount": 100, "currency": "RUB", "value": 100, "title": "Насмешка",
  "effect": "taunt", "message": "", "textState": "pending", "status": "queued", "price": 50, "chosenBy": null,
  "source": "webhook", "type": "donation" }
```

| `status` | Смысл |
|---|---|
| `queued` | заказ в очереди (`chosenBy: "director"` — донат без команды, воздействие выбрал режиссёр) |
| `pooled` | взнос в копилку дорогого воздействия |
| `tribute` | благодарность: без команды и дешевле 50 ₽ |
| `overlay_only` | только оверлей, `reason` — из таблицы 9.1 |

`viewer` — ник после модерации или «Аноним». `message` — текст, если он уже прошёл модерацию (окно модератора 0),
иначе пустая строка. `textState` говорит, что будет с текстом:

| `textState` | Смысл |
|---|---|
| `none` | текста нет |
| `shown` | текст в `message` |
| `pending` | текст в окне модератора или ждёт проверки: придёт `donation.text`, если его выпустят |
| `hidden` | текст не покажется: убран модерацией, донатер в стоп-листе, повтор того же текста от того же зрителя, донат дешевле `SHOW_DONATIONS_TEXT_MIN_RUB` |

`donation.text` — текст доната вышел в эфир (после окна или кнопки «выпустить»), ровно один раз на донат:

```json
{ "id": "webhook:d-1001", "viewer": "Вася", "amount": 100, "currency": "RUB",
  "message": "!насмешка заходи на ***", "tts": "насмешка заходи на", "by": "auto" }
```

`message` — для экрана (маски «***»), `tts` — для озвучки (замаскированное и служебные знаки выпадают), `by` —
`auto` (окно истекло) или `moderator` (выпустили кнопкой; кто именно — роль и `sub` токена — в журнале, раздел
9.8). Снятый, истёкший и убранный текст `donation.text` не получает.

`chaos.event` заказа: `{id: "<tag>-o<n>", source: "donation", effect, status, viewer, donors, amount, title, danger,
reason, inSec?, text?, target?, kind?, spawned?}`. `id` одинаков на всём пути заказа; `tag` свой у каждого запуска
сервиса.

| `status` | Смысл |
|---|---|
| `queued` | в очереди |
| `deferred` | ждёт: кулдаун, пауза между опасными, риск для стримера; `text_review` — свободный текст команды (насмешка, имя немезиды) ещё в окне модератора |
| `telegraph` | предупреждение, `inSec` до срабатывания, `text` — анонс |
| `hold` | срок вышел, но риск высок |
| `executing` | команда ушла плагину |
| `executed` | исполнено; `text`, `kind`, `spawned` — из ответа плагина: то, что на самом деле показано в мире |
| `retry` | временный отказ плагина (`no_spot`, `no_mob`…), повтор через 5 с с новым `requestId` |
| `downgraded` | замена на более мягкое после повторов или долгого ожидания |
| `cancelled` | отменено без исполнения, `reason`: `clean_mode`, `donations_off` или окончательный отказ плагина |

Сырые `chaos.event` плагина на команды очереди вниз не пересылаются: сервис публикует свою версию с `id` заказа.

`/api/v1/state` → `donations`:

```json
{ "enabled": true, "triggerGameplay": true, "showTextInWorld": false, "gate": "open",
  "plugin": { "triggerGameplay": true, "showTextInWorld": false },
  "adapters": { "webhook": { "enabled": true, "accepted": 12, "duplicates": 1, "invalid": 0, "rejected": { "bad_signature": 1 } },
                "boosty": { "enabled": true, "accepted": 2, "duplicates": 0, "invalid": 0, "rejected": {} },
                "emulator": { "enabled": false, "accepted": 0, "duplicates": 0, "invalid": 0, "rejected": {} },
                "donationalerts": { "enabled": true, "state": "subscribed", "connects": 2, "reconnects": 1, "received": 7, "lastError": null } },
  "queue": [{ "id": "d3f2a1-o7", "effect": "nemesis", "status": "telegraph", "reason": null, "donor": "Оля", "waited": 2.5 }],
  "pools": { "boss_mutation": { "value": 100, "price": 300, "contributors": 1 } },
  "audit": { "received": 21, "final": 20, "inFlight": 1, "lost": 0, "byState": { "executed": 9, "tribute": 6, "overlay_only": 5 }, "value": 5120 },
  "overlayOnly": { "count": 5, "value": 900, "byReason": { "clean_mode": 4, "rate_viewer": 1 } },
  "ledger": { "file": true, "keys": 340, "pending": 1, "bytes": 18210, "loadedKeys": 318, "loadedPending": 2, "corrupt": 0,
              "written": 61, "compactions": 1, "errors": 0,
              "recovery": { "found": 2, "recovered": 1, "restart": 0, "restart_unconfirmed": 1, "waiting": 0 } },
  "antispam": {}, "stats": {}, "recent": [],
  "moderation": { "platforms": ["twitch"], "adult": false, "minConfidence": 0.7, "labels": {}, "ttsDelaySec": 20,
                  "holdTtlSec": 300, "maxLen": 200, "donorTextsPerMin": 3, "banwords": 2,
                  "classifier": { "enabled": false }, "table": { "hate": "drop_text+block@2", "links": "mask" },
                  "pending": 1, "blocked": 0, "waitingForClassifier": 0, "store": null,
                  "stats": { "texts": 20, "released": 17, "dropped": 2, "removed": 1, "byCategory": { "links": 1 } } } }
```

`moderation` — настройки фильтра, действующая таблица и счётчики; сами тексты очереди здесь не показываются
(раздел 9.8).

`audit` — сверка: каждый принятый донат либо закрыт (`final`), либо в работе (`inFlight`: в очереди или копилке, ждёт
классификатора, ждёт проведения после перезапуска). `audit.lost` — донаты, которых нет нигде; должно быть 0.

`ledger` — журнал донатов на диске (раздел 9.9); без `SHOW_DONATIONS_LEDGER_FILE` — `{ "file": false }`. Путь к
файлу здесь не показывается.

### 9.7 Проверка

- Модульные тесты: `modules/donations/test`, `modules/moderation/test`, `modules/show-service/test/donation-host.test.mjs`,
  JUnit `DonationPolicyTest`.
- Донаты сквозь сервис — вебхук, перезапуск, DonationAlerts, классификатор, эмулятор:
  `modules/show-service/test/service-donations.test.mjs`, `scripts/test/donation-emulator.test.mjs`. Одни и те же тесты
  проходят на обеих реализациях сервиса: Node и, с `SHOW_SERVICE_BIN=…/maincraft-show`, Rust. Так же проверяются
  остальные маршруты (`service.test.mjs`), мост (`service-wire.test.mjs`) и ИИ-Директор (`service-director.test.mjs`).
- Сквозной тест на настоящем Paper 1.21.1: `node server-pack/scripts/donations-e2e.mjs --accept-eula`.
  - Цепочка: вебхук, Boosty, DonationAlerts (двойник) и эмулятор → очередь → плагин в SHOW MODE → бот видит
    насмешку, немезиду с именем из доната и всплеск угрозы → оверлей в Chromium.
  - Окно модератора 2 с: текст доната и свободный текст команды в мире — после него; ссылка под маской («заходи
    на …» в мире); текст, снятый модератором через REST, не прозвучал нигде.
  - CLEAN RUN: no-op.
  - Флаги плагина, отмена очереди при переходе в CLEAN RUN, антиспам, подписи, 429, обрыв DonationAlerts.
  - Итоги — `docs/CLOUD_DELIVERY_REPORT.md` §10.5.

### 9.8 Модерация текстов

Фильтр целиком — `docs/MODERATION.md`. Здесь — REST модератора. Роль — `operator` или `moderator` (403 для
остальных), без очереди донатов (`SHOW_DONATIONS=0`) — 404 `moderation_off`. Действия — своё ведро частоты:
10 в секунду на токен (во время рейда тексты снимают пачкой), сверх — 429.

`GET /api/v1/moderation?journal=50` — очередь, журнал (последние N записей, до 500), стоп-лист:

```json
{ "ok": true,
  "status": { "platforms": ["twitch"], "ttsDelaySec": 20, "pending": 1, "blocked": 0, "stats": {} },
  "queue": [{ "id": "webhook:d-1002", "kind": "donation", "source": "webhook", "donor": "Петя", "state": "delayed",
              "reason": null, "categories": ["links"], "titles": ["ссылка"], "text": "заходи на spam.example.com",
              "preview": "заходи на ***", "waitedMs": 4200, "releaseInMs": 15800, "expiresInMs": null }],
  "journal": [{ "seq": 41, "at": 1797050100000, "id": "webhook:d-1001", "kind": "donation", "source": "webhook",
                "donor": "Вася", "state": "released", "action": "allow", "categories": [], "rules": [],
                "reason": null, "classifier": null, "by": "auto", "text": "!насмешка привет" }],
  "blocklist": [{ "key": "вася", "name": "Вася", "at": 1797050000000, "by": "moderator:mod-1", "reason": "спам" }] }
```

- `queue[].text` — сырой текст: его видит только модератор, нигде больше он не показывается и не хранится.
  `preview` — как он выйдет в эфир (с масками); `releaseInMs` — сколько осталось до выхода (`delayed`),
  `expiresInMs` — до истечения (`held`).
- `journal[].text` — что ушло в эфир; для убранного правилами — с категориями вместо найденных мест; для
  остального — `null` (`docs/MODERATION.md` §9). `by` — `auto`, `host` (антиспам сервиса) или роль и `sub` токена.

| Запрос | Тело | Ответ |
|---|---|---|
| `POST /api/v1/moderation/approve` | `{id}` | 200 `{ok: true, state: "released"}` — текст выходит сейчас (`donation.text` с `by: "moderator"`); 400 `nothing_left` — после масок нечего показать |
| `POST /api/v1/moderation/remove` | `{id}` | 200 `{ok: true, state: "removed"}` — текст не выйдет нигде; насмешка и немезида доната идут без него |
| `POST /api/v1/moderation/block` | `{donor}` или `{id}`, `reason?` | 200 `{ok: true, key}` — донатер в стоп-листе, его ждущие тексты сняты; 400 `no_donor` |
| `POST /api/v1/moderation/unblock` | `{donor}` или `{key}` | 200 `{ok: true, key}` — убран из стоп-листа, счётчик нарушений обнулён |

`id` — id доната (`webhook:d-1002`). Нет такого текста в очереди (уже вышел, снят, истёк) — 404 `not_found`; нет
нужного поля — 400 `bad_request`.

```bash
curl -s -X POST https://show.example.com/api/v1/moderation/remove -H "authorization: Bearer $SHOW_MOD_TOKEN" \
  -H "content-type: application/json" --data '{"id":"webhook:d-1002"}'
```

### 9.9 Перезапуск сервиса

Очередь заказов живёт в памяти процесса. Чтобы перезапуск (обновление, падение, `systemctl restart`) не терял донаты и
не исполнял их дважды, сервис ведёт журнал донатов: `SHOW_DONATIONS_LEDGER_FILE`. Код —
`modules/show-service/src/donation-ledger.js`. Staging-скрипт ставит `/opt/show-staging/state/donations-ledger.jsonl`.

- Файл — JSON Lines с правами 0600: «принят» (событие целиком), «ушёл в плагин», «закрыт» (с состоянием).
- При старте сервис читает файл и сжимает его: временный файл и `rename`, полузаписанного файла не бывает.
- Строку, оборванную падением, сервис пропускает (счётчик `corrupt`). Нечитаемый файл — отказ старта с понятной
  ошибкой: шоу, которое молча забыло ключи, может исполнить платный донат дважды.
- Запись не удалась (кончилось место) — сервис работает дальше, счётчик `errors` растёт. При следующем донате файл
  переписывается целиком из памяти, поэтому пропущенные записи в нём снова есть. Не хватило места и на это — запись
  дописывается с новой строки: недописанный хвост портит только себя.
- Текст доната лежит на диске, только пока донат не закрыт (и до следующего сжатия). У закрытого остаётся ключ.

После перезапуска:

| Что | Как |
|---|---|
| Повтор вебхука (`source:id` уже принят) | `duplicates: 1`, второй раз не исполняется. Ключи помнятся сутки — с запасом к окну подписи 300 с и к повторам DonationAlerts после переподключения |
| Донат не закрыт и моложе `SHOW_DONATIONS_RECOVER_SEC` (300 с) | проводится заново: фильтр, ворота, очередь. Сервис ждёт связи с плагином до 30 с: без неё режим сервера не известен |
| Донат не закрыт и старше | `donation.event` со `status: "overlay_only"`, `reason: "restart"` |
| Заказ ушёл в плагин, ответа не было | заново не отправляется: мог исполниться до падения. `overlay_only`, `reason: "restart_unconfirmed"` |

У карточек `restart` и `restart_unconfirmed` текст скрыт (`textState: "hidden"`): он не прошёл фильтр в новом
процессе. Стример видит такие донаты в `overlayOnly.byReason` и `ledger.recovery` в `/api/v1/state`.

Тесты:
- `modules/show-service/test/donation-ledger.test.mjs` — формат, права 0600, сжатие, оборванная строка, сутки
  хранения, ошибки записи;
- `donation-host.test.mjs`, тесты «журнал донатов» — все три исхода и ожидание связи;
- там же «сквозь сервис: перезапуск» — настоящий сервис с вебхуком закрывается и запускается заново. Тот же
  подписанный вебхук даёт `duplicate`, немезида из очереди исполняется плагином.
