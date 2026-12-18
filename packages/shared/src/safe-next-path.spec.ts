import { nextQuery, safeNextPath } from './safe-next-path';

const UID = 'dxD8Ueeeemh4NVcpbl6FiTFOv5P09h5lCSWwz3p2l1M';

describe('safeNextPath', () => {
  it('accepts the consent page for an interaction id', () => {
    expect(safeNextPath(`/oauth/consent/${UID}`)).toBe(`/oauth/consent/${UID}`);
  });

  it.each([
    'https://evil.example/oauth/consent/' + UID,
    '//evil.example/oauth/consent/' + UID,
    '/\\evil.example',
    '\\\\evil.example',
    `/oauth/consent/${UID}/../../admin`,
    `/oauth/consent/../${UID}`,
    `/oauth/consent/${UID}?x=1`,
    `/oauth/consent/${UID}#x`,
    '/oauth/consent/short',
    '/admin',
    '/',
    '',
    'javascript:alert(1)',
  ])('rejects %s', (raw) => {
    expect(safeNextPath(raw)).toBeNull();
  });

  it.each(['/admin/go/halo/client/1', '/admin/go/halo/user/42', '/admin/go/halo/client/123456789012'])('accepts the Halo link %s', (raw) => {
    expect(safeNextPath(raw)).toBe(raw);
  });

  it.each([
    'https://evil.example/admin/go/halo/client/1',
    '//evil.example/admin/go/halo/client/1',
    '/\\evil.example/admin/go/halo/client/1',
    '///admin/go/halo/client/1',
    '/admin/go/halo/client/1/../../../../evil',
    '/admin/go/halo/client/..',
    '/admin/go/halo/client/1?next=//evil.example',
    '/admin/go/halo/client/1#x',
    '/admin/go/halo/client/1/',
    '/admin/go/halo/client/1\n',
    '\n/admin/go/halo/client/1',
    '/admin/go/halo/client/%31',
    '/admin/go/halo/client/1%2f..',
    '/admin/go/halo/client/abc',
    '/admin/go/halo/client/-1',
    '/admin/go/halo/client/1234567890123',
    '/admin/go/halo/client/\u0661',
    '/admin/go/halo/client/',
    '/admin/go/halo/site/1',
    '/admin/go/other/client/1',
    '/admin/go//halo/client/1',
    '/ADMIN/go/halo/client/1',
    '/admin/go/halo/client\\1',
    ' /admin/go/halo/client/1',
  ])('rejects the Halo look-alike %j', (raw) => {
    expect(safeNextPath(raw)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(safeNextPath(undefined)).toBeNull();
    expect(safeNextPath(['/oauth/consent/' + UID])).toBeNull();
  });
});

describe('nextQuery', () => {
  it('encodes a valid path and drops anything else', () => {
    expect(nextQuery(`/oauth/consent/${UID}`)).toBe(`?next=${encodeURIComponent(`/oauth/consent/${UID}`)}`);
    expect(nextQuery('//evil.example')).toBe('');
    expect(nextQuery(null)).toBe('');
  });
});

describe('equipment return path', () => {
  const { isDocumentNavigationPath, isEquipmentGoPath } = require('./safe-next-path') as typeof import('./safe-next-path');

  it.each(['/go/equipment/IT-00042', '/go/equipment/IT-969900331', '/go/equipment/ИТ-00042', '/go/equipment/it-00042'])(
    'accepts the sticker path %s',
    (raw) => {
      expect(safeNextPath(raw)).toBe(raw);
      expect(isEquipmentGoPath(raw)).toBe(true);
      expect(isDocumentNavigationPath(raw)).toBe(true);
    },
  );

  it('accepts the act scan page for its three uuids', () => {
    const raw = '/admin/companies/0d2b1111-2222-4333-8444-555566667777/acts/1c2d3333-4444-4555-8666-777788889999/scan/9a8b7777-6666-4555-8444-333322221111';
    expect(safeNextPath(raw)).toBe(raw);
    expect(nextQuery(raw)).toBe(`?next=${encodeURIComponent(raw)}`);
  });

  it.each([
    '/admin/companies/0d2b1111-2222-4333-8444-555566667777/acts/1c2d3333-4444-4555-8666-777788889999/scan/9a8b7777-6666-4555-8444-333322221111?x=1',
    '/admin/companies/0d2b1111-2222-4333-8444-555566667777/acts/1c2d3333-4444-4555-8666-777788889999/scan/not-a-uuid',
    '/admin/companies/0d2b1111-2222-4333-8444-555566667777/acts/1c2d3333-4444-4555-8666-777788889999/scan',
    '/admin/companies/0d2b1111-2222-4333-8444-555566667777/acts/1c2d3333-4444-4555-8666-777788889999/scan/9a8b7777-6666-4555-8444-333322221111/extra',
    '/admin/companies/0d2b1111-2222-4333-8444-555566667777/assets/1c2d3333-4444-4555-8666-777788889999/scan/9a8b7777-6666-4555-8444-333322221111',
  ])('rejects the malformed scan path %s', (raw) => {
    expect(safeNextPath(raw)).toBeNull();
  });

  it.each([
    '/go/equipment/../admin',
    '/go/equipment/IT-00042/../../admin',
    '/go/equipment/IT%2D00042',
    '/go/equipment/IT-00042?next=//evil.example',
    '/go/equipment/IT-00042#x',
    '/go/equipment/',
    '//evil.example/go/equipment/IT-00042',
    'https://evil.example/go/equipment/IT-00042',
    '/go/equipment/IT-00042 ',
  ])('rejects %s', (raw) => {
    expect(safeNextPath(raw)).toBeNull();
    expect(isEquipmentGoPath(raw)).toBe(false);
    expect(isDocumentNavigationPath(raw)).toBe(false);
  });
});
