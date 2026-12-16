// The web receiver's registry client, exercised directly. Both sides must
// agree on normalization, and only a verified target may leave the client.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { normalizeCode } from '../src/normalize.mjs';
import {
  lookupEquipmentCode,
  normalizeEquipmentCode,
} from '../../../apps/web/src/lib/equipment-registry-client.ts';

const TOKEN = 'web-client-token';

async function fakeRegistry(handler) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    handler(req, res);
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections?.();
        server.close(done);
      }),
  };
}

test('normalization matches the registry for standard, legacy and invalid values', () => {
  const samples = [' it-00042 ', 'IT-00042', 'ＩＴ-00042', 'аб-7', 'it/2024/001', '..', '/etc/passwd', 'IT 00042', '', 'x'.repeat(70)];
  for (const sample of samples) {
    assert.equal(normalizeEquipmentCode(sample), normalizeCode(sample), `differs for ${JSON.stringify(sample)}`);
  }
  assert.equal(normalizeEquipmentCode(undefined), null);
  assert.equal(normalizeEquipmentCode(42), null);
});

test('a verified code yields its target and nothing else', async () => {
  const registry = await fakeRegistry((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 'IT-00042', state: 'verified', companyId: 'company-a', assetId: 'asset-1' }));
  });
  try {
    const result = await lookupEquipmentCode(' it-00042 ', { baseUrl: registry.baseUrl, token: TOKEN });
    assert.deepEqual(result, { kind: 'target', companyId: 'company-a', assetId: 'asset-1' });
    assert.equal(registry.seen[0], '/v1/resolve?code=IT-00042');
  } finally {
    await registry.close();
  }
});

test('absent, unauthorized, unavailable and malformed answers all collapse into two safe kinds', async () => {
  const cases = [
    { name: 'not found', status: 404, body: { error: 'not_routable' }, expected: { kind: 'absent' } },
    { name: 'unauthorized', status: 401, body: { error: 'unauthorized' }, expected: { kind: 'unavailable' } },
    { name: 'server error', status: 500, body: { error: 'internal_error' }, expected: { kind: 'unavailable' } },
    {
      name: 'pending in body',
      status: 200,
      body: { state: 'pending', companyId: 'company-a', assetId: 'asset-1' },
      expected: { kind: 'unavailable' },
    },
    {
      name: 'target without asset',
      status: 200,
      body: { state: 'verified', companyId: 'company-a' },
      expected: { kind: 'unavailable' },
    },
    { name: 'not json', status: 200, raw: 'hello', expected: { kind: 'unavailable' } },
  ];
  for (const testCase of cases) {
    const registry = await fakeRegistry((req, res) => {
      res.writeHead(testCase.status, { 'content-type': 'application/json' });
      res.end(testCase.raw ?? JSON.stringify(testCase.body));
    });
    try {
      const result = await lookupEquipmentCode('IT-00042', { baseUrl: registry.baseUrl, token: TOKEN });
      assert.deepEqual(result, testCase.expected, testCase.name);
      if (testCase.name === 'not found') assert.deepEqual(Object.keys(result), ['kind']);
    } finally {
      await registry.close();
    }
  }
});

test('no request at all without configuration or for an invalid code', async () => {
  const registry = await fakeRegistry((_req, res) => {
    res.writeHead(500);
    res.end();
  });
  try {
    assert.deepEqual(await lookupEquipmentCode('IT-00042', { baseUrl: '', token: TOKEN }), { kind: 'unavailable' });
    assert.deepEqual(await lookupEquipmentCode('IT-00042', { baseUrl: registry.baseUrl, token: '' }), {
      kind: 'unavailable',
    });
    assert.deepEqual(await lookupEquipmentCode('../secret', { baseUrl: registry.baseUrl, token: TOKEN }), {
      kind: 'invalid',
    });
    assert.deepEqual(registry.seen, []);
  } finally {
    await registry.close();
  }
});

test('an unreachable or hanging registry is unavailable, never a wrong target', async () => {
  const registry = await fakeRegistry(() => {
    // never answers; the client's own timeout must fire
  });
  try {
    const hanging = await lookupEquipmentCode('IT-00042', {
      baseUrl: registry.baseUrl,
      token: TOKEN,
      timeoutMs: 50,
    });
    assert.deepEqual(hanging, { kind: 'unavailable' });
  } finally {
    await registry.close();
  }
  const closed = await lookupEquipmentCode('IT-00042', { baseUrl: 'http://127.0.0.1:1', token: TOKEN, timeoutMs: 500 });
  assert.deepEqual(closed, { kind: 'unavailable' });
});
