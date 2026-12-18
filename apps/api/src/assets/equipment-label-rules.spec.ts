import {
  equipmentLabelSystemSlug,
  labelFieldConfigured,
  planEquipmentLabelTransition,
  readEquipmentLabelSnapshot,
} from './equipment-label-rules.js';

const T0 = '2026-12-16T10:00:00.000Z';
const T1 = '2026-12-16T11:00:00.000Z';

describe('equipment label rules', () => {
  it('treats empty legacy data as unmarked and ignores invalid timestamps', () => {
    expect(readEquipmentLabelSnapshot({})).toEqual({
      status: 'unmarked',
      printedAt: null,
      appliedAt: null,
      confirmedBy: null,
    });
    expect(
      readEquipmentLabelSnapshot({
        label_status: 'printed',
        printed_at: 'not-a-date',
        applied_at: T0,
        label_actor: '  Op  ',
      }),
    ).toEqual({
      status: 'printed',
      printedAt: null,
      appliedAt: T0,
      confirmedBy: 'Op',
    });
  });

  it('requires print before applying and is idempotent on repeats', () => {
    const unmarked = readEquipmentLabelSnapshot({});
    expect(planEquipmentLabelTransition(unmarked, 'confirm_applied', T0, 'Op')).toEqual({
      ok: false,
      reason: expect.stringContaining('печать'),
    });
    const printed = planEquipmentLabelTransition(unmarked, 'confirm_print', T0, 'Op');
    expect(printed).toEqual({
      ok: true,
      changed: true,
      next: { status: 'printed', printedAt: T0, appliedAt: null, confirmedBy: 'Op' },
    });
    expect(planEquipmentLabelTransition(unmarked, 'confirm_print', T1, 'Other')).toEqual({
      ok: true,
      changed: true,
      next: { status: 'printed', printedAt: T1, appliedAt: null, confirmedBy: 'Other' },
    });
    if (!printed.ok) throw new Error('expected ok');
    expect(planEquipmentLabelTransition(printed.next, 'confirm_print', T1, 'Other')).toEqual({
      ok: true,
      changed: false,
      next: printed.next,
    });
    const applied = planEquipmentLabelTransition(printed.next, 'confirm_applied', T1, 'Op2');
    if (!applied.ok) throw new Error('expected ok');
    expect(applied.next).toEqual({
      status: 'applied',
      printedAt: T0,
      appliedAt: T1,
      confirmedBy: 'Op2',
    });
    expect(planEquipmentLabelTransition(applied.next, 'confirm_applied', T0, 'Op3')).toEqual({
      ok: true,
      changed: false,
      next: applied.next,
    });
  });

  it('marks replacement and permits a new print afterwards', () => {
    const applied = {
      status: 'applied' as const,
      printedAt: T0,
      appliedAt: T1,
      confirmedBy: 'Op',
    };
    const replacement = planEquipmentLabelTransition(applied, 'mark_needs_replacement', T1, 'Op2');
    if (!replacement.ok) throw new Error('expected ok');
    expect(replacement.next).toEqual({
      status: 'needs_replacement',
      printedAt: T0,
      appliedAt: T1,
      confirmedBy: 'Op2',
    });
    expect(planEquipmentLabelTransition(replacement.next, 'mark_needs_replacement', T0, 'Op3')).toEqual({
      ok: true,
      changed: false,
      next: replacement.next,
    });
    const reprinted = planEquipmentLabelTransition(replacement.next, 'confirm_print', T0, 'Op3');
    if (!reprinted.ok) throw new Error('expected ok');
    expect(reprinted.next).toEqual({
      status: 'printed',
      printedAt: T0,
      appliedAt: null,
      confirmedBy: 'Op3',
    });
  });

  it('rejects direct client writes and needs all four configured fields', () => {
    expect(equipmentLabelSystemSlug({ printed_at: T0 })).toBe('printed_at');
    expect(equipmentLabelSystemSlug({ model: 'X' })).toBeNull();
    expect(labelFieldConfigured(['inventory_no', 'label_status', 'printed_at', 'applied_at', 'label_actor'])).toBe(true);
    expect(labelFieldConfigured(['label_status', 'printed_at', 'applied_at'])).toBe(false);
  });
});
