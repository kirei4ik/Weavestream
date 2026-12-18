import {
  equipmentLabelStateSchema,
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
});
