// Portability: export is the backup and the migration format. A snapshot
// restored elsewhere keeps identity UUIDs, every old code and the published
// state; a new target is loaded through import (the only sanctioned way to
// move a verified identity), never through confirm.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RegistryError, snapshotChecksum } from '../src/service.mjs';
import { renderNginxMap } from '../src/routing.mjs';
import { openTestRegistry, verifiedDevice } from './helpers.mjs';

function deviceWithAlias(registry, { code = 'IT-00042', alias = 'IT-00077', target = {} } = {}) {
  const identityId = verifiedDevice(registry, code, target.companyId ?? 'company-old', target.assetId ?? 'asset-old');
  registry.alias({ identityId, code: alias });
  return identityId;
}

test('export -> import into a fresh registry restores codes, aliases and identity UUIDs', () => {
  const source = openTestRegistry();
  const identityId = deviceWithAlias(source.registry);
  const pending = source.registry.reserve({ code: 'IT-00090', companyId: 'company-old', assetId: 'asset-9' });
  const snapshot = source.registry.exportSnapshot();
  source.close();

  const restored = openTestRegistry();
  const result = restored.registry.importSnapshot(snapshot);
  assert.deepEqual(result, { imported: 2, codes: 3 });

  assert.deepEqual(restored.registry.resolve({ code: 'IT-00042' }), {
    code: 'IT-00042',
    state: 'verified',
    companyId: 'company-old',
    assetId: 'asset-old',
  });
  assert.deepEqual(restored.registry.resolve({ code: 'IT-00077' }), {
    code: 'IT-00077',
    state: 'verified',
    companyId: 'company-old',
    assetId: 'asset-old',
  });
  assert.throws(
    () => restored.registry.resolve({ code: 'IT-00090' }),
    (error) => error instanceof RegistryError && error.status === 404,
  );
  const codes = restored.registry.exportSnapshot().identities.find((item) => item.id === identityId);
  assert.deepEqual(codes.codes.map((entry) => entry.code).sort(), ['IT-00042', 'IT-00077']);
  assert.equal(codes.state, 'verified');
  assert.equal(restored.registry.exportSnapshot().identities.find((item) => item.id === pending.identityId).state, 'pending');
  restored.close();
});

test('a migrated installation gives both old addresses of one device the same, new target', () => {
  const oldInstall = openTestRegistry();
  const identityId = deviceWithAlias(oldInstall.registry);
  const snapshot = oldInstall.registry.exportSnapshot();
  oldInstall.close();

  // The new installation has another database and another application host;
  // the mapping registry UUID -> new target comes from the verified import.
  const migrated = JSON.parse(JSON.stringify(snapshot));
  for (const identity of migrated.identities) {
    if (identity.id !== identityId) continue;
    identity.companyId = 'company-new';
    identity.assetId = 'asset-new';
  }
  // The receipt stays the original confirmation. Rewriting the identity
  // target changes the v2 checksum, which has to be recomputed explicitly.
  migrated.checksum = snapshotChecksum(migrated.identities, migrated.receipts);
  const newInstall = openTestRegistry();

  // Checksum is an integrity check: a value that does not match the canonical
  // identities and receipts is refused. It is not a signature. An editor who
  // recomputes it can change the file; structural rules still apply.
  assert.throws(
    () => newInstall.registry.importSnapshot({ ...migrated, checksum: 'deadbeef' }),
    (error) => error instanceof RegistryError && error.code === 'snapshot_checksum',
  );

  newInstall.registry.importSnapshot(migrated);
  for (const code of ['IT-00042', 'IT-00077']) {
    assert.deepEqual(newInstall.registry.resolve({ code }), {
      code,
      state: 'verified',
      companyId: 'company-new',
      assetId: 'asset-new',
    });
  }
  // Both old addresses are published to the receiver, which is what makes the
  // unchanged QR sticker work on the new host.
  const entries = newInstall.registry.routingEntries();
  assert.deepEqual(entries, [
    { code: 'IT-00042', path: '/go/equipment/IT-00042' },
    { code: 'IT-00077', path: '/go/equipment/IT-00077' },
  ]);
  const kept = newInstall.registry.exportSnapshot().receipts.find((row) => row.identityId === identityId);
  assert.equal(kept.companyId, 'company-old');
  assert.equal(kept.assetId, 'asset-old');
  assert.equal(kept.actorKind, 'internal');
  const published = newInstall.registry.status({ code: 'IT-00042', companyId: 'company-new', assetId: 'asset-new' });
  assert.equal(published.relation, 'verified');
  assert.equal(published.receipt, null);
  const historical = newInstall.registry.status({ code: 'IT-00042', companyId: 'company-old', assetId: 'asset-old' });
  assert.equal(historical.relation, 'conflict');
  assert.equal(historical.receipt, null);
  newInstall.close();
});

