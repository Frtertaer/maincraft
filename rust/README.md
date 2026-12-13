# maincraft-show (Rust)

Show-сервис Maincraft на Rust: стоит между мостом плагина Paper и всем, что смотрит или управляет через web
(оверлей OBS, сайт). Он заменяет Node-сервис `modules/show-service` в его основной части и отвечает
тем же протоколом. Плагину и оверлею менять ничего не нужно.

```
плагин Paper ──ws, роль app──▶ maincraft-show ──ws /api/v1/bridge──▶ оверлеи OBS, сайт
                                     └─ REST /api/v1/…, оверлей /overlay и /m/…
```

## Что перенесено

- **Мост к плагину:** hello, resume после разрыва, мир keyframe/delta, ping, переподключение с паузой
  0,5→8 с. Неподтверждённые команды уходят снова с тем же requestId. Сервис сам выпускает себе токен
  моста и обновляет его.
- **Хаб для клиентов:** Bridge Protocol v1 целиком.
  - роли overlay, app и tool;
  - resume, батчи по тику, keyframe каждые 100 тиков, сброс delta при заторе у медленного клиента;
  - лимиты кадра 64 КБ;
  - control.* по 2 в секунду, с идемпотентностью и таймаутом.
- **Режимы:** CLEAN RUN / SHOW MODE как зеркало режима плагина. Воздействия в CLEAN RUN отсекаются ещё в сервисе.
- **REST** `/api/v1/health`, `/state`, `/events`, `/mode`, `/chaos`: коды ответа, CORS, лимиты и тело до 16 КБ,
  как у Node.
- **Оверлей:** `/overlay` (302 с сохранением параметров) и `/m/…` с той же защитой путей.
- **CLI:** `token`, `gen-secret`, `overlay-key`.

Сверх Node, по замечаниям критика (`maincraft-review/review.md`):

| Замечание | Что сделано |
|---|---|
| Нет OpenAPI | `GET /api/v1/openapi.yaml` (файл `show-service/openapi-v1.yaml`) |
| Токен живёт ≤ 24 ч, адрес оверлея в OBS меняется каждый день | Долгие ключи оверлея `ovk_…`: только чтение, в файле хранится лишь хеш. Отзыв — удалить строку, перезапуск не нужен |
| Режим переключает тот же токен app, что шлёт хаос | Режим меняет только токен `operator` (консоль владельца), как теперь и у Node-сервиса и плагина; к плагину сервис ходит ролью operator. `SHOW_MODE_ROLE=app` — ошибка настроек |
| docker-compose занимает 25565/80/443 | Свой compose только для сервиса: сеть хоста, слушает `127.0.0.1:8792`, лимиты памяти и CPU |

## Что пока на Node

- **Очередь донатов** (`SHOW_DONATIONS=1`): вебхук, DonationAlerts, эмулятор, фильтр, антиспам, режиссёр хаоса.
- **ИИ-Директор сервиса** (`SHOW_DIRECTOR=1`) и движок личностей.

С этими флагами Rust-сервис не стартует (код 2) и подсказывает запустить Node-сервис. Он не включает их молча.
Фильтр донатов сейчас дорабатывает другая сессия, поэтому его перенос — следующий этап, после её правок.
Правила фильтра переносятся без изменений.

## Запуск

```sh
cd rust && cargo build --release            # бинарник: rust/target/release/maincraft-show (~2,6 МБ)
./target/release/maincraft-show gen-secret  # дважды: SHOW_API_SECRET и (если нет) MAINCRAFT_BRIDGE_SECRET
cp show-service/.env.example show.env && chmod 600 show.env   # заполнить
./target/release/maincraft-show serve --env show.env
```

Токены и адрес оверлея:

