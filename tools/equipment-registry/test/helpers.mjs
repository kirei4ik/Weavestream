import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRegistryDb } from '../src/store.mjs';
import { EquipmentRegistry } from '../src/service.mjs';
import { createRegistryServer } from '../src/server.mjs';

export const TOKEN = 'test-registry-token';

export function tempDbPath() {
  return join(mkdtempSync(join(tmpdir(), 'equipment-registry-')), 'registry.sqlite');
}

export function openTestRegistry(path = tempDbPath()) {
  const db = openRegistryDb(path);
  return { db, path, registry: new EquipmentRegistry(db), close: () => db.close() };
}

export async function startTestServer(registry, { token = TOKEN } = {}) {
  const server = createRegistryServer({ registry, token });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

export async function call(base, path, { method = 'GET', body, token = TOKEN, headers = {} } = {}) {
  const response = await fetch(`${base}/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

/** Confirms the shared context: a device verified at a known target. */
export function verifiedDevice(registry, code = 'IT-00042', companyId = 'company-a', assetId = 'asset-1') {
  const reserved = registry.reserve({ code, companyId, assetId });
  registry.confirm({ code, companyId, assetId });
  return reserved.identityId;
}