test('import with a duplicate code is rejected and leaves the registry untouched', () => {
  const { registry } = openTestRegistry();
  verifiedDevice(registry, 'IT-00042', 'company-a', 'asset-1');
  const before = registry.exportSnapshot();

  const duplicated = JSON.parse(JSON.stringify(before));
  delete duplicated.checksum;
  const clone = JSON.parse(JSON.stringify(duplicated.identities[0]));
  clone.id = '00000000-0000-4000-8000-000000000000';
  clone.codes = [{ code: 'IT-00042', role: 'primary', reservedAt: null, publishedAt: null }];
  duplicated.identities.push(clone);
  assert.throws(
    () => registry.importSnapshot(duplicated),
    (error) => error instanceof RegistryError && error.code === 'duplicate_code',
  );
  assert.deepEqual(registry.exportSnapshot().identities, before.identities);
  assert.equal(registry.resolve({ code: 'IT-00042' }).assetId, 'asset-1');
});

test('import validation: version, verified target, one primary, empty snapshot guard', () => {
  const { registry } = openTestRegistry();
  const snapshot = registry.exportSnapshot();
  assert.throws(
    () => registry.importSnapshot({ ...snapshot, version: 3 }),
    (error) => error instanceof RegistryError && error.code === 'invalid_snapshot',
  );
  assert.throws(
    () =>
      registry.importSnapshot({
        version: 1,
        identities: [
          {
            id: '00000000-0000-4000-8000-000000000001',
            state: 'verified',
            companyId: null,
            assetId: null,
            codes: [{ code: 'IT-00042', role: 'primary' }],
          },
        ],
      }),
    (error) => error instanceof RegistryError && error.code === 'invalid_snapshot',
  );
  assert.throws(
    () =>
      registry.importSnapshot({
        version: 1,
        identities: [
          {
            id: '00000000-0000-4000-8000-000000000002',
            state: 'pending',
            companyId: null,
            assetId: null,
            codes: [
              { code: 'IT-00042', role: 'primary' },
              { code: 'IT-00043', role: 'primary' },
            ],
          },
        ],
      }),
    (error) => error instanceof RegistryError && error.code === 'invalid_snapshot',
  );
  assert.throws(
    () => registry.importSnapshot({ version: 1, identities: [] }),
    (error) => error instanceof RegistryError && error.code === 'empty_snapshot',
  );
});

test('routing view: verified only (aliases included), deterministic nginx map, retired drops out', () => {
  const { registry } = openTestRegistry();
  deviceWithAlias(registry, { code: 'IT-00001', alias: 'IT-00002', target: { companyId: 'c', assetId: 'a' } });
  registry.reserve({ code: 'IT-00003' });
  verifiedDevice(registry, 'IT-00004', 'c', 'a4');
  registry.retire({ code: 'IT-00004' });

  const entries = registry.routingEntries();
  assert.deepEqual(entries.map((entry) => entry.code), ['IT-00001', 'IT-00002']);
  const map = renderNginxMap(entries, { generatedAt: '2026-01-01T00:00:00.000Z', source: 'test' });
  assert.match(map, /^map \$uri \$equipment_go_path \{$/m);
  assert.match(map, /^ {4}"IT-00001" "\/go\/equipment\/IT-00001";$/m);
  assert.doesNotMatch(map, /IT-00003/);
  assert.doesNotMatch(map, /IT-00004/);
  assert.equal(map, renderNginxMap(entries, { generatedAt: '2026-01-01T00:00:00.000Z', source: 'test' }));
});
