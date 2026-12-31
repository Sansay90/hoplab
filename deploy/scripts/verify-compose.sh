#!/usr/bin/env bash
# Проверка нового стека (deploy/compose.yaml) на ПК: образы api и web, перенос данных из «старой» базы (синтетический дамп
# apps/api/test/fixtures/legacy.sql) командой, как на сервере, вход и выдача данных по HTTP, загрузка фото и аватара
# (sharp на alpine), все команды образа, остановка по SIGTERM, замер памяти. Подробности — docs/development.md.
#
#   deploy/scripts/verify-compose.sh            # собрать образы, проверить, убрать за собой
#   SKIP_BUILD=1 deploy/scripts/verify-compose.sh   # образы уже собраны (hoplab-api:step8, hoplab-web:step8)
#   KEEP=1 deploy/scripts/verify-compose.sh     # не убирать стек после проверки (отладка)
#
# Трогает только проект compose hoplab-step8 (контейнеры, сеть, тома) и образы hoplab-{api,web}:step8.
# Вход — только пользователями синтетической фикстуры; на настоящие сервисы скрипт не ходит.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PROJECT=hoplab-step8
TAG=step8
API_IMAGE=hoplab-api:$TAG
WEB_IMAGE=hoplab-web:$TAG
FIXTURE_EMAIL=admin@fixture.test
FIXTURE_PASSWORD=fixture-password-1   # пароль пользователей дампа apps/api/test/fixtures/legacy.sql

