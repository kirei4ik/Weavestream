import { EquipmentRegistryClient } from './equipment-registry.client.js';

/** The read-only resolve a phone scan depends on (ws-af2). */
const COMPANY = 'cb220000-0000-4000-8000-000000000001';
const ASSET = 'cb220000-0000-4000-8000-0000000000a2';

function client(fetchImpl: typeof fetch): EquipmentRegistryClient {
  return new EquipmentRegistryClient({
    baseUrl: 'http://registry.internal',
    token: 'registry-token',
    timeoutMs: 100,
    fetchImpl,
  });
}

describe('EquipmentRegistryClient.resolve', () => {
  it('returns the target of a verified code', async () => {
    const c = client((async (_url: unknown) => ({
      status: 200,
      json: async () => ({ companyId: COMPANY, assetId: ASSET }),
    }) as unknown) as typeof fetch);
    await expect(c.resolve('IT-00042')).resolves.toEqual({
      ok: true,
      kind: 'target',
      companyId: COMPANY,
      assetId: ASSET,
    });
  });

  it('collapses a registry 404 into absent — never "down"', async () => {
    const c = client((async () => ({ status: 404 })) as never as typeof fetch);
    await expect(c.resolve('NOPE-1')).resolves.toEqual({ ok: true, kind: 'absent' });
  });

  it('treats outages and malformed bodies as down', async () => {
    const down = client((async () => ({ status: 503 })) as never as typeof fetch);
    await expect(down.resolve('IT-00042')).resolves.toEqual({ ok: false, kind: 'down' });
    const broken = client((async () => ({ status: 200, json: async () => ({ hi: 1 }) })) as never as typeof fetch);
    await expect(broken.resolve('IT-00042')).resolves.toEqual({ ok: false, kind: 'down' });
    const thrown = client((async () => {
      throw new Error('offline');
    }) as never as typeof fetch);
    await expect(thrown.resolve('IT-00042')).resolves.toEqual({ ok: false, kind: 'down' });
  });
});
