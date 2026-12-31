# deploy — сервис в интернете

Стек на сервере — `deploy/compose.yaml`: Postgres (`db`), API на Node (`api`, Fastify) и интерфейс (`web`, сервер Nuxt); перед ними — nginx на самом сервере (`deploy/nginx.conf`). Образы — `apps/api/Dockerfile` и `apps/web/Dockerfile` (контекст сборки — корень репозитория).

## CI и выкатка из GitHub

Каждый пуш и pull request проходит проверку (`.github/workflows/deploy.yml`):

1. **Проверка** — линтеры (ESLint, ruff для агента), типы, тесты core, api (с Postgres и настоящим агентом на имитации пивоварни) и интерфейса, совпадение `apps/web/openapi.json` со схемами API, схема базы и миграции в синхроне, мёртвый код, тесты агента.
2. **Образы** — `ghcr.io/sansay90/hoplab-api` и `ghcr.io/sansay90/hoplab-web`, теги `latest` и `<коммит>`. Собираются на каждой проверке (сломанный Dockerfile ловится до слияния), публикуются в ghcr только из `main`. Собираются в GitHub, не на сервере: сборке интерфейса нужно больше памяти, чем у сервера.
3. **Выкатка** — **только вручную**: Actions → «Проверка и выкатка» → Run workflow (ветка `main`), флаг «Выкатить на сервер». Job по SSH под пользователем `deploy` кладёт `compose.yaml` и `compose.legacy.yaml` в `/opt/hoplab`, делает `docker compose pull api web` и `up -d --remove-orphans`, затем проверяет `/api/health` снаружи. Миграции базы API применяет сам при старте.

Пуш в `main` сам ничего не выкатывает: сервер может быть недоступен из GitHub (сейчас так и есть — см. «Сервер»), и тогда пуш краснел бы на выкатке. Для выкатки из GitHub нужны секреты репозитория (Settings → Secrets → Actions): `DEPLOY_HOST`, `DEPLOY_SSH_KEY` (закрытый ключ пользователя `deploy`), `DEPLOY_KNOWN_HOSTS` (`ssh-keyscan <адрес>`), `DEPLOY_URL` (адрес сайта).

## Выкатка на сервер без доступа из GitHub

Образы собираются на ПК и переносятся на сервер по SSH; ghcr серверу не нужен. Из корня репозитория:

```sh
TAG=$(git rev-parse --short HEAD)
docker build -f apps/api/Dockerfile -t hoplab-api:$TAG .
docker build -f apps/web/Dockerfile -t hoplab-web:$TAG .
docker save hoplab-api:$TAG hoplab-web:$TAG | gzip | ssh <сервер> 'gunzip | docker load'
scp deploy/compose.yaml deploy/compose.legacy.yaml <сервер>:/opt/hoplab/
# на сервере: образы — свои теги вместо ghcr (переменные API_IMAGE и WEB_IMAGE в .env), затем запуск
ssh <сервер> "cd /opt/hoplab \
  && sed -i -e '/^API_IMAGE=/d' -e '/^WEB_IMAGE=/d' .env \
  && printf 'API_IMAGE=hoplab-api:%s\nWEB_IMAGE=hoplab-web:%s\n' $TAG $TAG >> .env \
  && docker compose up -d --remove-orphans && docker compose ps"
curl -fsS https://<сайт>/api/health
```