```sh
# адрес для OBS на 24 ч
SHOW_API_SECRET=… maincraft-show token --role overlay --ttl 24h --overlay-url http://127.0.0.1:8792
# постоянный адрес для OBS: ключ печатается один раз, в файле — только хеш
maincraft-show overlay-key --name obs --file /etc/maincraft/overlay-keys --overlay-url http://127.0.0.1:8792
# токен сайта: воздействия (source обязателен), режим — нет
SHOW_API_SECRET=… maincraft-show token --role app --ttl 12h --sub site
# консоль владельца: воздействия и режим clean ↔ show
SHOW_API_SECRET=… maincraft-show token --role operator --ttl 12h --sub owner
```

## Веб-панель

Сервис раздаёт панель управления: `http://127.0.0.1:8792/panel` (редирект на `/m/web-panel/index.html`).
Панель — одна страница без сборки и без внешних CDN: режим CLEAN/SHOW, статус сервиса, плагина и шоу,
лента событий, воздействия, адреса оверлея. Вход — токеном, он уходит только в заголовке `Authorization`.

```sh
# токен панели: смена режима, воздействия, адреса оверлея
SHOW_API_SECRET=… maincraft-show token --role operator --ttl 12h --sub panel
```

Чтобы выдавать и отзывать постоянные адреса оверлея прямо из панели, нужны `SHOW_OVERLAY_KEYS_FILE`
(файл, куда сервису можно писать) и `SHOW_OVERLAY_KEYS_MANAGE=1`. В файле лежат только хеши.
API: `GET /api/v1/whoami`, `GET|POST /api/v1/overlay-keys`, `POST /api/v1/overlay-keys/revoke`
(`openapi-v1.yaml`). Донатов в Rust-сервисе пока нет: панель говорит об этом и умеет смотреть их в Node-сервисе.
Подробности — `modules/web-panel/README.md`.

Служба systemd: `deploy/maincraft-show.service`. Порядок установки описан в начале файла. Там же:

- лимиты MemoryMax=128M и CPUQuota=50%;
- ProtectSystem=strict;
- код 2 (ошибка настроек) не перезапускается.

Docker: `docker compose -f rust/docker-compose.yml up -d --build` (файл `rust/show.env`). Образ около 30 МБ;
в контекст сборки идут только `rust/` и `modules/` (`rust/Dockerfile.dockerignore`).

Порт по умолчанию в примере — **8792**: 8791 занят Node-сервисом staging (`scripts/deploy-staging-linux.sh`),
а 25565, 80 и 443 сервис не трогает. На VPS с боевым Paper запускайте только на свободном локальном порту.
Наружу сервис выводится через уже настроенный TLS-прокси.

## Проверки

```sh
cd rust && cargo test                                   # 22 модульных теста
cargo build --release && cd .. && node --test rust/show-service/compat/*.test.mjs   # 15 тестов совместимости
```

`compat/service.compat.test.mjs` — те же 6 сценариев, что `modules/show-service/test/service.test.mjs`, но сервис
работает отдельным процессом на Rust:

- плагин — настоящий мост на Node;
- клиенты — `BridgeClient` оверлея и сайта;
- conformance моста (25+ проверок) проходит против Rust-сервиса.

`compat/extras.compat.test.mjs` проверяет новые части:

- ключи оверлея и их отзыв;
- роль operator;
- коды ошибок настроек без утечки секретов;
- токены CLI, которые принимает Node;
- SIGTERM: клиентам 1001, выход с кодом 0;
- OpenAPI.

`compat/panel.compat.test.mjs` проверяет API веб-панели: `whoami`, выдачу и отзыв ключей, режим только чтения.
DOM-тест самой панели против живого сервиса: `modules/web-panel/test/panel.e2e.mjs` (нужен jsdom, см. его README).

Нагрузка: `show-service/load/load.mjs` — мост 20 Гц, оверлеи, REST, воздействия и переподключения против бинарника или
Docker-образа с лимитами compose. Результаты и найденные проблемы — `show-service/load/RESULTS.md`.
В контейнере 128 МиБ / 0,5 CPU: 500 оверлеев — 20 кадров/с у каждого, 34 МиБ памяти, 0 обрывов.
