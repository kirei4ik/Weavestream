import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCode, isStandardCode } from '../src/normalize.mjs';
import { RegistryError } from '../src/service.mjs';
import { openTestRegistry, startTestServer, call, verifiedDevice, TOKEN } from './helpers.mjs';

test('normalization: upper case, NFKC, trims, keeps legacy numbers intact', () => {
  assert.equal(normalizeCode(' it-00042 '), 'IT-00042');
  assert.equal(normalizeCode('ＩＴ-00042'), 'IT-00042'); // full-width forms
  assert.equal(normalizeCode('аб-7'), 'АБ-7'); // legacy Cyrillic code, not truncated
  assert.equal(normalizeCode('it/2024/001'), 'IT/2024/001');
  assert.equal(isStandardCode('IT-00042'), true);
  assert.equal(normalizeCode('  it-00042\t'), 'IT-00042'); // surrounding whitespace from a paste is dropped
  for (const bad of ['', '   ', '..', '/etc/passwd', '../x', 'IT 00042', 'IT-00042\nX', 'a'.repeat(65), 'no<script>', 'IT-00042<script>']) {
    assert.equal(normalizeCode(bad), null, `must reject ${JSON.stringify(bad)}`);
  }
});

test('lifecycle: pending is reserved, not routable; confirm publishes the target', () => {
  const { registry } = openTestRegistry();
  const reserved = registry.reserve({ code: 'it-00042', companyId: 'company-a', assetId: 'asset-1' });
  assert.equal(reserved.code, 'IT-00042');
  assert.equal(reserved.state, 'pending');
  assert.match(reserved.identityId, /^[0-9a-f-]{36}$/);
  assert.throws(
    () => registry.resolve({ code: 'IT-00042' }),
    (error) => error instanceof RegistryError && error.status === 404,
  );

  const confirmed = registry.confirm({ code: 'IT-00042', companyId: 'company-a', assetId: 'asset-1' });
  assert.equal(confirmed.state, 'verified');
  assert.equal(confirmed.identityId, reserved.identityId);
  assert.deepEqual(registry.resolve({ code: 'it-00042' }), {
    code: 'IT-00042',
    state: 'verified',
    companyId: 'company-a',
    assetId: 'asset-1',
  });
});

test('reservation is never reused: collision, pending and retired keep the number', () => {
  const { registry } = openTestRegistry();
  verifiedDevice(registry, 'IT-00001');
  assert.throws(
    () => registry.reserve({ code: 'IT-00001', companyId: 'company-b', assetId: 'asset-b' }),
    (error) => error instanceof RegistryError && error.code === 'code_reserved' && error.status === 409,
  );
  // Another device's code cannot be stolen as an alias either: one domain for both.
  const other = registry.reserve({ code: 'IT-00002' });
  assert.throws(
    () => registry.alias({ identityId: other.identityId, code: 'IT-00001' }),
    (error) => error instanceof RegistryError && error.code === 'code_reserved',
  );

  registry.retire({ code: 'IT-00001' });
  assert.throws(
    () => registry.resolve({ code: 'IT-00001' }),
    (error) => error instanceof RegistryError && error.status === 404,
  );
  assert.throws(
    () => registry.confirm({ code: 'IT-00001', companyId: 'company-b', assetId: 'asset-b' }),
    (error) => error instanceof RegistryError && error.code === 'identity_retired',
  );
  assert.throws(
    () => registry.reserve({ code: 'IT-00001', companyId: 'company-b', assetId: 'asset-b' }),
    (error) => error instanceof RegistryError && error.code === 'code_reserved',
  );
});

test('a verified target cannot be substituted through confirm', () => {
  const { registry } = openTestRegistry();
  verifiedDevice(registry, 'IT-00003', 'company-a', 'asset-1');
  assert.throws(
    () => registry.confirm({ code: 'IT-00003', companyId: 'company-a', assetId: 'asset-other' }),
    (error) => error instanceof RegistryError && error.code === 'target_mismatch' && error.status === 409,
  );
  // Idempotent repeat of the same confirmation.
  assert.equal(registry.confirm({ code: 'IT-00003', companyId: 'company-a', assetId: 'asset-1' }).state, 'verified');
  assert.deepEqual(registry.resolve({ code: 'IT-00003' }), {
    code: 'IT-00003',
    state: 'verified',
    companyId: 'company-a',
    assetId: 'asset-1',
  });
});

