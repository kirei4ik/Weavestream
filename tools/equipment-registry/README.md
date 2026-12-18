# equipment-registry (task 03)

A portable registry that keeps the permanent identity of a piece of equipment
independent of WeaveStream: a printed code (`IT-00042`) never changes owner,
never moves to another device, and keeps working when the database, the asset
ids or the application host change.

```
code ("IT-00042") --reserved once--> registry UUID --current target--> companyId + assetId
```

* The registry is the **only** arbiter of which code means what. It lives in one
  SQLite file outside the WeaveStream database, has no credentials of its own
  and is not reachable from the internet.
* `/{code}` on the fixed identifier host gets a `302` to
  `https://<app host>/go/equipment/{code}` (proxy fragment, below).
* `apps/web/src/app/go/equipment/[code]/route.ts` resolves the code through
  this service, asks the **existing** WeaveStream API with the session cookie
  whether that user may read the asset, and only then redirects to
  `/admin/companies/{companyId}/assets/{assetId}`. No new page, no new login,
  no schema change.

## Model

| Table | Meaning |
| --- | --- |
| `identity` | the device: registry UUID, state, current target |
| `code` | reservations: one row per normalized code, `primary` or `alias` |

* `code.key` is the **normalized** number (`tools/equipment-registry/src/normalize.mjs`:
  NFKC, trim, upper case; letters of any script, digits and `._/-`; 1..64 chars).
  Primary codes and aliases share this one key space, so an alias can never
  collide with another device's code.
* The primary key is the uniqueness guarantee. A reservation is an insert
  inside `BEGIN IMMEDIATE`, so two simultaneous claims are serialized by SQLite
  and the second insert fails on `UNIQUE` — never two reservations, never a
  silent overwrite.
* Rows are **never deleted**. Retiring a device keeps every code reserved
  forever, so a number cannot be reissued to a new device and a spent sticker
  cannot be repointed.

States:

| state | routable | meaning |
| --- | --- | --- |
| `pending` | no | number reserved, device identity not confirmed yet |
| `verified` | yes | identity confirmed, target published |
| `retired` | no | device written off; code and target kept for history, no redirect |

Transitions: `reserve` creates `pending`; `confirm` makes it `verified`;
`retire` makes it `retired`. There is no transition back and no state that
moves a code to a different device. Changing the target of a verified identity
is a migration (`import`), not an edit.

## HTTP API

Internal only: the listener binds `127.0.0.1` (stand port `30310`), and every
endpoint except `/healthz` needs `Authorization: Bearer $EQUIPMENT_REGISTRY_TOKEN`
(constant-time compare). A server started without a token answers `503`.

| Method and path | Body / query | Result |
| --- | --- | --- |
| `POST /v1/reserve` | `{code, companyId?, assetId?}` | `201` identity (`pending`) |
| `POST /v1/confirm` | `{code, companyId, assetId}` | `200` identity (`verified`), idempotent for the same target |
| `GET /v1/resolve` | `?code=` | `200 {code, state, companyId, assetId}` for verified only, otherwise a uniform `404 {error: "not_routable"}` |
| `POST /v1/alias` | `{identityId, code}` | `200` identity with the extra code |
| `POST /v1/retire` | `{code}` | `200` identity (`retired`) |
| `GET /v1/export` | — | snapshot JSON with `checksum` |
| `POST /v1/import` | `{snapshot, mode: "replace", allowEmpty?}` | `200 {imported, codes}`, atomic |
| `GET /v1/routing` | — | verified codes with their `/go/equipment/{code}` path |
| `GET /v1/routing/nginx-map` | — | the same as the generated nginx map |

`resolve` deliberately returns no identity UUID, no state history and no
properties: a consumer can only learn "this code currently points at that
asset". Errors: `400` invalid input, `401` no token, `404` unknown code /
unknown route, `409` conflict (`code_reserved`, `target_mismatch`,
`identity_retired`), `413` body too large, `503` not configured.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `EQUIPMENT_REGISTRY_DB` | `tools/equipment-registry/data/registry.sqlite` | storage file (never in Git) |
| `EQUIPMENT_REGISTRY_TOKEN` | — | shared secret; the server refuses to start without it |
| `EQUIPMENT_REGISTRY_HOST` | `127.0.0.1` | listener address |
| `EQUIPMENT_REGISTRY_PORT` | `30310` | listener port (COORDINATION.md) |

The web tier reads the same URL and token:

| Variable | Meaning |
| --- | --- |
| `EQUIPMENT_REGISTRY_URL` | e.g. `http://127.0.0.1:30310`; empty ⇒ the receiver answers `404` for every code |
| `EQUIPMENT_REGISTRY_TOKEN` | the same secret |
| `EQUIPMENT_REGISTRY_TIMEOUT_MS` | default `2000`; a slow registry becomes `503`, never a wrong redirect |

## Run

Node 22 with the built-in SQLite (`--experimental-sqlite`). No dependencies,
no lockfile change, nothing from `pnpm` is needed.

```sh
cd tools/equipment-registry
export EQUIPMENT_REGISTRY_TOKEN="$(head -c 24 /dev/urandom | base64)"
node --experimental-sqlite --no-warnings src/cli.mjs serve
```

