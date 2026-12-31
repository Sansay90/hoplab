# Эксплуатация

Как жить с сервисом на сервере: выкатка и откат, частые операции, «что делать, если…». Как сервер настроен — [deploy/README.md](../deploy/README.md).

Все команды — на сервере в `/opt/hoplab` под пользователем `deploy` (или root):

```sh
cd /opt/hoplab
docker compose ps                     # что запущено
docker compose logs -f api            # журнал API (web — интерфейса, сервера Nuxt)
docker compose exec api node dist/cli/<команда>.mjs   # команды API: vapid, openapi, agents (хаб), import-legacy
docker compose exec db psql -U hoplab hoplab    # база
```

На том же сервере работает VPN AmneziaWG (контейнер `amnezia-awg2`) — его не трогать.

## Выкатка

- **Обычная:** пуш в `main` → GitHub Actions: проверки → образы `ghcr.io/sansay90/hoplab-api:<коммит>` и `hoplab-web` → сервер → проверка `/api/health`. Миграции API применяет сам при старте.
- **Повторить** без пуша — Actions → «Проверка и выкатка» → Run workflow.
- **Откатить:** надёжно — `git revert` плохого коммита и пуш. Быстро — прежний образ, если он ещё на сервере (`docker images ghcr.io/sansay90/hoplab-api`): `APP_TAG=<коммит> docker compose up -d api web`. Схему базы откат образа **не** возвращает (миграции Drizzle только вперёд): если новая версия принесла миграцию, старый код может с ней не работать — тогда `git revert` с новой миграцией «назад» или восстановление базы из бэкапа (ниже).

## Переключение со стека на Python на стек на Node

Один раз, при слиянии ветки `node` в `main`. Реальных пользователей нет, окно простоя ~30 минут допустимо. Новые образы собираются и публикуются только при пуше в `main`, поэтому слияние и есть выкатка: CI положит на сервер `compose.yaml` нового стека и `compose.legacy.yaml`, подтянет `api` и `web`, поднимет их на **пустой** базе (`pgdata2`) и снесёт старые контейнеры `app` и `web` как лишние (`--remove-orphans`). Данные переносятся сразу после. Том `hoplab_pgdata` (старая база) выкатка не трогает.

**До слияния** (на ПК и на сервере):

1. На ПК: `deploy/scripts/verify-compose.sh` — зелёный; перенос на копии настоящей базы (`pg_dump` прода → `import-legacy --verify`) и проверка руками и настоящим агентом (в `agent/.env` временно `SERVICE_URL` на ПК).
2. В `/opt/hoplab/.env`: `VAPID_PRIVATE_KEY` тот же (формат ключа совместим), остальное как есть; пароль `POSTGRES_PASSWORD` без символов `:/@?#%` (он входит в адрес базы).
3. Агент дома не трогать: он переподключится сам (тот же токен и адрес).

**Окно:**

```sh
cd /opt/hoplab
# 1. остановить старый стек: после копии в старую базу писать больше никто не должен
docker compose stop app web
# 2. копия старой базы (старый compose.yaml ещё на месте); хранить и вне сервера
docker compose exec -T db pg_dump -U hoplab -Fc hoplab > ~/hoplab-legacy-$(date +%F).dump
# 3. слить node → main; дождаться зелёной выкатки (Actions). Если CI красный — вернуть сайт: docker compose start app web
#    После выкатки api и web уже работают на пустой базе — остановить сразу, пока в неё никто не зарегистрировался:
docker compose stop api web
# 4. старая база — второй Postgres на томе hoplab_pgdata (по умолчанию не запускается; прежний db выкатка заменила новым)
docker compose --profile migrate up -d --wait legacy-db
# 5. сначала пробный прогон, потом настоящий перенос со сверкой (миграции новой базы команда применяет сама)
docker compose run --rm api node dist/cli/import-legacy.mjs --dry-run
docker compose run --rm api node dist/cli/import-legacy.mjs --verify
# 6. поднять новый стек; старую базу остановить (её том остаётся)
docker compose up -d api web
docker compose stop legacy-db
docker compose ps    # api и web — healthy
```

Если в шаге 5 «база не пуста» (кто-то успел зарегистрироваться): `docker compose down && docker volume rm hoplab_pgdata2`, затем `docker compose up -d db` и шаг 5 заново.

**Проверка после:** вход своей учёткой (первое), каталог, рецепт с фото, аватар, `/docs`; агент подключился (`docker compose logs api`), поток событий (SSE) в интерфейсе; `docker stats --no-stream` — `api` и `web` ниже лимитов. Первые дни не варить: записанное в новый стек при откате теряется.

**Откат** (nginx не менялся, том старой базы цел):

```sh
cd /opt/hoplab
docker compose --profile migrate down            # новый стек (тома не удаляются)
docker compose -f compose.legacy.yaml up -d --remove-orphans    # прежний: app, web, db на томе hoplab_pgdata
```

Образ `ghcr.io/sansay90/hoplab:latest` (сервис на Python) собирается из `main`, пока жив `service/`. Старые контейнеры, образы и тома `hoplab_pgdata`, копии `pg_dump` — не удалять месяц; потом: `docker volume rm hoplab_pgdata`, `compose.legacy.yaml` и сервис `legacy-db` вместе с томом `pgdata` убрать из репозитория.

## Память контейнеров

Замер на ПК (`deploy/scripts/verify-compose.sh`, перенесённые данные фикстуры, лимит `api` и `web` — 256 МБ каждый, `shared_buffers=64MB`, `max_connections=20`):