test('HTTP API: token required, unknown routes are uniform 404s, no UUID in resolve', async () => {
  const { registry } = openTestRegistry();
  const server = await startTestServer(registry);
  try {
    const unauthenticated = await fetch(`${server.base}/v1/resolve?code=IT-00042`);
    assert.equal(unauthenticated.status, 401);

    verifiedDevice(registry, 'IT-00042', 'company-a', 'asset-1');
    const reserved = registry.reserve({ code: 'IT-00043' });
    assert.equal((await call(server.base, 'unknown')).status, 404);

    const ok = await call(server.base, 'resolve?code=it-00042');
    assert.equal(ok.status, 200);
    assert.deepEqual(Object.keys(ok.body).sort(), ['assetId', 'code', 'companyId', 'state']);

    const pending = await call(server.base, 'resolve?code=IT-00043');
    assert.equal(pending.status, 404);
    assert.deepEqual(pending.body, { error: 'not_routable' });

    const retired = await call(server.base, 'retire', { method: 'POST', body: { code: 'IT-00042' } });
    assert.equal(retired.status, 200);
    assert.equal((await call(server.base, 'resolve?code=IT-00042')).status, 404);
    assert.equal(reserved.state, 'pending');

    const alias = await call(server.base, 'alias', {
      method: 'POST',
      body: { identityId: reserved.identityId, code: 'IT-00099' },
    });
    assert.equal(alias.status, 200);
    assert.equal(alias.body.codes.length, 2);
    assert.equal((await call(server.base, 'resolve?code=IT-00099')).status, 404, 'alias of a pending device stays unroutable');
  } finally {
    await server.close();
  }
});

test('HTTP API: a missing token disables the API instead of opening it', async () => {
  const { registry } = openTestRegistry();
  const server = await startTestServer(registry, { token: '' });
  try {
    assert.equal((await call(server.base, 'resolve?code=IT-00042', { token: TOKEN })).status, 503);
  } finally {
    await server.close();
  }
});

test('HTTP API: by-target answers only the codes of a verified asset', async () => {
  const { registry } = openTestRegistry();
  const server = await startTestServer(registry, { token: TOKEN });
  try {
    const target = { companyId: 'company-a', assetId: 'asset-a' };
    // pending — the label must not print anything yet
    const reserved = await call(server.base, 'reserve', { method: 'POST', body: { code: 'IT-00042', ...target } });
    assert.equal(reserved.status, 201);
    const beforeConfirm = await call(server.base, `by-target?companyId=company-a&assetId=asset-a`);
    assert.equal(beforeConfirm.status, 200);
    assert.equal(beforeConfirm.body.code, null, 'a pending code is not printable');
    assert.deepEqual(beforeConfirm.body.codes, []);

    await call(server.base, 'confirm', { method: 'POST', body: { code: 'IT-00042', ...target } });
    await call(server.base, 'alias', { method: 'POST', body: { identityId: reserved.body.identityId, code: 'IT-00099' } });
    const confirmed = await call(server.base, `by-target?companyId=company-a&assetId=asset-a`);
    assert.equal(confirmed.body.code, 'IT-00042', 'the primary code is the printable one');
    assert.deepEqual(confirmed.body.codes.map((c) => c.role), ['primary', 'alias']);
    assert.equal(confirmed.body.codes[0].identityId, undefined, 'by-target never leaks the identity UUID');

    const other = await call(server.base, `by-target?companyId=company-b&assetId=asset-a`);
    assert.deepEqual(other.body.codes, [], 'another company never sees the codes');

    await call(server.base, 'retire', { method: 'POST', body: { code: 'IT-00042' } });
    const retired = await call(server.base, `by-target?companyId=company-a&assetId=asset-a`);
    assert.deepEqual(retired.body.codes, [], 'a retired device is not printable');

    assert.equal((await call(server.base, 'by-target?companyId=&assetId=')).status, 400);
  } finally {
    await server.close();
  }
});