WORK=$(mktemp -d)
ok() { printf '  ok   %s\n' "$*"; }
fail() { printf '  FAIL %s\n' "$*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }

free_port() { python3 -c 'import random, socket
while True:
    p = random.randint(20000, 29999)
    try: socket.socket().bind(("127.0.0.1", p)); print(p); break
    except OSError: pass'; }
export VERIFY_API_PORT=$(free_port) VERIFY_WEB_PORT=$(free_port)
export VERIFY_API_IMAGE=$API_IMAGE VERIFY_WEB_IMAGE=$WEB_IMAGE

# compose и .env копируются во временную папку: проверяется ровно deploy/compose.yaml, а репозиторий не пачкается
cp "$ROOT/deploy/compose.yaml" "$WORK/compose.yaml"
cp "$ROOT/deploy/scripts/verify-compose.override.yaml" "$WORK/override.yaml"
SECRET=$(python3 -c 'import secrets; print(secrets.token_hex(16))')
cat > "$WORK/.env" <<ENV
POSTGRES_PASSWORD=$SECRET
TZ=Europe/Moscow
ADMIN_EMAILS=$FIXTURE_EMAIL
LOG_LEVEL=info
ENV
chmod 600 "$WORK/.env"

dc() { docker compose --progress quiet -p "$PROJECT" --project-directory "$WORK" -f "$WORK/compose.yaml" -f "$WORK/override.yaml" --profile migrate "$@"; }

cleanup() {
  local code=$?
  if [ -z "${KEEP:-}" ]; then
    dc down -v --remove-orphans >/dev/null 2>&1 || true
  else
    echo "KEEP: стек $PROJECT оставлен (api на 127.0.0.1:$VERIFY_API_PORT, web на $VERIFY_WEB_PORT, файлы — $WORK)"
  fi
  [ -n "${KEEP:-}" ] || rm -rf "$WORK"
  [ $code -eq 0 ] && echo && echo "ВСЁ В ПОРЯДКЕ" || echo "ПРОВЕРКА НЕ ПРОШЛА (код $code)" >&2
  exit $code
}
trap cleanup EXIT

if [ -z "${SKIP_BUILD:-}" ]; then
  step "Сборка образов"
  docker build -q -f "$ROOT/apps/api/Dockerfile" -t "$API_IMAGE" "$ROOT" >/dev/null
  docker build -q -f "$ROOT/apps/web/Dockerfile" -t "$WEB_IMAGE" "$ROOT" >/dev/null
fi
echo "api: $(docker image inspect "$API_IMAGE" --format '{{.Size}}' | awk '{printf "%.0f МБ", $1/1048576}')," \
  "web: $(docker image inspect "$WEB_IMAGE" --format '{{.Size}}' | awk '{printf "%.0f МБ", $1/1048576}')"

step "compose config"
dc config -q && ok "compose.yaml разбирается" || fail "compose.yaml разбирается"

step "Старая база из синтетического дампа"
dc up -d --wait legacy-db >/dev/null
dc exec -T legacy-db psql -U hoplab -d hoplab -v ON_ERROR_STOP=1 -q < "$ROOT/apps/api/test/fixtures/legacy.sql" >/dev/null
ok "дамп загружен в legacy-db (том pgdata проекта $PROJECT)"

step "Команды образа"
user=$(dc run --rm -T --no-deps --entrypoint id api -un)
[ "$user" = node ] && ok "процесс команд — пользователь node" || fail "пользователь $user"
dc run --rm -T --no-deps api node dist/cli/vapid.mjs | grep -Eq '^VAPID_PRIVATE_KEY=.{40,}$' && ok "vapid печатает ключ" || fail "vapid печатает ключ"
dc run --rm -T --no-deps api node dist/cli/openapi.mjs /tmp/openapi.json | grep -q 'OpenAPI записан' && ok "openapi выгружает схему" || fail "openapi выгружает схему"
dc run --rm -T --no-deps api node dist/cli/import-legacy.mjs --help | grep -q -- '--verify-only' && ok "import-legacy --help" || fail "import-legacy --help"
dc run --rm -T --no-deps api node dist/cli/owner.mjs --help | grep -q 'Забыли пароль' && ok "owner --help" || fail "owner --help"

step "Перенос данных: как на сервере"
dc run --rm -T api node dist/cli/import-legacy.mjs --dry-run | tail -3
ok "--dry-run прошёл"
out=$(dc run --rm -T api node dist/cli/import-legacy.mjs --verify)
echo "$out" | tail -4
echo "$out" | grep -q 'расхождений нет' || fail "сверка нашла расхождения"
ok "перенос со сверкой: расхождений нет"
dc run --rm -T api node dist/cli/import-legacy.mjs --verify-only | grep -q 'расхождений нет' && ok "--verify-only" || fail "--verify-only"

step "Подъём api и web"
dc up -d --wait api web >/dev/null
ok "api и web healthy"
API=http://127.0.0.1:$VERIFY_API_PORT/api
WEB=http://127.0.0.1:$VERIFY_WEB_PORT/api
JAR=$WORK/cookies.txt
js() { node -e "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); const v=($1); console.log(v ?? '')"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

[ "$(code "$API/health")" = 200 ] && ok "GET /api/health" || fail "GET /api/health"
[ "$(code "$WEB/health")" = 200 ] && ok "GET /api/health через web (NUXT_API_SERVER=http://api:8000)" || fail "GET /api/health через web (NUXT_API_SERVER=http://api:8000)"
bad=$(code -X POST -H 'Content-Type: application/json' -d "{\"email\":\"$FIXTURE_EMAIL\",\"password\":\"wrong-password\"}" "$API/auth/login")
[ "$bad" = 400 ] || [ "$bad" = 401 ] && ok "неверный пароль отклонён ($bad)" || fail "неверный пароль: $bad"

ME=$(curl -fsS -c "$JAR" -X POST -H 'Content-Type: application/json' -d "{\"email\":\"$FIXTURE_EMAIL\",\"password\":\"$FIXTURE_PASSWORD\"}" "$API/auth/login")
[ "$(echo "$ME" | js 'j.email')" = "$FIXTURE_EMAIL" ] && ok "вход паролем из фикстуры (хеш старого сервиса)" || fail "вход паролем из фикстуры (хеш старого сервиса)"
AVATAR=$(echo "$ME" | js 'j.avatar')
[ -n "$AVATAR" ] || fail "у администратора нет аватара"
ctype=$(curl -fsS -o /dev/null -w '%{content_type}' "http://127.0.0.1:$VERIFY_API_PORT$AVATAR")
[ "$ctype" = image/jpeg ] && ok "аватар отдаётся ($ctype)" || fail "аватар: $ctype"

RECIPES=$(curl -fsS -b "$JAR" "$API/recipes")
N=$(echo "$RECIPES" | js 'j.length')
[ "$N" -ge 1 ] && ok "рецептов в каталоге: $N" || fail "рецептов в каталоге: $N"
MINE=$(curl -fsS -b "$JAR" "$API/recipes?mine=true")
RID=$(echo "$MINE" | js 'j[0].id')
# фото перенесённого рецепта: берём любой рецепт автора, у которого есть снимок
for r in $(echo "$MINE" | js 'j.map(r => r.id).join(" ")'); do
  PID=$(curl -fsS -b "$JAR" "$API/recipes/$r/photos" | js 'j[0]?.id')
  [ -n "$PID" ] && break
done
[ -n "$PID" ] || fail "у перенесённых рецептов нет фото"
ctype=$(curl -fsS -b "$JAR" -o "$WORK/photo.bin" -w '%{content_type}' "$API/photos/$PID")
[ "${ctype#image/}" != "$ctype" ] && [ -s "$WORK/photo.bin" ] && ok "перенесённое фото отдаётся ($ctype, $(stat -c %s "$WORK/photo.bin") Б)" || fail "перенесённое фото отдаётся ($ctype, $(stat -c %s "$WORK/photo.bin") Б)"
[ "$(code -b "$JAR" "$API/photos/$PID?thumb=1")" = 200 ] && ok "превью фото" || fail "превью фото"
EQ=$(curl -fsS -b "$JAR" "$API/equipment" | js 'j.length')
[ "$EQ" -ge 1 ] && ok "оборудования у пользователя: $EQ" || fail "оборудования у пользователя: $EQ"

step "Память в покое"
stats() { docker stats --no-stream --format '{{.Name}}: {{.MemUsage}} ({{.MemPerc}})' "$@"; }
API_C=$(dc ps -q api); DB_C=$(dc ps -q db); WEB_C=$(dc ps -q web)
stats "$DB_C" "$API_C" "$WEB_C"

step "Загрузка фото и аватара (sharp)"
gen() { # gen <формат> <ширина> <высота> — картинка с градиентом и шумом на stdout
  dc run --rm -T --no-deps --entrypoint node api -e "
    const sharp = require('sharp'); const [fmt, w, h] = process.argv.slice(1); const W = +w, H = +h;
    const raw = Buffer.alloc(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 3;
      raw[i] = (x * 255 / W) | 0; raw[i + 1] = (y * 255 / H) | 0; raw[i + 2] = (((x >> 3) ^ (y >> 3)) & 31) * 8; }
    const img = sharp(raw, { raw: { width: W, height: H, channels: 3 } });
    (fmt === 'jpeg' ? img.jpeg({ quality: 70 }) : img.png({ compressionLevel: 9 })).toBuffer().then(b => process.stdout.write(b));
  " -- "$@"
}
gen jpeg 4000 3000 > "$WORK/12mp.jpg"
gen png 3264 2448 > "$WORK/8mp.png"
gen png 640 480 > "$WORK/small.png"
ls -l "$WORK"/*.jpg "$WORK"/*.png | awk '{n=split($9, p, "/"); printf "  %s: %.1f МБ\n", p[n], $5/1048576}'

peak_of() { docker exec "$1" sh -c 'cat /sys/fs/cgroup/memory.peak 2>/dev/null' | awk '{printf "%.1f", $1/1048576}'; }
PEAK_BEFORE=$(peak_of "$API_C")
for file in 12mp.jpg 8mp.png small.png 12mp.jpg 8mp.png; do
  type=image/png; case $file in *.jpg) type=image/jpeg;; esac
  res=$(curl -fsS -b "$JAR" -X POST -H "Content-Type: $type" --data-binary "@$WORK/$file" "$API/recipes/$RID/photos?credit=verify")
  newid=$(echo "$res" | js 'j.id'); [ -n "$newid" ] || fail "фото $file не принято: $res"
  [ "$(code -b "$JAR" "$API/photos/$newid")" = 200 ] && [ "$(code -b "$JAR" "$API/photos/$newid?thumb=1")" = 200 ] && ok "фото $file загружено и отдаётся (с превью)" || fail "фото $file загружено и отдаётся (с превью)"
done
for file in 12mp.jpg small.png; do
  type=image/png; case $file in *.jpg) type=image/jpeg;; esac
  me=$(curl -fsS -b "$JAR" -X PUT -H "Content-Type: $type" --data-binary "@$WORK/$file" "$API/auth/me/avatar")
  av=$(echo "$me" | js 'j.avatar')
  size=$(curl -fsS -o "$WORK/avatar.jpg" -w '%{size_download}' "http://127.0.0.1:$VERIFY_API_PORT$av")
  dims=$(dc run --rm -T --no-deps --entrypoint node api -e "const s=require('sharp');process.stdin.pipe(s().metadata((e,m)=>console.log(m.width+'x'+m.height+' '+m.format)))" < "$WORK/avatar.jpg")
  [ "$dims" = "256x256 jpeg" ] && ok "аватар из $file: $dims, $size Б" || fail "аватар из $file: $dims"
done
# пачка одновременных загрузок: пик памяти при параллельной обработке больших снимков
# отказ по правилам (лимит фото, очередь разбора — 4xx) допустим; обрыв (000) или 5xx — нет
for i in 1 2 3 4; do
  curl -sS -b "$JAR" -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: image/jpeg' --data-binary "@$WORK/12mp.jpg" "$API/recipes/$RID/photos" > "$WORK/par$i.code" &
done
wait
for i in 1 2 3 4; do
  c=$(cat "$WORK/par$i.code")
  case "$c" in 2??|4??) ;; *) fail "одновременная загрузка $i: ответ $c" ;; esac
done
ok "4 одновременные загрузки 12 Мпкс обработаны ($(cat "$WORK"/par?.code | tr '\n' ' '))"
# не картинка — отказ, а не падение
[ "$(code -b "$JAR" -X POST -H 'Content-Type: image/png' --data-binary 'not an image' "$API/recipes/$RID/photos")" = 415 ] && ok "не картинка — 415" || fail "не картинка: ждали 415"

step "Память после загрузок"
stats "$DB_C" "$API_C" "$WEB_C"
echo "  пик памяти api (cgroup memory.peak, с запуска): ${PEAK_BEFORE} МиБ до загрузок, $(peak_of "$API_C") МиБ после, лимит 256"
oom=$(docker inspect -f '{{.State.OOMKilled}} restarts={{.RestartCount}}' "$API_C")
[ "$oom" = "false restarts=0" ] && ok "api не убит по памяти, не перезапускался ($oom)" || fail "api: $oom"

step "Остановка"
# открытый поток событий (SSE) не должен мешать остановке: его рвёт сам сервис
curl -fsS -N -b "$JAR" "$API/stream" > "$WORK/sse.txt" 2>/dev/null &
SSE=$!
sleep 1
[ -s "$WORK/sse.txt" ] && ok "поток событий открыт" || fail "поток /api/stream молчит"
start=$(date +%s.%N)
dc stop api >/dev/null
end=$(date +%s.%N)
exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$API_C")
took=$(awk -v a="$start" -v b="$end" 'BEGIN {printf "%.1f", b - a}')
[ "$exit_code" = 0 ] && ok "api остановлен по SIGTERM за $took с, код выхода 0" || fail "код выхода $exit_code за $took с"
awk -v t="$took" 'BEGIN {exit !(t < 12)}' || fail "остановка дольше 12 с"
kill $SSE 2>/dev/null || true
