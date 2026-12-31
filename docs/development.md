# Разработка

Как устроен проект — [architecture.md](./architecture.md). Нужны Node.js 24, pnpm 10 (`corepack enable` или `npm i -g pnpm@10.33.0`), Docker (база для API и тестов) и, для агента и дымовых тестов хаба, Python 3.13.

## Первый запуск

```sh
# из корня репозитория: монорепа pnpm (apps/web, apps/api, packages/core)
pnpm install

# база — в Docker, 127.0.0.1:5433 (только этот ПК)
docker compose -f compose.dev.yaml up -d --wait

# API: настройки — apps/api/.env (секретов в образце нет; база — из compose.dev.yaml)
cp apps/api/.env.example apps/api/.env
pnpm --filter @hoplab/api dev             # http://127.0.0.1:8000, документация API — /docs; миграции — при старте

# интерфейс — во втором окне
pnpm --filter @hoplab/web dev             # http://localhost:3000; /api Nuxt проксирует API на :8000

# агент — если рядом есть пивоварня (ключи — agent/README.md)
cd agent
cp .env.example .env                      # SERVICE_URL=ws://127.0.0.1:8000/api/agent, AGENT_TOKEN, BREWERY_IP
python -m venv .venv                      # активировать: .venv\Scripts\activate (Windows) или source .venv/bin/activate
pip install -r requirements-dev.txt
python -m agent
```

Первый зарегистрировавшийся на своём ПК — администратор. Токен агента: `pnpm --filter @hoplab/api agents new "Название" --email <почта>` (после регистрации в интерфейсе). Ключ уведомлений в браузер — `pnpm --filter @hoplab/api vapid` → `VAPID_PRIVATE_KEY` в `apps/api/.env`. Базу остановить — `docker compose -f compose.dev.yaml down` (данные остаются в томе), стереть — `down -v`.

Весь стек в Docker, как на сервере (`deploy/compose.yaml`: база, `api`, `web`), — проверочным скриптом ниже (`KEEP=1` оставляет его запущенным); агент в Docker — `docker compose up -d --build` в `agent/`.

## Проверки

Те же, что в CI (`.github/workflows/deploy.yml`), — перед пушем:

```sh
pnpm install --frozen-lockfile                # из корня репозитория
pnpm lint && pnpm typecheck && pnpm test      # web, api, core; границы слоёв — тест apps/api/test/boundaries.test.ts
pnpm --filter @hoplab/api db:check            # схема базы и миграции в синхроне
pnpm knip && pnpm audit --audit-level high
ruff check agent                              # из корня (настройки — ruff.toml)
cd agent && pytest
```

- **Тесты api** (vitest, `apps/api/test`): приложение собирается через `buildApp` и опрашивается `app.inject()`; тесты с базой — на настоящем Postgres по `TEST_DATABASE_URL` (имя базы обязано кончаться на `_test`: она очищается; создаётся сама, схема — миграциями): `TEST_DATABASE_URL=postgresql://hoplab:hoplab@127.0.0.1:5433/hoplab_test pnpm test` (база из `compose.dev.yaml`). Без переменной тесты базы пропускаются. Файлы тестов api идут по очереди (`fileParallelism: false`) — не задавайте `VITEST_MAX_WORKERS`.
- **Сквозные тесты хаба** (`apps/api/test/hub*.test.ts`, `brewery-http.test.ts`) — настоящий сервис на порту и Postgres; агент — быстрый TS-клиент протокола (`test/support/agent.ts`), а в дымовых тестах — настоящий агент на Python с имитацией пивоварни (`test/support/fake_agent.py`) из `agent/.venv`: `python -m venv agent/.venv && agent/.venv/bin/pip install -r agent/requirements.txt` (агенту нужен Python 3.13; путь к другому Python — `HOPLAB_AGENT_PYTHON`). Без venv дымовые тесты пропускаются.
- **Тесты core** (`packages/core/test`, порог покрытия 90 % строк) — в том числе закреплённые образцы `test/cases/*.json` (расчёт, программа, пересчёт, брожение, напоминания, каталог оборудования): ожидания когда-то посчитал прежний сервис на Python; правило изменилось намеренно — ожидания правятся руками в том же изменении.
- **Тесты интерфейса** (vitest) — чистые утилиты вида `app/utils`, без Nuxt: `apps/web/test/unit`. **Тесты агента** (pytest) — `agent/tests`, без пивоварни и сервиса.
- **Перенос данных** (`apps/api/test/import-legacy.test.ts`, `auth-compat.test.ts`) — на закреплённом синтетическом дампе старой базы `apps/api/test/fixtures/legacy.sql`. Его собрал код прежнего сервиса на Python; генератор ушёл вместе с сервисом (история — в git), так что дамп больше не пересоздаётся.
- **Автоисправления:** `pnpm lint:fix`, `ruff check --fix agent`.

