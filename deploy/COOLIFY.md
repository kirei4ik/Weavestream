# Coolify: поднять WeaveStream из этой ветки (сборка из исходников)

Один раз настроить — дальше обновление кнопкой «Deploy».

## Что понадобится

* Coolify с подключённым GitHub-репозиторием `kirei4ik/Weavestream` (ветка `stand/integration` или `main` после мержа PR).
* Сервер с Docker (Coolify сам ставит). Postgres и Redis поднимаются в этом же compose-стеке — внешние не нужны.
* DNS: `it.profitreid.ru` → IP сервера (приложение). Отдельный домен для ссылок не нужен: QR ведёт прямо на
  `https://it.profitreid.ru/go/equipment/{код}`.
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
# необязательно: по умолчанию https://it.profitreid.ru/go/equipment
# EQUIPMENT_ID_BASE_URL=https://it.profitreid.ru/go/equipment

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
5. Сканирование с телефона: QR ведёт на `https://it.profitreid.ru/go/equipment/<КОД>` — с сессией открывается
   карточка, без сессии — экран входа с возвратом на этот путь.

## Как подтвердить номер, чтобы напечатать наклейку

Печать разрешена только для **подтверждённого** (verified) кода в реестре: на свежем развёртывании реестр пуст, и
страница этикетки честно отвечает «Постоянный номер не подтверждён в реестре». Код — это значение поля
«Инвентарный номер (постоянный)» (`inventory_no`) в карточке; если оно не заполнено, код всё равно задаётся при
подтверждении (страница печатает код реестра). `companyId` и `assetId` — из адреса карточки
`/admin/companies/{companyId}/assets/{assetId}`.

```sh
# подтвердить номер (резерв + публикация, идемпотентно для того же устройства)
docker compose -f deploy/coolify.compose.yml exec registry \
  node --experimental-sqlite --no-warnings src/cli.mjs confirm \
  --code 'IT-00042' --company '<companyId>' --asset '<assetId>'

# посмотреть статус кода или все коды устройства
docker compose -f deploy/coolify.compose.yml exec registry \
  node --experimental-sqlite --no-warnings src/cli.mjs status --code 'IT-00042'
docker compose -f deploy/coolify.compose.yml exec registry \
  node --experimental-sqlite --no-warnings src/cli.mjs status --company '<companyId>' --asset '<assetId>'
```

Тот же код нельзя подтвердить для другого устройства или компании (`The code is bound to a different target.`);
списанный код не переиспользуется; после подтверждения печать наклейки становится доступна. Массовый перенос
номеров из старого журнала автонумерации — задача 29 (`import-ledger`).

## Шаг 6. Постоянные ссылки: отдельный домен не нужен

Решение владельца (16.12.2026): QR печатается с адресом приложения `https://it.profitreid.ru/go/equipment/{код}`.
Слой `302` на отдельном домене не поднимаем — меньше зависимостей. Приёмник `/go/equipment/{code}` сам проверяет
сессию, реестр и права; без сессии уводит на вход с возвратом на тот же путь. Реестр (`registry`) остаётся: он
единственный источник «код → устройство → цель».

Если когда-нибудь понадобится отдельный домен-идентификатор — фрагменты nginx/Caddy и генератор карты лежат в
`tools/equipment-registry/proxy/`, но по умолчанию они не используются.

## Если что-то пошло не так при деплое

* `resolve : lstat .../deploy/tools: no such file or directory` — устаревший compose с `context: .`; в актуальной версии
  `context: ..` (compose лежит в `deploy/`, контекст сборки — корень репозитория). Обновитесь на `main`.
* `Warning: The storage /var/lib/postgresql/data keeps its saved host path ... To use that path, open the storage and click
  Use the variable path` — откройте ресурс → **Storages** и для каждой папки нажмите **Use the variable path** (или выставьте
  путь вручную). Пути должны быть `/srv/weavestream/postgres`, `/srv/weavestream/files`, `/srv/weavestream/backup`,
  `/srv/weavestream/redis`, `/srv/weavestream/registry` — тогда подхватятся ваши существующие данные.
* `Build-time environment variable warning: NODE_ENV=production` — откройте переменную `NODE_ENV` и выключите
  «Available at Buildtime» (оставьте Runtime only). Не блокирует сборку, но именно так рекомендуется.
* `registry` перезапускается с `unable to open database file` — в образе реестра теперь entrypoint, который
  исправляет владельца bind-каталога `/var/lib/equipment-registry` и сбрасывает права через `su-exec`. Нужен
  передеплой с актуального `main`; если каталог на хосте создан вручную и всё равно недоступен,
  `sudo chown -R 100:101 /srv/weavestream/registry` (uid/gid `registry` в alpine-образе) или просто передеплой.
* `Cannot delete environment variable 'DATABASE_URL'` — это ограничение Coolify для ключей, объявленных в compose;
  оставьте переменные как есть, compose сам собирает `DATABASE_URL`/`REDIS_URL` из `POSTGRES_*`/`REDIS_PASSWORD`.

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
