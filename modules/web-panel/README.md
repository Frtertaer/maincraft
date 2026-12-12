# Веб-панель управления Maincraft

Одна страница для владельца шоу:

- режим **CLEAN / SHOW** — переключение с подтверждением, только токеном с правом смены режима;
- статус: сервис, мост плагина, TPS/MSPT, стример, шоу;
- донаты и их история (только когда панель смотрит в Node-сервис, см. ниже);
- лента событий с фильтрами;
- воздействия (хаос) — в режиме SHOW;
- постоянные адреса оверлея для OBS: список, выдача, отзыв.

Без сборки, без зависимостей и без внешних CDN: `index.html`, `panel.css`, `panel.js`, `lib.js`.
Строгая CSP в самой странице. Текст зрителей вставляется только как текст.

## Запуск через Rust-сервис (основной вариант)

Сервис уже раздаёт `modules/` по `/m/…`, отдельный веб-сервер не нужен.

```sh
SHOW_API_SECRET=… maincraft-show token --role operator --ttl 12h --sub panel   # токен для входа
```

Откройте `http://127.0.0.1:8792/panel` (порт — ваш `SHOW_HTTP_PORT`) и вставьте токен.

- Токен уходит только в заголовке `Authorization`. В адресе его нет: если кто-то откроет панель с `?token=…`,
  панель уберёт его из адреса, а `/panel` не переносит параметры.
- Хранится в `sessionStorage` вкладки. Галочка «Запомнить» кладёт его в `localStorage` этого браузера;
  «Выйти» стирает оба.
- Роль `app` видит всё и шлёт воздействия; режим — только если `SHOW_MODE_ROLE=app`.
  Роль `operator` может всё, включая адреса оверлея. `overlay` и `tool` — только чтение.

### Адреса оверлея из панели

В env Rust-сервиса:

```sh
SHOW_OVERLAY_KEYS_FILE=/var/lib/maincraft-show/overlay-keys   # файл, куда сервису можно писать
SHOW_OVERLAY_KEYS_MANAGE=1
```

Под systemd `/etc/maincraft` для службы только для чтения, поэтому файл кладётся в `/var/lib/maincraft-show`
(`StateDirectory` в `rust/deploy/maincraft-show.service`). Если там уже есть ключи, выданные командой
`maincraft-show overlay-key`, переложите файл туда и отдайте владельцу каталога (`DynamicUser`):
`chown --reference=/var/lib/maincraft-show /var/lib/maincraft-show/overlay-keys`.

Выданный адрес показывается один раз, в файле остаётся только SHA-256. Отзыв действует сразу: OBS с этим
адресом получает отказ. Без `MANAGE` панель только показывает список (имя и первые 8 знаков хеша).

## Отдельно за nginx

Обычно не нужно. Если панель и API должны жить под одним адресом за прокси, отдайте всё на сервис:
панель обращается к API того же адреса, откуда загружена.

```nginx
# локальный порт для SSH-туннеля; 25565, 80 и 443 не занимаются
server {
    listen 127.0.0.1:8793;
    location = /panel        { proxy_pass http://127.0.0.1:8792; }
    location /m/web-panel/   { proxy_pass http://127.0.0.1:8792; }
    location /api/v1/        { proxy_pass http://127.0.0.1:8792; }
}
```

С ноутбука: `ssh -L 8793:127.0.0.1:8793 user@сервер`, потом `http://127.0.0.1:8793/panel`.

Если наружу уже смотрит TLS-прокси сайта на 443, добавьте те же три `location` в его `server`, а не новый
слушатель. Наружу — только по `https://`. Панель управляет шоу, поэтому кроме токена разумно закрыть её
`allow`/`deny` по адресам или basic-auth на прокси.

Панель можно раздать и как статику (`root` на `modules/`), а сервис указать в «Другой сервер» на экране входа.
Тогда сервису нужен этот сайт в `SHOW_CORS_ORIGINS`.

## Донаты

В Rust-сервисе донатов пока нет (`state.donations.enabled = false`), панель так и пишет. Очередь донатов
работает в Node-сервисе (`node scripts/show-service.mjs`). Он раздаёт ту же панель по
`/m/web-panel/index.html`; там видны донаты и их история, но выдачи адресов оверлея нет — это API только
Rust-сервиса. Можно и из панели на Rust: «Другой сервер» на экране входа → адрес Node-сервиса.

## API, которое добавлено для панели (Rust)

- `GET /api/v1/whoami` — роль, `sub`, срок токена и что ему можно.
- `GET /api/v1/overlay-keys` — список ключей (operator).
- `POST /api/v1/overlay-keys` `{"name":"obs"}` — выдать (operator + `MANAGE`).
- `POST /api/v1/overlay-keys/revoke` `{"name":"obs"}` — отозвать (operator + `MANAGE`).
- `GET /panel` → 302 на `/m/web-panel/index.html`.

Описание и коды ошибок — `rust/show-service/openapi-v1.yaml`.

## Тесты

```sh
cd modules && node --test web-panel/test/*.test.mjs          # 7 модульных, входят в npm test
cd rust && cargo build --release && cargo test && cd ..
node --test rust/show-service/compat/*.test.mjs              # 15, в том числе API панели
npm i --prefix /tmp/panel-tools jsdom@26
JSDOM_MODULE=/tmp/panel-tools/node_modules/jsdom/lib/api.js node --test modules/web-panel/test/panel.e2e.mjs
```

`panel.e2e.mjs` загружает настоящий `index.html` и `panel.js` в DOM jsdom и ходит настоящим `fetch` в живой
Rust-сервис с мостом плагина, а затем в Node-сервис с эмулятором донатов. Браузерный движок, вёрстку и CSS он
не проверяет.
