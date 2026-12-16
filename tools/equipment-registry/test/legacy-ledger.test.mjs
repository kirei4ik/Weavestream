// Migration from the local auto-numbering ledger. The ledger file is
// synthetic here: a real one holds operating numbers and never enters Git.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { readLegacyLedger, snapshotFromLedger } from '../src/legacy-ledger.mjs';
import { RegistryError } from '../src/service.mjs';
import { openTestRegistry, tempDbPath } from './helpers.mjs';

function ledgerFile({ company = 'company-legacy', rows = [], extra = null } = {}) {
  const path = join(tempDbPath().replace(/registry\.sqlite$/, ''), 'inventory.db');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE config (company TEXT); CREATE TABLE registry (uid TEXT PRIMARY KEY, num TEXT, state TEXT)');
  if (company) db.prepare('INSERT INTO config VALUES (?)').run(company);
  for (const row of rows) db.prepare('INSERT INTO registry VALUES (?, ?, ?)').run(row.uid, row.num, row.state);
  if (extra) extra(db);
  db.close();
  return path;
}

test('only verified ledger rows become routable; everything else keeps its reservation', () => {
  const path = ledgerFile({
    rows: [
      { uid: 'asset-legacy-1', num: 'IT-90001', state: 'verified' },
      { uid: 'asset-legacy-2', num: 'it-90002', state: 'pending' },
    ],
  });
  const ledger = readLegacyLedger(path);
  assert.equal(ledger.company, 'company-legacy');
  assert.deepEqual(ledger.entries, [
    { uid: 'asset-legacy-1', code: 'IT-90001', verified: true },
    { uid: 'asset-legacy-2', code: 'IT-90002', verified: false },
  ]);

  const snapshot = snapshotFromLedger(ledger);
  const { registry } = openTestRegistry();
  registry.importSnapshot(snapshot);
  assert.deepEqual(registry.resolve({ code: 'IT-90001' }), {
    code: 'IT-90001',
    state: 'verified',
    companyId: 'company-legacy',
    assetId: 'asset-legacy-1',
  });
  assert.throws(
    () => registry.resolve({ code: 'IT-90002' }),
    (error) => error instanceof RegistryError && error.status === 404,
  );
  // The number stays reserved even though it is not published yet.
  assert.throws(
    () => registry.reserve({ code: 'IT-90002', companyId: 'company-other', assetId: 'asset-other' }),
    (error) => error instanceof RegistryError && error.code === 'code_reserved',
  );
});

test('ledger migration refuses a wrong company, repeated numbers and unusable rows', () => {
  const rows = [
    { uid: 'a1', num: 'IT-90001', state: 'verified' },
    { uid: 'a2', num: 'IT-90002', state: 'verified' },
  ];
  assert.throws(
    () => readLegacyLedger(ledgerFile({ rows }), { companyId: 'company-other' }),
    (error) => error instanceof RegistryError && error.code === 'ledger_company',
  );
  assert.throws(
    () => readLegacyLedger(ledgerFile({ rows: [...rows, { uid: 'a3', num: 'it-90001', state: 'pending' }] })),
    (error) => error instanceof RegistryError && error.code === 'ledger_duplicate',
  );
  assert.throws(
    () => readLegacyLedger(ledgerFile({ rows: [...rows, { uid: 'a4', num: '../../etc/passwd', state: 'verified' }] })),
    (error) => error instanceof RegistryError && error.code === 'ledger_invalid',
  );
  assert.throws(
    () => readLegacyLedger(ledgerFile({ company: '' , rows })),
    (error) => error instanceof RegistryError && error.code === 'ledger_invalid',
  );
  assert.throws(
    () => readLegacyLedger(join(tempDbPath(), 'missing.db')),
    (error) => error instanceof RegistryError && error.code === 'ledger_missing',
  );
});

test('migration assigns new identity UUIDs and never reuses an asset id as identity', () => {
  const ledger = readLegacyLedger(ledgerFile({ rows: [{ uid: 'asset-1', num: 'IT-90001', state: 'verified' }] }));
  const first = snapshotFromLedger(ledger);
  const second = snapshotFromLedger(ledger);
  assert.notEqual(first.identities[0].id, second.identities[0].id);
  assert.notEqual(first.identities[0].id, first.identities[0].assetId);
  assert.match(first.identities[0].id, /^[0-9a-f-]{36}$/);
});
