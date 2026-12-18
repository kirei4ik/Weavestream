import assert from 'node:assert/strict';
import test from 'node:test';
import { RegistryError, snapshotChecksum } from '../src/service.mjs';
import { call, openTestRegistry, startTestServer } from './helpers.mjs';

const ACTOR_A = '11111111-1111-4111-8111-111111111111';
const ACTOR_B = '22222222-2222-4222-8222-222222222222';

test('pending to verified writes one receipt; a repeat returns it and changes nothing', () => {
  const { registry, db, close } = openTestRegistry();
  try {
    registry.reserve({ code: 'it-00042', companyId: 'company-a', assetId: 'asset-1' });
    const first = registry.confirm({
      code: 'IT-00042',
      companyId: 'company-a',
      assetId: 'asset-1',
      actor: { kind: 'user', userId: ACTOR_A },
    });
    assert.equal(first.changed, true);
    assert.equal(first.state, 'verified');
    assert.equal(first.receipt.actorUserId, ACTOR_A);
    assert.equal(first.receipt.actorKind, 'user');
    assert.equal(first.receipt.code, 'IT-00042');
    assert.equal(first.receipt.companyId, 'company-a');
    assert.equal(first.receipt.assetId, 'asset-1');
    assert.match(first.receipt.id, /^[0-9a-f-]{36}$/);

    const second = registry.confirm({
      code: 'it-00042',
      companyId: 'company-a',
      assetId: 'asset-1',
      actor: { kind: 'user', userId: ACTOR_B },
    });
    assert.equal(second.changed, false);
    assert.equal(second.receipt.id, first.receipt.id);
    assert.equal(second.receipt.actorUserId, ACTOR_A);
    assert.equal(second.receipt.confirmedAt, first.receipt.confirmedAt);
    assert.equal(db.prepare('SELECT count(*) AS c FROM transition_receipt').get().c, 1);
  } finally {
    close();
  }
});

test('a legacy verified row has no receipt and confirm does not invent one', () => {
  const { registry, db, close } = openTestRegistry();
  try {
    const identityId = '33333333-3333-4333-8333-333333333333';
    const now = '2020-01-01T00:00:00.000Z';
    db.prepare(
      `INSERT INTO identity (id, state, company_id, asset_id, created_at, updated_at)
       VALUES (?, 'verified', 'company-a', 'asset-1', ?, ?)`,
    ).run(identityId, now, now);
    db.prepare(
      `INSERT INTO code (key, identity_id, role, reserved_at, published_at) VALUES ('IT-00007', ?, 'primary', ?, ?)`,
    ).run(identityId, now, now);

    const again = registry.confirm({ code: 'IT-00007', companyId: 'company-a', assetId: 'asset-1' });
    assert.equal(again.changed, false);
    assert.equal(again.receipt, null);
    assert.equal(db.prepare('SELECT count(*) AS c FROM transition_receipt').get().c, 0);
    assert.equal(registry.status({ code: 'IT-00007', companyId: 'company-a', assetId: 'asset-1' }).receipt, null);
  } finally {
    close();
  }
});

