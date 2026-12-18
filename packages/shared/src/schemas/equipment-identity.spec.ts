import { confirmEquipmentIdentitySchema, normalizeEquipmentCode } from './equipment-identity.js';

describe('equipment identity contract', () => {
  it('normalizes codes the same way as the registry', () => {
    expect(normalizeEquipmentCode(' it-00042 ')).toBe('IT-00042');
    expect(normalizeEquipmentCode('ＩＴ-00042')).toBe('IT-00042');
    expect(normalizeEquipmentCode('аб-7')).toBe('АБ-7');
    expect(normalizeEquipmentCode('it/2024/001')).toBe('IT/2024/001');
    for (const bad of ['', '   ', '..', '/etc/passwd', 'IT 00042', 'a'.repeat(65)]) {
      expect(normalizeEquipmentCode(bad)).toBeNull();
    }
  });

  it('requires an explicit acknowledgement and a timestamp', () => {
    expect(
      confirmEquipmentIdentitySchema.parse({
        updatedAt: '2026-12-16T00:00:00.000Z',
        acknowledged: true,
      }),
    ).toEqual({ updatedAt: '2026-12-16T00:00:00.000Z', acknowledged: true });
    expect(() =>
      confirmEquipmentIdentitySchema.parse({ updatedAt: '2026-12-16T00:00:00.000Z', acknowledged: false }),
    ).toThrow();
    expect(() => confirmEquipmentIdentitySchema.parse({ updatedAt: '2026-12-16T00:00:00.000Z' })).toThrow();
    expect(() =>
      confirmEquipmentIdentitySchema.parse({
        updatedAt: 'not-a-time',
        acknowledged: true,
        code: 'IT-00042',
      }),
    ).toThrow();
  });
});
