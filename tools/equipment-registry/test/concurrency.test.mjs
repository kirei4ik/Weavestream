// The acceptance check for "two simultaneous claims on one number give one
// reservation". The claims come from independent OS processes, so the only
// thing serializing them is SQLite's write transaction and the UNIQUE key —
// not a shared in-process map.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { openTestRegistry, startTestServer, TOKEN } from './helpers.mjs';

const CLAIM = `
const response = await fetch(process.env.CLAIM_URL, {
  method: 'POST',
  headers: { authorization: 'Bearer ' + process.env.CLAIM_TOKEN, 'content-type': 'application/json' },
  body: JSON.stringify({ code: process.env.CLAIM_CODE, companyId: 'company-a', assetId: 'asset-1' }),
});
const body = await response.text();
process.stdout.write(JSON.stringify({ status: response.status, body }));
`;

function claim({ base, code }) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--input-type=module', '-e', CLAIM],
      {
        env: {
          ...process.env,
          CLAIM_URL: `${base}/v1/reserve`,
          CLAIM_TOKEN: TOKEN,
          CLAIM_CODE: code,
        },
        timeout: 30000,
      },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(`${error.message}\n${stderr}`));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error(`unparsable child output: ${stdout} ${stderr}`));
        }
      },
    );
  });
}

test('12 parallel reservations of one code: exactly one 201, the rest 409, one row', async () => {
  const { registry, db } = openTestRegistry();
  const server = await startTestServer(registry);
  try {
    const results = await Promise.all(Array.from({ length: 12 }, () => claim({ base: server.base, code: 'IT-00042' })));
    const statuses = results.map((result) => result.status).sort();
    assert.equal(statuses.filter((status) => status === 201).length, 1, `one success, got ${JSON.stringify(statuses)}`);
    assert.equal(statuses.filter((status) => status === 409).length, 11, `the rest conflict, got ${JSON.stringify(statuses)}`);
    assert.equal(statuses.filter((status) => status >= 500).length, 0, 'no internal errors under contention');
    assert.deepEqual(
      results.filter((result) => result.status === 201).map((result) => JSON.parse(result.body).identityId).length,
      1,
    );
    const rows = db.prepare('SELECT key, identity_id FROM code').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].key, 'IT-00042');
    assert.equal(db.prepare('SELECT count(*) AS c FROM identity').get().c, 1);
  } finally {
    await server.close();
    db.close();
  }
});

test('parallel reservations of distinct codes all succeed in their own transactions', async () => {
  const { registry, db } = openTestRegistry();
  const server = await startTestServer(registry);
  try {
    const codes = Array.from({ length: 10 }, (_, index) => `IT-${String(100 + index).padStart(5, '0')}`);
    const results = await Promise.all(codes.map((code) => claim({ base: server.base, code })));
    assert.deepEqual(results.map((result) => result.status), codes.map(() => 201));
    assert.equal(db.prepare('SELECT count(*) AS c FROM code').get().c, 10);
  } finally {
    await server.close();
    db.close();
  }
});

test('parallel claim on a code that is already reserved conflicts without touching the owner', async () => {
  const { registry, db } = openTestRegistry();
  const owner = registry.reserve({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
  registry.confirm({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
  const server = await startTestServer(registry);
  try {
    const results = await Promise.all(Array.from({ length: 6 }, () => claim({ base: server.base, code: 'IT-00042' })));
    assert.deepEqual(results.map((result) => result.status), [409, 409, 409, 409, 409, 409]);
    assert.equal(db.prepare('SELECT identity_id FROM code WHERE key = ?').get('IT-00042').identity_id, owner.identityId);
    assert.deepEqual(registry.resolve({ code: 'IT-00042' }), {
      code: 'IT-00042',
      state: 'verified',
      companyId: 'company-a',
      assetId: 'asset-1',
    });
  } finally {
    await server.close();
    db.close();
  }
});
