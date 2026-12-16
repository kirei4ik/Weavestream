# Coolify: поднять WeaveStream из этой ветки (сборка из исходников)

Один раз настроить — дальше обновление кнопкой «Deploy».

## Что понадобится

* Coolify с подключённым GitHub-репозиторием `kirei4ik/Weavestream` (ветка `stand/integration` или `main` после мержа PR).
* Сервер с Docker (Coolify сам ставит). Postgres и Redis поднимаются в этом же compose-стеке — внешние не нужны.
* DNS: `it.profitreid.ru` → IP сервера (приложение). Для постоянных ссылок — `asset.profitreid.ru` → тот же сервер
  (нужно только для 302-маршрутизации, см. шаг 7).
* Данные: каталог `DATA_DIR` на хосте (по умолчанию `./data` рядом с compose). В нём `postgres`, `redis`, `files`,
  `backup`, `registry` — всё, что нужно бэкапить.

## Шаг 1. Секреты и переменные

Сгенерируйте ключи (локально): `node scripts/keygen.mjs` из репозитория или `openssl rand -base64 32` на каждый ключ.

В Coolify → приложение → **Environment Variables** добавьте:

```
# обязательные
POSTGRES_USER=weavestream
POSTGRES_PASSWORD=<16+ символов>
POSTGRES_DB=weavestream
REDIS_PASSWORD=<16+ символов>
JWT_SIGNING_KEY=<openssl rand -base64 32>
MFA_ENCRYPTION_KEY=<...>
PASSWORD_ENCRYPTION_KEY=<...>
INTEGRATION_SECRET_KEY=<...>
SMTP_SECRET_KEY=<...>
COOKIE_SIGNING_KEY=<...>
CSRF_SIGNING_KEY=<...>
APP_URL=https://it.profitreid.ru
API_URL=https://it.profitreid.ru/api
NODE_ENV=production
TRUST_PROXY_HOPS=1
DATA_DIR=/data/weavestream

# постоянные QR-ссылки (задачи 01/03)
EQUIPMENT_REGISTRY_TOKEN=<openssl rand -hex 24>
EQUIPMENT_ID_BASE_URL=https://asset.profitreid.ru

# лента термопринтера (задача 04), мм — можно менять без пересборки
LABEL_ROLL_WIDTH_MM=60
LABEL_ROLL_HEIGHT_MM=40

# версия, которая печатается на странице входа и в образ
WEAVESTREAM_VERSION=1.16.1-ws
```

Расписание внешних заданий по желанию (иначе включены): `DOMAIN_CHECK_CRON`, `ALERTS_SCAN_CRON`,
`UPLOAD_REAPER_CRON`, `INTEGRATION_SYNC_DEFAULT_CRON`; `HIBP_ENABLED=false` — чтобы не ходил в HaveIBeenPwned.
Полный список и значения по умолчанию — `.env.example` и `docs/configuration/environment`.

> Если создаёте приложение «с нуля» (пустая БД), после первого деплоя создайте администратора:
> `docker compose exec api node dist/cli.js create-admin --email you@example.com --password '<12+>'`
> (или пригласите пользователя из уже работающей базы после миграции).

## Шаг 2. Ресурс в Coolify

1. **Projects → ваш проект → + New Resource → Docker Compose** (Git-based).
2. Repository: `kirei4ik/Weavestream`, Branch: `stand/integration` (после мержа — `main`).
3. Compose file: `deploy/coolify.compose.yml`. Base directory: `/`.
4. **Domains**: для сервиса `web` укажите `https://it.profitreid.ru` (Coolify/Traefik сам выпустит TLS и направит на порт 3000;
   сервис объявляет `expose: 3000`, публиковать порт на хост не нужно).
5. **Environment**: переменные из шага 1 (Coolify сам запишет их в `.env`, compose их подхватит через `env_file: .env`
   и `${...}`).