| Контейнер | В покое | После загрузок фото | Пик (cgroup `memory.peak`) |
|---|---|---|---|
| `db` | ~38 МиБ | ~33–42 МиБ | — |
| `api` | ~51 МиБ | ~52–55 МиБ | ~71 МиБ (JPEG 12 Мпкс и PNG 8 Мпкс по очереди, четыре 12-Мпкс загрузки разом, аватары) |
| `web` | ~29–32 МиБ | ~29–31 МиБ | — |

Контейнер `api` не убивался по памяти и не перезапускался (`OOMKilled=false`). Остановка (`docker compose stop api`, в том числе с открытым потоком SSE) — 0,4–0,5 с, код выхода 0. Замер на сервере — `docker stats --no-stream` в первые дни после переключения (запишите числа сюда).

## Частые операции

### Токен агента

Пока нет привязки по коду с сайта, токен выдаёт оператор:

```sh
docker compose exec api node dist/cli/agents.mjs new "Название" --email <почта владельца>
docker compose exec api node dist/cli/agents.mjs list --email <почта владельца>
```

(Команда `agents` появится с хабом пивоварни — слияние ветки хаба.) Токен печатается один раз — передать владельцу пивоварни для `AGENT_TOKEN` в `agent/.env`. Отозвать — удалить строку из `agents` (`delete from agents where name = …`); отзыв с сайта — в планах.

### Администратор

- Почты из `ADMIN_EMAILS` в `.env` получают роль администратора при **регистрации**.
- Уже зарегистрированному — роль даёт другой администратор («Пользователи»), а если администраторов нет: `update users set role = 'admin' where email = '…';`.

### Письма без SMTP

Пока `SMTP_HOST` пуст, письма не уходят, а их текст со ссылкой пишется в журнал:

```sh
docker compose logs api | grep -E "verify\?token|reset\?token"
```

Подключить SMTP — `SMTP_HOST`, `SMTP_PORT` (465 — SSL, иначе STARTTLS), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` в `.env`, затем `docker compose up -d api`.

### Ключ уведомлений

`docker compose exec api node dist/cli/vapid.mjs` → строку в `.env` (`VAPID_PRIVATE_KEY`) → `docker compose up -d api`. После смены ключа браузеры подпишутся заново при следующем открытии сайта.

### Бэкап базы

**По расписанию бэкапа пока нет** — это первое, что нужно сделать до открытия регистрации, и хранить копии не на этом же сервере. Вручную:

```sh
docker compose exec -T db pg_dump -U hoplab -Fc hoplab > hoplab-$(date +%F).dump      # копия
docker compose exec -T db pg_restore -U hoplab -d hoplab --clean < hoplab-2026-10-27.dump   # восстановить
```

### Сертификат и nginx

- Сертификат Let's Encrypt продлевает certbot сам (таймер systemd); проверка — `certbot renew --dry-run` (root).
- Конфиг nginx — `deploy/nginx.conf` → `/etc/nginx/sites-available/hoplab`, затем `nginx -t && systemctl reload nginx`. Выкатка nginx не трогает.

## Что делать, если…

**Сайт не открывается.** `docker compose ps`: `api` или `web` (интерфейс) не `healthy` → `docker compose logs api` / `logs web` — чаще всего упала миграция или нет переменной в `.env`. nginx отвечает 502 на страницы — не слушает `web` (`127.0.0.1:3000`), на `/api` — `api` (`127.0.0.1:8000`). Страницы открываются, а рецептов нет — `web` не достучался до сервиса (`NUXT_API_SERVER` в `compose.yaml`).

**CI красный.** Job «Сервис и агент» — линтер ruff, тесты или устаревший `apps/web/openapi.json` (в `apps/web`: `pnpm api:types`). Job «Node» — ESLint (в том числе границы слоёв api), типы, vitest или knip. Job «Уязвимости зависимостей» (`pnpm audit`) и «Секреты в истории» — gitleaks нашёл ключ или пароль в коммите — это отдельные отметки, срочную правку в `main` они не держат. Пока проверка красная, образ не собирается, а на сервер ничего не уходит. Сборка образов идёт на каждой проверке, публикация и выкатка — только из `main`.

**Агент не подключается.** Журнал агента (`docker compose logs -f` в `agent/` или окно `python -m agent`):
- «сервис не принял агента — проверьте AGENT_TOKEN» — токен неверный или отозван;
- «нет связи с сервисом» — адрес `SERVICE_URL` (`wss://<сайт>/api/agent`), интернет, сервис;
- агент подключился и сразу отключился — пивоварня уже привязана к другому пользователю (в журнале сервиса — «агент … не представился»).

**Пивоварня «не в сети», а агент на связи.** Агент не достучался до пивоварни: адрес `BREWERY_IP` (закрепить в роутере), пивоварня в той же сети, не больше трёх локальных подключений к модулю Tuya (агент, Smart Life, …). Ключ сменился после повторной привязки в Smart Life — заново получить `devices.json` ([agent/README.md](../agent/README.md#ключи-пивоварни-один-раз)).

**Письмо со ссылкой не пришло.** Без SMTP — ссылка в журнале (выше). С SMTP — в журнале «письмо на … не отправлено» с причиной. Лимит — 5 писем на почту в час.

**«Слишком много попыток».** Лимиты в памяти API: пройдут сами через 15 минут (вход) или час (письма); перезапуск сервиса их сбрасывает.

## У себя на ПК

```sh
cd service && docker compose up -d db          # база для разработки и тестов
cd service && docker compose up -d --build     # + сервис и интерфейс, как на сервере: http://127.0.0.1:3000
cd agent && docker compose up -d --build       # агент — к адресу из agent/.env
```

Агент у пивоварни можно запускать и на ПК, и на Raspberry Pi или NAS — ему нужны только домашняя сеть и интернет.