test('status returns a receipt only for the matching verified pair', () => {
  const { registry, close } = openTestRegistry();
  try {
    registry.reserve({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
    assert.deepEqual(registry.status({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' }), {
      relation: 'pending',
      primary: false,
      receipt: null,
    });
    const confirmed = registry.confirm({
      code: 'IT-00042',
      companyId: 'company-a',
      assetId: 'asset-1',
      actor: { kind: 'user', userId: ACTOR_A },
    });
    const own = registry.status({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
    assert.equal(own.relation, 'verified');
    assert.equal(own.primary, true);
    assert.equal(own.receipt.id, confirmed.receipt.id);

    for (const query of [
      { companyId: 'company-b', assetId: 'asset-9' },
      { companyId: 'company-a', assetId: 'asset-9' },
    ]) {
      const foreign = registry.status({ code: 'IT-00042', ...query });
      assert.equal(foreign.relation, 'conflict');
      assert.equal(foreign.receipt, null);
      assert.equal(JSON.stringify(foreign).includes(ACTOR_A), false);
      assert.equal(JSON.stringify(foreign).includes('asset-1'), false);
    }
    assert.deepEqual(registry.status({ code: 'IT-00999', companyId: 'company-a', assetId: 'asset-1' }), {
      relation: 'missing',
      primary: false,
      receipt: null,
    });
  } finally {
    close();
  }
});

test('a retired code conflicts for its own target and keeps the old receipt', () => {
  const { registry, db, close } = openTestRegistry();
  try {
    registry.reserve({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
    const confirmed = registry.confirm({
      code: 'IT-00042',
      companyId: 'company-a',
      assetId: 'asset-1',
      actor: { kind: 'cli' },
    });
    registry.retire({ code: 'IT-00042' });
    const status = registry.status({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
    assert.equal(status.relation, 'conflict');
    assert.equal(status.receipt, null);
    assert.throws(
      () => registry.confirm({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1', actor: { kind: 'user', userId: ACTOR_B } }),
      (error) => error instanceof RegistryError && error.code === 'identity_retired',
    );
    assert.equal(db.prepare('SELECT actor_kind, actor_user_id FROM transition_receipt').get().actor_kind, 'cli');
    assert.equal(db.prepare('SELECT id FROM transition_receipt').get().id, confirmed.receipt.id);
  } finally {
    close();
  }
});

test('export and import keep a retired receipt; version 1 cannot smuggle receipts', () => {
  const source = openTestRegistry();
  const restored = openTestRegistry();
  const legacy = openTestRegistry();
  try {
    source.registry.reserve({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
    const confirmed = source.registry.confirm({
      code: 'IT-00042',
      companyId: 'company-a',
      assetId: 'asset-1',
      actor: { kind: 'cli' },
    });
    source.registry.retire({ code: 'IT-00042' });
    const snapshot = source.registry.exportSnapshot();
    assert.equal(snapshot.version, 2);
    restored.registry.importSnapshot(snapshot);
    const status = restored.registry.status({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
    assert.equal(status.relation, 'conflict');
    assert.equal(status.receipt, null);
    const kept = restored.registry.exportSnapshot().receipts[0];
    assert.equal(kept.id, confirmed.receipt.id);
    assert.equal(kept.actorKind, 'cli');
    assert.equal(kept.actorUserId, null);
    assert.equal(kept.companyId, 'company-a');
    assert.equal(kept.confirmedAt, confirmed.receipt.confirmedAt);

    const v1 = {
      version: 1,
      identities: snapshot.identities,
      checksum: snapshotChecksum(snapshot.identities),
    };
    legacy.registry.importSnapshot(v1);
    assert.equal(legacy.registry.status({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' }).relation, 'conflict');
    assert.equal(legacy.db.prepare('SELECT count(*) AS c FROM transition_receipt').get().c, 0);

    const smuggled = {
      ...v1,
      receipts: snapshot.receipts,
    };
    assert.throws(
      () => legacy.registry.importSnapshot(smuggled),
      (error) => error instanceof RegistryError && error.code === 'invalid_snapshot',
    );
    assert.equal(legacy.db.prepare('SELECT count(*) AS c FROM transition_receipt').get().c, 0);
  } finally {
    source.close();
    restored.close();
    legacy.close();
  }
});

test('forbidden receipt shapes are rejected even when the checksum is recomputed', () => {
  const source = openTestRegistry();
  const restored = openTestRegistry();
  try {
    source.registry.reserve({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
    source.registry.confirm({
      code: 'IT-00042',
      companyId: 'company-a',
      assetId: 'asset-1',
      actor: { kind: 'cli' },
    });
    const snapshot = source.registry.exportSnapshot();
    const cases = [
      (row) => { row.actorKind = 'admin'; },
      (row) => { row.actorUserId = ACTOR_B; },
      (row) => { row.code = 'IT-00999'; },
      (row) => { row.confirmedAt = '2020-01-01'; },
      (row) => { row.confirmedAt = ''; },
      (row) => { row.companyId = ''; },
      (row) => { row.companyId = 12; },
      (row) => { row.assetId = null; },
    ];
    for (const tamper of cases) {
      const copy = JSON.parse(JSON.stringify(snapshot));
      tamper(copy.receipts[0]);
      copy.checksum = snapshotChecksum(copy.identities, copy.receipts);
      assert.throws(
        () => restored.registry.importSnapshot(copy),
        (error) => error instanceof RegistryError && error.code === 'invalid_snapshot',
      );
    }
    assert.equal(restored.db.prepare('SELECT count(*) AS c FROM identity').get().c, 0);
  } finally {
    source.close();
    restored.close();
  }
});

test('HTTP status hides the receipt of another target', async () => {
  const { registry, close } = openTestRegistry();
  const server = await startTestServer(registry);
  try {
    registry.reserve({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
    registry.confirm({
      code: 'IT-00042',
      companyId: 'company-a',
      assetId: 'asset-1',
      actor: { kind: 'user', userId: ACTOR_A },
    });
    const foreign = await call(server.base, 'status?code=IT-00042&companyId=company-b&assetId=asset-9');
    assert.equal(foreign.status, 200);
    assert.equal(foreign.body.relation, 'conflict');
    assert.equal(foreign.body.receipt, null);
    assert.equal(JSON.stringify(foreign.body).includes(ACTOR_A), false);
    const own = await call(server.base, 'status?code=IT-00042&companyId=company-a&assetId=asset-1');
    assert.equal(own.body.relation, 'verified');
    assert.equal(own.body.receipt.actorUserId, ACTOR_A);
  } finally {
    await server.close();
    close();
  }
});