## Проверка образов и compose на ПК

Перед выкаткой, переключением со старого стека и при правке `apps/api/Dockerfile`, `apps/web/Dockerfile` или `deploy/compose.yaml`:

```sh
deploy/scripts/verify-compose.sh              # собрать образы hoplab-api:step8 и hoplab-web:step8, проверить, убрать за собой
SKIP_BUILD=1 deploy/scripts/verify-compose.sh # образы уже собраны
KEEP=1 deploy/scripts/verify-compose.sh       # оставить стек для отладки (потом: docker compose -p hoplab-step8 --profile migrate down -v)
```

Скрипт поднимает во временном проекте compose `hoplab-step8` (свободные порты, пароль и `.env` во временной папке) настоящий `deploy/compose.yaml` с подменой образов и портов (`deploy/scripts/verify-compose.override.yaml`) и проходит путь переключения: «старая» база `legacy-db` из синтетического дампа `apps/api/test/fixtures/legacy.sql` → `import-legacy --dry-run` и `--verify` командами как на сервере → `api` и `web` healthy → по HTTP вход паролем фикстуры, каталог, перенесённое фото и аватар, оборудование → загрузка фото (JPEG 12 Мпкс, PNG 8 Мпкс, одновременные) и аватара через `sharp` на alpine → команды образа (`vapid`, `openapi`, `import-legacy`), пользователь `node`, остановка по SIGTERM с открытым потоком SSE (код 0, быстрее 12 с), отсутствие OOM → печатает память (`docker stats`, `memory.peak`). В конце удаляет контейнеры, сеть и тома проекта `hoplab-step8` (и только его). Вход — только пользователями фикстуры, к настоящим сервисам скрипт не обращается.

## Как вносить изменения

- **API** (`apps/api`) — слои, запреты и чек-лист ревью: раздел «Архитектура API» в [CLAUDE.md](../CLAUDE.md); нарушенная граница не проходит `pnpm lint`. Новый раздел — `pnpm new:module <имя>`.
- **Схемы API** — zod в `schemas.ts` раздела. Поменял — `pnpm api:types` в `apps/web`: выгружает `apps/web/openapi.json` из API, по нему nuxt-open-fetch строит типизированные `$api` / `useApi`. Руками типы не пишутся; файл — в тот же коммит, иначе красный `apps/api/test/contract.test.ts`.
- **Схема базы.** Правка `apps/api/src/db/schema.ts` → `pnpm --filter @hoplab/api db:generate` → папка `apps/api/drizzle/` в тот же коммит; миграции применяются при старте API. Применённые миграции не правятся. Новая колонка — ещё и пара в сверке переноса (`src/db/legacy/verify.ts`, иначе тест красный).
- **Расчёты и правила рецепта** — только в `packages/core`: им пользуются и интерфейс, и API.
- **Интерфейс** (`apps/web`) — компоненты Legato UI (`import { WlButton } from 'legato-ui'`), раскладка — утилиты Tailwind, цвета — утилиты на токенах темы (`text-muted`, `bg-elevated`, `text-primary`) или `var(--wl-…)`, а не палитра Tailwind; текст значимого содержимого — не мельче 14 px. Взяли компонент Legato, которого ещё не было, — его стили строкой в `app/assets/css/legato/components.css`, иначе он придёт без стилей. Устройство и подводные камни — [design/legato-migration.md](./design/legato-migration.md).
- **Протокол агента** — меняются обе стороны: `apps/api/src/brewery/protocol.ts` и `hub.ts` ↔ `agent/agent/link.py`, описание — `agent/README.md`, «Протокол».
- **Тексты** — по-русски, для пивовара, а не для разработчика: в интерфейсе нет инструкций про запуск, Docker и т. п. Комментарии в коде и сообщения коммитов — тоже по-русски.

## Выкатка

Пуш в `main` → CI: линтеры, тесты, образы `ghcr.io/sansay90/hoplab-api` и `hoplab-web` (из `main` — в ghcr). На сервер — только вручную: запуском workflow с флагом «Выкатить на сервер» или, если сервер недоступен из GitHub, руками (`docker save | ssh … docker load`). Сервер, секреты и пошаговые команды — [deploy/README.md](../deploy/README.md).