`compose.yaml` берёт образы из `API_IMAGE` и `WEB_IMAGE`, а если их нет — из ghcr с тегом `APP_TAG` (по умолчанию `latest`). Старые образы — `docker images hoplab-api`; откатиться на прежний — вернуть его тег в `.env` и `docker compose up -d api web` (схему базы откат образа не возвращает — [docs/operations.md](../docs/operations.md#выкатка)). Перед выкаткой новых Dockerfile'ов или `compose.yaml` — `deploy/scripts/verify-compose.sh` на ПК ([docs/development.md](../docs/development.md#проверка-образов-и-compose-на-пк)).

## Переключение со старого стека

Один раз — переход с сервиса на Python (`compose.legacy.yaml`: `db`, `app`, `web`, том `hoplab_pgdata`) на стек на Node. Реальных пользователей нет, окно простоя ~30 минут допустимо. Новая база — отдельный том `hoplab_pgdata2`; старый том команда переноса только читает, и он остаётся для отката.

**До окна** — на ПК `deploy/scripts/verify-compose.sh` зелёный (он проходит этот же путь на синтетическом дампе); лучше — и перенос копии настоящей базы (`pg_dump` → `import-legacy --verify`) с проверкой руками и настоящим агентом. На сервере:

- новые образы уже там (`docker load` или `docker compose pull`, см. выше), `deploy/compose.yaml` лежит в `/opt/hoplab/compose.yaml`, прежний стек — в `/opt/hoplab/compose.legacy.yaml` (если старый стек запущен другим файлом — дальше вместо `-f compose.legacy.yaml` указывать его);
- `.env` — прежний: `POSTGRES_PASSWORD` тот же (том старой базы инициализирован с ним; в пароле не должно быть `:/@?#%` — он входит в адрес базы), `VAPID_PRIVATE_KEY` тот же (формат ключа совместим); при своих образах — `API_IMAGE`, `WEB_IMAGE`;
- старая база должна быть в томе `hoplab_pgdata` (так его называют и `compose.legacy.yaml`, и прежний compose для ПК; проверить — `docker volume ls`). Если имя другое — у тома `pgdata` в `compose.yaml` указать `external: true` и `name: <имя тома>`;
- агента дома не трогать: тот же адрес и токен, он переподключится сам.

**Окно.** Команды выполнять по одной и смотреть на результат: ошибка в копии базы или в переносе — стоп, новый стек (`api`, `web`) не запускать. Обычная выкатка (`docker compose up -d`, job `deploy`) до конца переноса не годится — она поднимет API на пустой базе. Перед остановкой старого стека закрепить его образы своими тегами (`docker tag <образ сервиса> hoplab:python-legacy`, `docker tag <образ интерфейса> hoplab-web:python-legacy`) и вписать их в `compose.legacy.yaml`: тег `latest` в реестре после переключения — уже новый интерфейс; откат — с `--pull never`.

```sh
cd /opt/hoplab
# 1. остановить старый сервис и интерфейс: после копии в старую базу никто не должен писать
docker compose -f compose.legacy.yaml stop app web
# 2. копия старой базы — хранить и вне сервера
docker compose -f compose.legacy.yaml exec -T db pg_dump -U hoplab -Fc hoplab > ~/hoplab-legacy-$(date +%F).dump
# 3. убрать контейнеры старого стека (том hoplab_pgdata остаётся)
docker compose -f compose.legacy.yaml down
# 4. старая база — второй Postgres на томе hoplab_pgdata (профиль migrate, по умолчанию не запускается)
docker compose --profile migrate up -d --wait legacy-db
# 5. перенос: сначала пробный, потом со сверкой всех таблиц по всем колонкам (новую базу db поднимет сам,
#    миграции в ней команда применяет сама; при расхождении — откат транзакции и код 1)
docker compose run --rm api node dist/cli/import-legacy.mjs --dry-run
docker compose run --rm api node dist/cli/import-legacy.mjs --verify
# 6. запуск нового стека; старую базу остановить (том остаётся)
docker compose up -d api web
docker compose stop legacy-db
docker compose ps        # db, api, web — healthy
```

Если в шаге 5 «база не пуста» (новый стек уже успел подняться и кто-то зарегистрировался): `docker compose down && docker volume rm hoplab_pgdata2`, затем шаг 5 заново. Перенесённое можно перепроверить позже: `docker compose --profile migrate up -d --wait legacy-db && docker compose run --rm api node dist/cli/import-legacy.mjs --verify-only`.

**Проверка после:** вход своей учёткой (первое — старые пароли действуют), каталог, рецепт с фото, аватар, оборудование, партии с журналом; агент на связи (`docker compose logs api`), состояние пивоварни в интерфейсе (поток SSE); `docker stats --no-stream` — `api` и `web` ниже лимитов. Первые дни не варить: записанное в новый стек при откате теряется.

**Старый том `hoplab_pgdata`, копию `pg_dump` и образ прежнего сервиса не удалять месяц.** Потом — `docker volume rm hoplab_pgdata`, а из репозитория убрать `compose.legacy.yaml`, сервис `legacy-db` и том `pgdata` в `compose.yaml`.

**Откат** (nginx не менялся, том старой базы цел):

```sh
cd /opt/hoplab
docker compose --profile migrate down                       # новый стек; тома не удаляются
docker compose -f compose.legacy.yaml up -d --remove-orphans  # прежний: db на томе hoplab_pgdata, app, web
```

Прежним образам (`ghcr.io/sansay90/hoplab`, `hoplab-web`) нужно быть на сервере — до конца месяца не чистить их (`docker image prune -a` не делать).

## Сервер

Прежний VPS (`151.243.208.72`, адрес https://151-243-208-72.sslip.io, секреты `DEPLOY_*` указывают на него) из части сетей сейчас недоступен; сайт работает на домашнем сервере, до которого GitHub не дотягивается, — выкатка туда руками (выше). Устройство одинаковое:

```
/opt/hoplab/
  compose.yaml          из deploy/compose.yaml: db, api, web (и legacy-db для переноса данных, профиль migrate)
  compose.legacy.yaml   прежний стек на Python — только для отката
  .env                  настройки и секреты сервера (образец — deploy/.env.example), только здесь
```

- **nginx** (на сервере, не в Docker) — HTTPS; `/api` (в том числе WebSocket агентов и поток событий) — API на `127.0.0.1:8000`, остальное — интерфейсу на `127.0.0.1:3000`: `/etc/nginx/sites-available/hoplab` ← `deploy/nginx.conf`. Поменяли конфиг — скопировать на сервер и `nginx -t && systemctl reload nginx` (выкатка nginx не трогает).
- **Сертификат** продлевает certbot (таймер systemd, плагин nginx) по `server_name`.
- **База** — Postgres в контейнере (`shared_buffers=64MB`, `max_connections=20`), том `hoplab_pgdata2`. Наружу не открыта. Том `hoplab_pgdata` — база прежнего сервиса: нужна переносу данных и откату, месяц после переключения не удалять.
- **Память**: `api` и `web` — `mem_limit: 256m`, `NODE_OPTIONS=--max-old-space-size=192`; замеры — [docs/operations.md](../docs/operations.md#память-контейнеров).
- **VPS:** подкачка 1 ГБ (`/swapfile`) — памяти меньше гигабайта; пользователь `deploy` — в группе docker, вход только по ключу; на том же сервере работает VPN AmneziaWG — его не трогать.

## Настройки сервера (`/opt/hoplab/.env`)

- `APP_URL` — адрес сайта: ссылки в письмах и проверка, что запросы пришли с него.
- `ADMIN_EMAILS` — почты администраторов. Регистрация с такой почтой сразу получает роль администратора (права администратора — после подтверждения почты); остальные — пользователи.
- `SMTP_*` — письма. Пока пусто, письма со ссылками только в журнале сервиса (`docker compose logs api`) — для открытой регистрации SMTP обязателен.
- `VAPID_*` — уведомления, `POSTGRES_PASSWORD` — база.
- `API_IMAGE`, `WEB_IMAGE` — свои образы вместо ghcr (сервер без доступа к ghcr); `APP_TAG` — тег образов ghcr.

## Агент у пивоварни

Агент работает дома, рядом с пивоварней, и сам подключается к серверу: в `agent/.env` — `SERVICE_URL=wss://<сайт>/api/agent` и токен агента; запуск — `docker compose up -d --build` в `agent/` или из `.venv` ([agent/README.md](../agent/README.md#запуск)). Токен выдаётся на сервере:

```sh
cd /opt/hoplab && docker compose exec api node dist/cli/agents.mjs new "Название" --email <почта владельца>
```

## Данные старой установки

В базе, перенесённой со старой установки «у себя на ПК», рецепты и пивоварня, заведённые до появления входа, принадлежат учётке без почты. Регистрация её не забирает — данные владельцу отдаёт оператор:

```sh
cd /opt/hoplab && docker compose exec api node dist/cli/owner.mjs <почта владельца>
```

Учётке назначается эта почта (не подтверждена, пароля нет; роль администратора — если адрес в `ADMIN_EMAILS`), id и данные остаются на месте. Дальше владелец на сайте жмёт «Забыли пароль» и задаёт пароль по ссылке из письма (без SMTP — ссылка в `docker compose logs api`); новый пароль подтверждает почту. Учётки без почты нет, их несколько или почта уже занята — команда отказывает и ничего не меняет.

## Полезное

```sh
cd /opt/hoplab
docker compose ps                     # что запущено
docker compose logs -f api            # журнал API
docker compose exec db psql -U hoplab hoplab
```
