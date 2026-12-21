import { MFA_CHALLENGE_REQUIRED_CODE, MFA_ENROLLMENT_REQUIRED_CODE } from '@weavestream/shared';
import { openEquipmentCode } from './equipment-go';

const cookies = jest.fn();
const lookupEquipmentCode = jest.fn();
const serverApiFetch = jest.fn();

jest.mock('next/headers', () => ({
  cookies: (...args: unknown[]) => cookies(...args),
}));
jest.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT ${path}`);
  },
}));
jest.mock('./api-config', () => ({
  EQUIPMENT_REGISTRY_TIMEOUT_MS: 1234,
  EQUIPMENT_REGISTRY_TOKEN: 'registry-token',
  EQUIPMENT_REGISTRY_URL: 'http://registry.test',
  SESSION_COOKIE_NAME: 'ws_session',
}));
jest.mock('./equipment-registry-client', () => {
  const actual = jest.requireActual<typeof import('./equipment-registry-client')>(
    './equipment-registry-client',
  );
  return {
    ...actual,
    lookupEquipmentCode: (...args: unknown[]) => lookupEquipmentCode(...args),
  };
});
jest.mock('./server-api/core', () => ({
  serverApiFetch: (...args: unknown[]) => serverApiFetch(...args),
}));

const COMPANY = 'company-a';
const ASSET = 'asset-1';
const answer = (status: number, data: unknown = null, networkError = false, problem?: unknown) =>
  serverApiFetch.mockResolvedValue({ ok: status < 400, status, data, networkError, problem });
const stickerNext = (code: string) => encodeURIComponent(`/go/equipment/${code}`);

beforeEach(() => {
  cookies.mockReset();
  lookupEquipmentCode.mockReset();
  serverApiFetch.mockReset();
  cookies.mockResolvedValue({ get: () => ({ name: 'ws_session', value: 'session' }) });
  lookupEquipmentCode.mockResolvedValue({ kind: 'target', companyId: COMPANY, assetId: ASSET });
});

describe('GET /go/equipment/{code} receiver', () => {
  it('rejects a malformed code before reading the session or calling a service', async () => {
    for (const raw of ['../admin', '/etc/passwd', 'IT 00042', 'x'.repeat(70), '']) {
      const res = await openEquipmentCode(raw);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect(cookies).not.toHaveBeenCalled();
    expect(lookupEquipmentCode).not.toHaveBeenCalled();
    expect(serverApiFetch).not.toHaveBeenCalled();
  });

  it('sends a signed-out scan to login with the exact sticker path and asks the registry nothing', async () => {
    cookies.mockResolvedValue({ get: () => undefined });
    await expect(openEquipmentCode(' it-00042 ')).rejects.toThrow(
      `REDIRECT /login?next=${stickerNext('IT-00042')}`,
    );
    expect(cookies).toHaveBeenCalledTimes(1);
    expect(lookupEquipmentCode).not.toHaveBeenCalled();
    expect(serverApiFetch).not.toHaveBeenCalled();
  });

  it('reads the registry and asset API with GET, then redirects to the card without writing', async () => {
    answer(200, { id: ASSET, name: 'Router' });
    await expect(openEquipmentCode('it-00042')).rejects.toThrow(
      `REDIRECT /admin/companies/${COMPANY}/assets/${ASSET}`,
    );
    expect(lookupEquipmentCode).toHaveBeenCalledWith('IT-00042', {
      baseUrl: 'http://registry.test',
      token: 'registry-token',
      timeoutMs: 1234,
    });
    expect(serverApiFetch).toHaveBeenCalledTimes(1);
    expect(serverApiFetch).toHaveBeenCalledWith(`/companies/${COMPANY}/assets/${ASSET}`);
  });

  it.each([
    ['login on 401', 401, null, `/login?next=${stickerNext('IT-00042')}`],
    [
      'MFA challenge',
      403,
      { code: MFA_CHALLENGE_REQUIRED_CODE },
      `/mfa/challenge?next=${stickerNext('IT-00042')}`,
    ],
    [
      'MFA setup',
      403,
      { code: MFA_ENROLLMENT_REQUIRED_CODE },
      `/mfa/setup?next=${stickerNext('IT-00042')}`,
    ],
  ] as const)('returns to %s with the same sticker path', async (_name, status, problem, path) => {
    answer(status, null, false, problem);
    await expect(openEquipmentCode('IT-00042')).rejects.toThrow(`REDIRECT ${path}`);
  });

  it('returns 404 for unknown or forbidden codes and 503 for registry/API outages', async () => {
    lookupEquipmentCode.mockResolvedValueOnce({ kind: 'absent' });
    expect((await openEquipmentCode('IT-00042')).status).toBe(404);

    lookupEquipmentCode.mockResolvedValueOnce({ kind: 'unavailable' });
    expect((await openEquipmentCode('IT-00042')).status).toBe(503);

    lookupEquipmentCode.mockResolvedValue({ kind: 'target', companyId: COMPANY, assetId: ASSET });
    answer(403, null, false, { detail: 'Forbidden' });
    expect((await openEquipmentCode('IT-00042')).status).toBe(404);

    for (const [status, networkError] of [[429, false], [500, false], [503, true]] as const) {
      answer(status, null, networkError);
      expect((await openEquipmentCode('IT-00042')).status).toBe(503);
    }
  });
});
