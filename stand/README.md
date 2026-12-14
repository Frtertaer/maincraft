# Стенд Maincraft и выкладка на VPS

Один `docker compose` поднимает всё шоу на одном сервере:

```
                         ┌────────────── VPS ───────────────────────────────────────────┐
 OBS, браузер ── https ──▶ Caddy :443 ──▶ show (Rust) :8792 ──ws──▶ paper :8765 (мост)  │
 (панель, оверлей)       │  (профиль tls)   /panel /overlay /api     Paper 1.21.1-133   │
                         │                                           + MaincraftBridge  │
 бот-стример ── 25566 ───▶───────────────────────────────────────────▶ :25565           │
 приложение на ПК ── SSH-туннель ──▶ 127.0.0.1:8766 ─────────────────▶ мост :8765       │
                         └──────────────────────────────────────────────────────────────┘
```

| Сервис | Что это | Порт на хосте |
|---|---|---|
| `paper` | Paper 1.21.1-133 и плагин MaincraftBridge, собранный из `server-pack/paper-plugin` при сборке образа (с JUnit) | Minecraft `127.0.0.1:25566`, мост `127.0.0.1:8766` |
| `show` | Rust show-сервис: REST и WS API v1, веб-панель `/panel`, оверлей OBS `/overlay` | `127.0.0.1:8792` |
| `backup` | архивы мира по расписанию (тот же образ, что `paper`, общий том с миром); см. «Бэкапы мира» | нет |
| `caddy` | TLS (Let's Encrypt) для панели, оверлея и API; только с `--profile tls` | 80, 443 |

Без профиля `tls` стенд не занимает 25565, 80 и 443 и слушает только `127.0.0.1`: рядом может работать
боевой сервер и веб-сервер. Секреты лежат только в `stand/.env` (chmod 600, в git не попадает).

Очередь донатов в Rust пока не перенесена (`SHOW_DONATIONS=0`); донаты в мир по умолчанию выключены и в плагине.
ИИ-Директор по умолчанию выключен. Включить — в `stand/.env`, затем `./stand.sh up`:

```sh
SHOW_BUILD_TARGET=director   # образ сервиса с Node 22 для помощника Директора
SHOW_DIRECTOR=1
SHOW_MEM=256m                # сервис и помощник вместе
```

Директор работает только в SHOW MODE; в CLEAN RUN сервис не пропускает ни одного его кадра (см. `rust/README.md`).

Тонкая настройка (пусто — значения сервиса): `SHOW_DIRECTOR_SEED`, `SHOW_DIRECTOR_MAX_ALIVE`, `SHOW_DIRECTOR_STRESS`,
`SHOW_DIRECTOR_LABELS`, `SHOW_LLM_DEADLINE_MS`, `SHOW_LLM_TIMEOUT_MS`. Реплики мобов через модель: `CE_LLM_PROVIDER`
(`anthropic`, `openai` или `ollama`), `CE_LLM_MODEL`, при необходимости `CE_LLM_BASE_URL`, ключ — в `OPUS_API_KEY` или
`OPENAI_API_KEY`. Ключ получает только помощник Директора; без провайдера мобы говорят заготовленными репликами.

Те же настройки, паузу и перезапуск помощника можно менять на ходу из веб-панели (блок «ИИ-Директор», токен
operator), без правки `.env`. Они живут до перезапуска сервиса.

## Требования к VPS

- Ubuntu 22.04/24.04 или Debian 12, x86_64.
- 2 vCPU (лучше 4), 8 ГБ памяти при `MEMORY=4G`. На 4 ГБ ставьте `MEMORY=2G`: Paper берёт кучу целиком при старте,
  show-сервис ограничен 128 МБ.
- 20 ГБ диска: образы ~1,5 ГБ, мир и архивы растут со временем.
- Для TLS — домен (например `show.example.ru`), A-запись которого указывает на VPS, и открытые 80 и 443.
- Сборка образа Paper скачивает Paper с `fill-data.papermc.io` и сервер Mojang с `piston-data.mojang.com`:
  у VPS должен быть доступ к ним.

## 1. Docker

Официальный репозиторий Docker (docs.docker.com/engine/install/ubuntu); для Debian замените `ubuntu` на `debian`:

```sh
sudo apt-get update && sudo apt-get install -y ca-certificates curl git openssl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"   # перелогиньтесь, чтобы группа применилась
docker compose version            # нужен Compose v2.24+
```

Брандмауэр (ufw): SSH и, для профиля tls, 80 и 443. Порт Minecraft открывать не нужно, пока бот-стример
работает на этом же сервере.

```sh
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
```

Docker публикует порты в обход ufw, поэтому в compose все порты, кроме 80 и 443, привязаны к `127.0.0.1`.

## 2. Код и настройки

```sh
sudo mkdir -p /opt/maincraft && sudo chown "$USER" /opt/maincraft
git clone https://github.com/Frtertaer/maincraft /opt/maincraft && cd /opt/maincraft/stand
git checkout <ветка или тег релиза>
./stand.sh init                     # stand/.env из .env.example со свежими секретами
```

Прочитайте Minecraft EULA (https://aka.ms/MinecraftEULA). Если согласны: `./stand.sh init --accept-eula`
(пишет `EULA=TRUE` в `.env`). Затем откройте `stand/.env` и задайте:

- `MAINCRAFT_STREAMER` — ник бота-стримера (воздействия бьют только по нему);
- `MEMORY` — по памяти VPS;
- `SHOW_DOMAIN` — домен панели, если включаете TLS через Caddy.

## 3. Запуск

```sh
./stand.sh up        # первая сборка 5–10 минут: Paper, плагин с JUnit, Rust-сервис
./stand.sh status
```

`up` ждёт, пока show-сервис подключится к плагину (до 5 минут: первый запуск генерирует мир).
Контейнеры перезапускаются сами (`restart: unless-stopped`) и поднимаются после перезагрузки VPS вместе с Docker.

Остановка: `./stand.sh down`. Мир, ключи оверлея и сертификаты остаются в томах Docker.

## 4. TLS для панели и оверлея

### Вариант А: Caddy из стенда

Порты 80 и 443 свободны, `SHOW_DOMAIN` задан в `.env`:

```sh
docker compose --profile tls up -d
```

Caddy сам получит сертификат Let's Encrypt. Снаружи доступно `https://<домен>/panel`, `/overlay`, `/api/v1/…`
и `wss://<домен>/api/v1/bridge`. Мост плагина наружу не выводится.

### Вариант Б: уже есть nginx

Если 80 и 443 занимает nginx (например, с другим сайтом), Caddy не запускайте, а добавьте сервер:

```nginx
server {
    listen 443 ssl http2;
    server_name show.example.ru;
    ssl_certificate     /etc/letsencrypt/live/show.example.ru/fullchain.pem;   # certbot --nginx -d show.example.ru
    ssl_certificate_key /etc/letsencrypt/live/show.example.ru/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8792;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;       # WebSocket /api/v1/bridge (панель и оверлей)
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
    }
}
# в блоке http, если ещё нет:
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
```

### Без домена

Панель открывается через SSH-туннель: `ssh -L 8792:127.0.0.1:8792 user@vps`, затем `http://127.0.0.1:8792/panel`.

## 5. Панель, оверлей, приложение

```sh
./stand.sh token operator 12h owner   # вход в панель: режим CLEAN/SHOW, воздействия, адреса оверлея
./stand.sh token app 12h site         # токен сайта: воздействия, режим — нет
./stand.sh overlay-url                # адрес оверлея для OBS на 24 ч (https://<домен>/overlay?token=…)
```

Постоянный адрес оверлея (не меняется каждый день) выдаётся в панели, раздел адресов оверлея: ключ `ovk_…`
показывается один раз, в томе `show-keys` хранится только его хеш; отзыв действует сразу.

Приложение Maincraft на ПК подключается к мосту плагина через туннель:
`ssh -N -L 8766:127.0.0.1:8766 user@vps`, адрес моста в приложении — `ws://127.0.0.1:8766/bridge`.

Команды серверу: `./stand.sh console "say привет"`, ответ — в `./stand.sh logs paper`.

## 6. Бэкапы мира

### По расписанию

Сервис `backup` сам делает архив, когда последнему больше `BACKUP_INTERVAL` (по умолчанию `6h`) и Paper на связи:
`save-off` → `save-all flush` → архив `world`, `world_nether`, `world_the_end`, настроек сервера и плагина → `save-on`.
Сервер не останавливается. Архивы лежат в томе (`/data/backups`), хранятся `BACKUP_KEEP` последних (по умолчанию 7,
то есть при 6h — меньше двух суток; на неделю — `BACKUP_KEEP=28`). Настройки — в `stand/.env`:

```sh
BACKUP_INTERVAL=6h   # 30m, 12h, 1d; 0 — только вручную
BACKUP_KEEP=7
AUTO_RESTORE=1       # вернуть повреждённый мир при старте Paper (ниже)
```

После правки — `./stand.sh up`. Ручной и плановый архив не идут одновременно (общий замок), а если сервис остановят
посреди архива, он сначала его доделает и включит автосохранение обратно.

```sh
./stand.sh backups        # архивы в томе и на хосте, итог последнего архива и восстановления
./stand.sh status         # среди прочего — последний архив (ok/fail, когда, какой)
./stand.sh logs backup    # журнал расписания
./stand.sh backup         # архив сейчас, в томе и копия в stand/backups/
```

Копия на другую машину — обязательно: архив на том же диске не спасёт от потери VPS. Раз в день забирать архивы из
тома в `stand/backups/` (crontab -e), а оттуда — rsync к себе:

```cron
45 4 * * * cd /opt/maincraft/stand && ./stand.sh pull-backups >> backups/pull.log 2>&1
```

```sh
rsync -a user@vps:/opt/maincraft/stand/backups/ ./maincraft-backups/
```

### Восстановление

```sh
./stand.sh restore                                            # последний целый архив из тома
./stand.sh restore maincraft-20261213-043000.tar.gz           # архив из тома по имени (./stand.sh backups)
./stand.sh restore backups/maincraft-20261213-043000.tar.gz   # файл на хосте (например, привезённый с другой машины)
```

Paper и сервис `backup` останавливаются на время распаковки. Архив проверяется целиком (gzip читается до конца,
внутри есть `world/level.dat`, и он сам целый); без имени битые архивы пропускаются и берётся следующий по
старшинству. Архив сначала распаковывается рядом, и только потом прежний мир уступает место: если что-то не так,
прежний мир остаётся как был. Заменённый мир не удаляется сразу, а лежит в томе в `/data/.pre-restore` до
следующего восстановления — если вернули не тот архив, его можно достать оттуда.

### Само после падения

Перед каждым запуском Paper (в том числе когда Docker поднимает его после падения или после перезагрузки VPS)
стенд проверяет мир. Если ни `world/level.dat`, ни `world/level.dat_old` не читаются — так бывает, когда сервер
или VPS падает посреди записи, — мир возвращается из последнего целого архива, повреждённый уходит в
`/data/.pre-restore`, и Paper стартует. В журнале Paper (`./stand.sh logs paper`) — строка
`[world] автовосстановление: мир из …`. Если целых архивов нет, Paper стартует с миром как есть.

Это ловит повреждённые данные мира, но не «испорченную игру» (гриф, неудачный плагин): тогда — `./stand.sh restore`
с нужным архивом. Выключить: `AUTO_RESTORE=0`.

## 7. Обновление и откат

```sh
./stand.sh update
```

1. Если сервер работает — архив мира (его имя записывается в `stand/.stand-state`).
2. `git pull --ff-only`.
3. Сборка образов с тегом коммита. Если сборка упала, продолжает работать прежняя версия.
4. Запуск и ожидание связи сервиса с плагином.

Образы прошлой версии остаются, их тег записан в `stand/.stand-state`.

```sh
./stand.sh rollback            # образы прошлой версии, мир как есть
./stand.sh rollback --world    # и мир из архива, сделанного перед update (копия в stand/backups/)
```

Откат меняет только образы. Если в обновлении менялся сам `docker-compose.yml`, верните и файлы:
`git checkout <PREV_REV из .stand-state> && ./stand.sh up`. Старые образы чистятся вручную:
`docker image ls maincraft-show` и `docker image rm …`. Не запускайте `docker image prune -a` перед возможным откатом.

## 8. Проверка стенда

Сквозной тест идёт против запущенного стенда: бот Mineflayer заходит стримером, тест переключает режимы через API
(как панель), шлёт воздействия как сайт и сверяет результат с тем, что видят бот, оверлей и консоль Paper.
Затем перезапускает Paper, делает архив и восстанавливает его.

```sh
(cd agent && npm ci)                                     # Mineflayer, только для теста
MAINCRAFT_STREAMER=StandBot в stand/.env, ./stand.sh up
node stand/e2e/stand-e2e.mjs --json /tmp/stand-e2e.json
```

На боевом мире тест не запускайте: он вызывает мобов и делает архив с восстановлением. Для этого есть CI
(`.github/workflows/stand.yml`): плоский мир во временном томе на раннере GitHub.

Архивы мира проверяет отдельный тест против того же стенда с `BACKUP_INTERVAL=30s` и `BACKUP_KEEP=4` в `.env`:
архивы по расписанию и хранение, метка в мире попадает в архив, падение Paper (`kill -9`) с испорченным
`level.dat` — Docker поднимает сервер, мир возвращается сам, битый «новейший» архив пропускается; затем
`./stand.sh restore`, отказ на битом архиве с прежним миром, `rollback --world`, `backups` и `pull-backups`.
Логику `stand/backup/world.sh` без Docker и Minecraft проверяет `bash e2e/world-test.sh`.

```sh
node e2e/backup-e2e.mjs --json /tmp/backup-e2e.json
```

Без Minecraft (нет EULA или доступа к PaperMC) — заменитель плагина на Node:

```sh
docker compose -f docker-compose.yml -f e2e/compose.fake-paper.yml up -d --build show paper
node e2e/stand-e2e.mjs --fake --no-restart
```

С ИИ-Директором — отдельный тест (`e2e/director-e2e.mjs`): Директор ведёт мобов на живом Paper, реагирует на
изменённые блоки и смерти мобов, переживает падение помощника и перезапуск Paper. Ещё он проверяет пульт
Директора через REST: права ролей, меньше мобов без перезапуска помощника, пауза убирает мобов на сервере,
перезапуск из панели сохраняет паузу. Модель реплик в нём — заглушка
`e2e/llm-stub.mjs` (без ключа и сети), настоящую модель он не проверяет. В CI это задание `director`.

```sh
docker compose -f docker-compose.yml -f e2e/compose.director.yml up -d --build
node e2e/director-e2e.mjs --json /tmp/director-e2e.json
```

### Оверлей рядом с Paper

Бенч `e2e/overlay-bench.mjs` открывает оверлей так же, как OBS (`/overlay?token=…`, 1920×1080), в Chromium без окна
на той же машине, что Paper и show-сервис, и отвечает, держит ли оверлей 60 кадров рядом с живым сервером.
Бот заходит стримером и ходит по кругу, рядом 20, затем 100 мобов, сайт шлёт воздействия каждые 2 с. Сначала
30 с без оверлея, потом 60 с с ним; в обеих фазах меряются TPS и длительности тиков Paper (телеметрия плагина),
CPU и память контейнеров `paper` и `show`; с оверлеем ещё его кадры (FPS, работа кадра, long tasks) и CPU и память
всех процессов Chromium. Пороги: FPS ≥ 58, P99 работы кадра ≤ 16,67 мс, TPS Paper ≥ 19 и не ниже, чем без оверлея,
больше чем на 0,5. Нужен Playwright с Chromium (`npm i -g playwright && playwright install --with-deps chromium`).

```sh
BACKUP_INTERVAL=0 в stand/.env (архив посреди замера исказит TPS), ./stand.sh up
PLAYWRIGHT_MODULE="$(npm root -g)/playwright/index.mjs" node e2e/overlay-bench.mjs --json /tmp/overlay.json --md /tmp/overlay.md
```

В CI это задание `overlay`, таблица с цифрами — в итогах прогона. OBS с кодировщиком x264 и GPU бенч не заменяет:
Chromium рисует оверлей программно, как на VPS без видеокарты.

## Частые проблемы

| Симптом | Что делать |
|---|---|
| `up` ждёт 5 минут и падает | `./stand.sh logs paper`: нет `EULA=TRUE`, мало памяти (`MEMORY`), секрет короче 32 байт |
| `/api/v1/health` — `upstream: unauthorized` | `MAINCRAFT_BRIDGE_SECRET` поменяли только для одного контейнера: `docker compose up -d` пересоздаст оба |
| Caddy: `нужен SHOW_DOMAIN` | задайте домен в `.env` |
| Caddy не получает сертификат | A-запись домена не на VPS или закрыт 80 |
| Панель: 401 | токен истёк (по умолчанию 12 ч): `./stand.sh token operator` |
| Сборка Paper: `curl: … 403` | VPS не достаёт `fill-data.papermc.io` или `piston-data.mojang.com` |
| `./stand.sh status`: последний архив `fail` | `./stand.sh logs backup`; чаще всего Paper не подтвердил сохранение за 120 с (перегружен) — следующая попытка сама |
| `[world] автовосстановление не удалось` | целых архивов нет; мир в томе как был — `./stand.sh restore` с архивом с другой машины |
