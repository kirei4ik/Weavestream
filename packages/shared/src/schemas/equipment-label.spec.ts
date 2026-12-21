import {
  equipmentLabelStateSchema,
  hasActiveInventoryNoField,
  isActiveInventoryNoField,
  labelStatusLabel,
  updateEquipmentLabelSchema,
} from './equipment-label.js';

describe('equipment label contract', () => {
  it('accepts only explicit actions with a timestamp version', () => {
    expect(
      updateEquipmentLabelSchema.parse({
        action: 'confirm_print',
        expectedUpdatedAt: '2026-12-16T10:00:00.000Z',
      }),
    ).toEqual({ action: 'confirm_print', expectedUpdatedAt: '2026-12-16T10:00:00.000Z' });
    for (const bad of [
      { action: 'print', expectedUpdatedAt: '2026-12-16T10:00:00.000Z' },
      { action: 'confirm_print' },
      { action: 'confirm_print', expectedUpdatedAt: 'never' },
      { action: 'confirm_print', expectedUpdatedAt: '2026-12-16T10:00:00.000Z', actorId: 'x' },
    ]) {
      expect(() => updateEquipmentLabelSchema.parse(bad)).toThrow();
    }
  });

  it('describes the state and Russian status labels', () => {
    expect(
      equipmentLabelStateSchema.parse({
        status: 'unmarked',
        printedAt: null,
        appliedAt: null,
        confirmedBy: null,
        updatedAt: '2026-12-16T10:00:00.000Z',
        configured: false,
      }),
    ).toMatchObject({ status: 'unmarked', configured: false });
    expect(labelStatusLabel('printed')).toBe('Напечатано');
    expect(labelStatusLabel('applied')).toBe('Наклеено');
    expect(labelStatusLabel('needs_replacement')).toBe('Требует замены');
  });

  it('applies to any layout with an active inventory_no field, regardless of slug', () => {
    const active = { slug: 'inventory_no', archivedAt: null };
    const other = { slug: 'model', archivedAt: null };
    expect(isActiveInventoryNoField(active)).toBe(true);
    expect(isActiveInventoryNoField({ slug: 'inventory_no', archivedAt: '2026-01-01T00:00:00.000Z' })).toBe(false);
    expect(isActiveInventoryNoField({ slug: 'inventory_no', archivedAt: new Date('2026-01-01') })).toBe(false);
    expect(isActiveInventoryNoField(other)).toBe(false);

    expect(hasActiveInventoryNoField([other, active])).toBe(true);
    expect(
      hasActiveInventoryNoField({ slug: 'custom_devices', fields: [other, active] }),
    ).toBe(true);
    expect(hasActiveInventoryNoField({ slug: 'server', fields: [other] })).toBe(false);
    expect(hasActiveInventoryNoField([{ slug: 'inventory_no', archivedAt: new Date() }])).toBe(false);
    expect(hasActiveInventoryNoField([])).toBe(false);
    expect(hasActiveInventoryNoField(null)).toBe(false);
    expect(hasActiveInventoryNoField(undefined)).toBe(false);
  });
});