```sh
curl -s -X POST localhost:30310/v1/reserve \
  -H "authorization: Bearer $EQUIPMENT_REGISTRY_TOKEN" -H 'content-type: application/json' \
  -d '{"code":"IT-00042","companyId":"company-id","assetId":"asset-id"}'
curl -s -X POST localhost:30310/v1/confirm \
  -H "authorization: Bearer $EQUIPMENT_REGISTRY_TOKEN" -H 'content-type: application/json' \
  -d '{"code":"IT-00042","companyId":"company-id","assetId":"asset-id"}'
curl -s "localhost:30310/v1/resolve?code=IT-00042" \
  -H "authorization: Bearer $EQUIPMENT_REGISTRY_TOKEN"
```

## Tests

```sh
cd tools/equipment-registry
node --experimental-sqlite --experimental-strip-types --no-warnings --test 'test/*.test.mjs'
```

22 tests, no fixtures with real numbers. What they establish:

* `concurrency.test.mjs` — 12 independent **processes** reserving one code:
  exactly one `201`, eleven `409`, one row, no `5xx`; ten distinct codes all
  succeed; a code that is already verified is never reassigned.
* `portability.test.mjs` — export → import restores codes, aliases, states and
  identity UUIDs; a migrated installation with a new company/asset target
  serves **both** old addresses of one device; duplicate codes, a bad checksum,
  a wrong version, two primaries or an empty snapshot are rejected and the
  registry is left untouched; the nginx map contains verified codes only.
* `registry.test.mjs` — normalization (legacy Cyrillic and slash numbers kept
  intact, path tricks rejected), lifecycle, retired/pending/unknown uniformity,
  token handling, `resolve` without UUIDs.
* `legacy-ledger.test.mjs` — the local auto-numbering ledger is read read-only;
  only `verified` rows become routable, everything else stays reserved
  `pending`; new identity UUIDs are assigned, never the asset id.
* `web-client.test.mjs` — the web receiver's registry client: normalization
  matches the service, a verified target is the only success shape, absent /
  401 / 5xx / malformed / hanging / unreachable all collapse into `absent` or
  `unavailable`.

## Backup, restore, migration

```sh
# backup (the only portable format; keep it out of Git)
node --experimental-sqlite src/cli.mjs export --out /secure/equipment-snapshot.json

# restore into a fresh file (atomic replace; duplicate codes are refused)
node --experimental-sqlite src/cli.mjs import --from /secure/equipment-snapshot.json
```

Migration from this installation to another one:

1. `export` on the old installation.
2. Replace each verified identity's `companyId`/`assetId` with the target on the
   new installation (a mapping table built from the new asset ids). Leave every
   `receipts` row on the target that was confirmed: it is the historical event
   and is not moved onto the new asset or dropped. Recompute the v2 `checksum`
   (it covers identities and receipts) and `import` the file. Identity UUIDs
   and every old code (aliases included) stay as they are, which is what keeps
   printed stickers working. A version 1 snapshot has no receipts; putting
   receipts on version 1 does not import.
3. Regenerate the routing map (below) and reload the proxy.
4. Scan one old sticker on the **new** system and confirm it opens the
   expected card.

First migration from the local auto-numbering ledger (`inventory-auto/inventory.py`):

```sh
# review first: writes a snapshot, changes nothing
node --experimental-sqlite src/cli.mjs import-ledger --from /path/inventory.db --snapshot-out /secure/ledger-snapshot.json
# then load it (replaces the whole registry)
node --experimental-sqlite src/cli.mjs import-ledger --from /path/inventory.db
```

Only `state = 'verified'` rows are published; `pending` rows keep their number
reserved and stay unroutable. The ledger file is opened read-only, and the
`config.company` value must match the installation.

## Routing (302, no caching)

`proxy/nginx/equipment-go.conf` and `proxy/caddy/equipment-go.caddy` are the
versioned halves: they mount on the fixed identifier host, emit
`Cache-Control: no-store`, and answer `302` (never `301`, so a correction
takes effect on the next scan) to the receiver, `404` for everything the map
does not publish. The other half is generated from the registry:

```sh
node --experimental-sqlite src/cli.mjs routing --format nginx-map --out /etc/nginx/equipment-registry/equipment-routes.map
node --experimental-sqlite src/cli.mjs routing --format caddy --target-host <app host> --out /etc/caddy/equipment-registry/equipment-routes.caddy
```

Both hosts (`id.*`, `it.*`) are placeholders in the committed files and belong
to the route owner (task 03 owner decides before the first label is printed).
Regenerate the map after every `confirm`, `alias` and `retire`. The map is a
copy for routing, never an authority: do not hand-edit it.

## Boundaries and known limits

* No Prisma schema, migration, compose file, Docker file, root `package.json`,
  `pnpm-lock.yaml` or `docs/weavestream/**` change; the service has no npm
  dependencies.
* The receiver emits `302`/`503`/`404` only. A signed-in user without access and
  an unknown code share one `404`; a request without a session is sent to the
  normal login **before** the registry is asked, so scanning cannot probe which
  numbers exist. The login return to `/go/equipment/{code}` is task 10 (it also
  owns the `safeNextPath` allow-list entry; the receiver therefore redirects to
  a bare `/login` today).
* The registry has no user model: authority over a card stays with the existing
  API and its permission checks. The target is only ever read from this
  service — the receiver never guesses a company.
* nginx is not installed on this work tree's host, so the nginx fragment is
  reviewed against the generated map but not started here; the Caddy twin was
  validated and run locally (`caddy validate`, `302` with `no-store`, `404` for
  an unpublished code).
* iOS/Android camera apps and mail scanners cache links; `no-store` covers the
  proxy and the receiver, but a printed sticker must still be re-scanned rather
  than opened from a chat preview.
* No real inventory numbers, names or ledgers in this directory: tests and the
  example map use synthetic `IT-9xxxx` values.