Что соберётся при деплое:
| Сервис | Как | Что делает |
|---|---|---|
| api | `docker/api.Dockerfile` | при старте `prisma migrate deploy` (с 1.10.2: 87 → 106 миграций), затем API :4000 |
| worker | `docker/worker.Dockerfile` | фоновые задачи BullMQ |
| web | `docker/web.Dockerfile` | Next.js на :3000 |
| registry | `tools/equipment-registry/Dockerfile` | переносимый реестр постоянных номеров :30310, только внутри сети |
| postgres, redis | официальные образы | данные в `${DATA_DIR}/postgres`, `${DATA_DIR}/redis` |

## Шаг 3. Перед первым деплоем на существующей базе — бэкап

```sh
# на хосте, где живёт текущий рабочий Postgres (или через Coolify exec):
pg_dump -Fc -d weavestream -f weavestream-$(date +%F).dump
tar -czf files-$(date +%F).tar.gz -C /path/weavestream/data files
```
Откат возможен только из этих копий: `prisma migrate deploy` при старте не имеет обратных миграций —
возврат тега/образа схему не откатывает.

## Шаг 4. Deploy

Нажмите **Deploy**. Порядок: сборка образов → postgres/redis healthy → api (миграции, health :4000) →
worker → web. Первая сборка занимает несколько минут (pnpm install + Next build в образе web).
В логах api ищите `All migrations have been successfully applied` и `Nest application successfully started`.

## Шаг 5. Проверка после деплоя

1. `https://it.profitreid.ru` — страница входа, версия в футере.
2. Вход, MFA (обязательно при первом входе), All assets, карточка оборудования.
3. Реестр: `docker compose -f deploy/coolify.compose.yml exec registry node --experimental-sqlite --no-warnings src/cli.mjs export --out /var/lib/equipment-registry/snapshot.json` — убедиться, что реестр отвечает и токен принят
   (`GET /healthz` через `docker compose exec registry wget -qO- http://127.0.0.1:30310/healthz`).
4. Наклейка: карточка → меню «…» → «Печать QR-наклейки» → предпросмотр и печать. Если номер ещё не подтверждён —
   страница честно скажет «номер не подтверждён в реестре» (так задумано: печатается только verified-код).
5. Сканирование с телефона: QR ведёт на `https://asset.profitreid.ru/<КОД>` → 302 → `https://it.profitreid.ru/go/equipment/<КОД>`.

## Шаг 6. Постоянные ссылки: 302-маршрут на `asset.profitreid.ru`

Приложение принимает `/go/equipment/{code}` и само решает, кому показать карточку (требует сессию).
Отдельный домен `asset.profitreid.ru` должен отвечать `302` на `https://it.profitreid.ru/go/equipment/{code}` по
генерируемой карте подтверждённых кодов:

* **nginx** (на хосте/прокси): возьмите `tools/equipment-registry/proxy/nginx/equipment-go.conf`, карту сгенерируйте:
  `docker compose exec registry node --experimental-sqlite --no-warnings src/cli.mjs routing --format nginx-map --out /etc/nginx/equipment-registry/equipment-routes.map`
  (в контейнере — во временный файл, затем скопируйте на прокси), `nginx -s reload`.
* **Caddy**: `proxy/caddy/equipment-go.caddy`, карта: `routing --format caddy --target-host it.profitreid.ru --out ...`, `caddy reload`.

Карту пересобирайте после каждого подтверждения/алиаса/списания номера — она копия для маршрутизации, а не арбитр.
Пока `asset.profitreid.ru` не настроен, наклейки можно не печатать (предпросмотр работает, QR будет вести на этот домен).

## Шаг 7. Обновления и откат

* Обновление: merge PR → кнопка **Deploy** в Coolify (пересоберёт образы, api применит новые миграции).
* Откат: **Deploy** предыдущего коммита/образа **плюс** восстановление БД, `files` и `registry` из бэкапа до миграций:
  ```sh
  docker compose stop api worker web registry
  docker compose exec postgres pg_restore --clean --if-exists -U weavestream -d weavestream < weavestream-YYYY-MM-DD.dump
  # вернуть data/files и data/registry из архивов
  docker compose up -d
  ```
* Реестр — отдельный переносимый файл `data/registry/registry.sqlite` (+ экспорт `cli.mjs export`). Его можно перенести
  на другую установку без потери выданных номеров (см. `tools/equipment-registry/README.md`).
