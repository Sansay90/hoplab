# deploy — сервис в интернете

Каждый пуш в `main` выкатывается сам (`.github/workflows/deploy.yml`); pull request проходит проверку и сборку образов (без публикации):

1. **Проверка** — линтеры (ruff, ESLint), тесты сервиса с Postgres, агента, api, core и интерфейса, типы интерфейса, сверка схемы API с типами интерфейса.
2. **Образы** — API на Node (`apps/api/Dockerfile` → `ghcr.io/sansay90/hoplab-api`), интерфейс, сервер Nuxt (`apps/web/Dockerfile` → `ghcr.io/sansay90/hoplab-web`) и, пока жив `service/`, прежний сервис на Python (`service/Dockerfile` → `ghcr.io/sansay90/hoplab`, нужен для отката); у каждого теги `latest` и `<коммит>`. Собираются в GitHub, не на сервере: сборке интерфейса нужно больше памяти, чем у сервера.
3. **Сервер** — по SSH под пользователем `deploy`: свежие `compose.yaml` (новый стек) и `compose.legacy.yaml` (откат) в `/opt/hoplab`, `docker compose pull api web`, `up -d --remove-orphans`. Миграции базы API применяет сам при старте. После выкатки — проверка `/api/health` снаружи.

Повторить выкатку без пуша — Actions → «Проверка и выкатка» → Run workflow.

## Сервер

Сейчас: VPS `151.243.208.72`, Ubuntu 24.04, адрес сайта — https://151-243-208-72.sslip.io (sslip.io отдаёт IP по имени, сертификат — Let's Encrypt). На том же сервере работает VPN (AmneziaWG) — его не трогать.

```
/opt/hoplab/
  compose.yaml          из deploy/compose.yaml — кладёт выкатка: db, api, web (и legacy-db для переноса данных, профиль migrate)
  compose.legacy.yaml   прежний стек на Python — только для отката, кладёт выкатка
  .env           секреты сервера (образец — deploy/.env.example), только здесь
```

- **nginx** (на сервере, не в Docker) — HTTPS; `/api` (в том числе WebSocket агентов и поток событий) — API на `127.0.0.1:8000`, остальное — интерфейсу на `127.0.0.1:3000`: `/etc/nginx/sites-available/hoplab` ← `deploy/nginx.conf`. Поменяли конфиг — скопировать на сервер и `nginx -t && systemctl reload nginx` (выкатка nginx не трогает).
- **Сертификат** продлевает certbot (таймер systemd, плагин nginx) по `server_name`.
- **База** — Postgres в контейнере (`shared_buffers=64MB`, `max_connections=20`), том `hoplab_pgdata2`. Наружу не открыта. Том `hoplab_pgdata` — база прежнего сервиса: нужен переносу данных и откату, месяц после переключения не удалять.
- **Память**: `api` и `web` — `mem_limit: 256m`, `NODE_OPTIONS=--max-old-space-size=192`; замеры — [docs/operations.md](../docs/operations.md#память-контейнеров).
- **Переключение со стека на Python и откат** — пошагово в [docs/operations.md](../docs/operations.md#переключение-со-стека-на-python-на-стек-на-node). Проверка стека на ПК до переключения — `deploy/scripts/verify-compose.sh` ([docs/development.md](../docs/development.md#проверка-образов-и-compose-на-пк)).
- **Подкачка** 1 ГБ (`/swapfile`): памяти у сервера меньше гигабайта.
- **Пользователь `deploy`** — в группе docker, вход только по ключу; закрытая часть ключа — в секретах GitHub.

Секреты репозитория (Settings → Secrets → Actions): `DEPLOY_HOST`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` (`ssh-keyscan <адрес>`), `DEPLOY_URL`.

## Настройки сервера (`/opt/hoplab/.env`)

- `APP_URL` — адрес сайта: ссылки в письмах и проверка, что запросы пришли с него.
- `ADMIN_EMAILS` — почты администраторов. Регистрация с такой почтой сразу получает роль администратора и забирает данные, заведённые до входа; остальные — пользователи.
- `SMTP_*` — письма. Пока пусто, письма со ссылками только в журнале сервиса (`docker compose logs api`) — для открытой регистрации SMTP обязателен.
- `VAPID_*` — уведомления, `POSTGRES_PASSWORD` — база.

## Агент у пивоварни

Агент работает дома, рядом с пивоварней, и сам подключается к серверу: в `agent/.env` — `SERVICE_URL=wss://151-243-208-72.sslip.io/api/agent` и токен агента; запуск — `docker compose up -d --build` в `agent/` или из `.venv` ([agent/README.md](../agent/README.md#запуск)). Токен выдаётся на сервере:

```sh
cd /opt/hoplab && docker compose exec api node dist/cli/agents.mjs new "Название" --email <почта владельца>
```

## Полезное

```sh
cd /opt/hoplab
docker compose ps                     # что запущено
docker compose logs -f api            # журнал API
docker compose exec db psql -U hoplab hoplab
```
