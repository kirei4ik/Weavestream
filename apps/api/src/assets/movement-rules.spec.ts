import {
  planActPosting,
  planPosting,
  statusCodesFor,
  writtenOffCodeFor,
  type EquipmentState,
  type MovementFacts,
} from './movement-rules.js';

function equipment(over: Partial<EquipmentState> = {}): EquipmentState {
  return {
    layoutSlug: 'computer',
    archived: false,
    statusChoices: ['v1', 'v2', 'v3'],
    status: 'v2',
    employeeId: null,
    locationId: 'loc-stock',
    usageType: 'work',
    ...over,
  };
}

function movement(over: Partial<MovementFacts> = {}): MovementFacts {
  return {
    kind: 'v2',
    previousUserId: null,
    nextUserId: 'emp-next',
    originId: 'loc-stock',
    destinationId: 'loc-desk',
    ...over,
  };
}

describe('planPosting', () => {
  it('issues stock equipment to the recipient and keeps the owner out of the write', () => {
    const plan = planPosting(equipment(), movement());
    expect(plan).toEqual({
      ok: true,
      changes: { employee: 'emp-next', status: 'v1', location: 'loc-desk' },
    });
  });

  it('keeps the current location when an issue has no destination', () => {
    const plan = planPosting(equipment(), movement({ destinationId: null }));
    expect(plan.ok && plan.changes).toEqual({ employee: 'emp-next', status: 'v1' });
  });

  it('uses office status codes and not the movement kind', () => {
    expect(statusCodesFor('office')).toEqual({ inUse: 'opt_1', inStock: 'opt_2' });
    const plan = planPosting(
      equipment({ layoutSlug: 'office', statusChoices: ['opt_1', 'opt_2'], status: 'opt_2' }),
      movement(),
    );
    expect(plan.ok && plan.changes.status).toBe('opt_1');
  });

  it('returns equipment to stock and clears the employee', () => {
    const plan = planPosting(
      equipment({ status: 'v1', employeeId: 'emp-a', locationId: 'loc-desk' }),
      movement({
        kind: 'v3',
        previousUserId: 'emp-a',
        nextUserId: null,
        originId: 'loc-desk',
        destinationId: 'loc-stock',
      }),
    );
    expect(plan).toEqual({
      ok: true,
      changes: { employee: null, status: 'v2', location: 'loc-stock' },
    });
  });

  it('transfers to a different recipient', () => {
    const plan = planPosting(
      equipment({ status: 'v1', employeeId: 'emp-a' }),
      movement({ kind: 'v4', previousUserId: 'emp-a', nextUserId: 'emp-b', originId: 'loc-stock' }),
    );
    expect(plan.ok && plan.changes.employee).toBe('emp-b');
    expect(plan.ok && plan.changes.status).toBe('v1');
  });

  it('changes only the location', () => {
    const plan = planPosting(
      equipment({ status: 'v1', employeeId: 'emp-a' }),
      movement({
        kind: 'opt_5',
        previousUserId: 'emp-a',
        nextUserId: null,
        originId: 'loc-stock',
        destinationId: 'loc-other',
      }),
    );
    expect(plan).toEqual({
      ok: true,
      changes: { employee: 'emp-a', location: 'loc-other' },
    });
  });

  it.each(['v1', 'v5', 'v6', 'v7'])('refuses automatic posting of %s', (kind) => {
    const plan = planPosting(equipment(), movement({ kind }));
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.status).toBe(409);
  });

  it('refuses a personal device without a write', () => {
    const plan = planPosting(equipment({ usageType: 'personal' }), movement());
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toContain('personal');
  });

  it('stops when the status dictionary does not contain the office codes', () => {
    const plan = planPosting(
      equipment({ layoutSlug: 'office', statusChoices: ['v1', 'v2'], status: 'v2' }),
      movement(),
    );
    expect(plan.ok).toBe(false);
  });

  it('refuses an issue that is not in stock and a sender that does not match', () => {
    expect(planPosting(equipment({ status: 'v1' }), movement()).ok).toBe(false);
    expect(
      planPosting(equipment({ employeeId: 'emp-a' }), movement({ previousUserId: null })).ok,
    ).toBe(false);
  });
});


describe('planActPosting (owner decisions ws-2ah.15)', () => {
  function actEquipment(over: Partial<EquipmentState> = {}): EquipmentState {
    return {
      layoutSlug: 'computer',
      archived: false,
      statusChoices: ['v1', 'v2', 'v6'],
      status: 'v2',
      employeeId: null,
      locationId: 'loc-stock',
      usageType: 'work',
      ...over,
    };
  }

  function actMovement(over: Partial<MovementFacts & { kind: string }> = {}): MovementFacts {
    return {
      kind: 'v2',
      previousUserId: null,
      nextUserId: 'emp-next',
      originId: null,
      destinationId: null,
      ...over,
    };
  }

  it('issues to the recipient, sets in-use, and leaves the location unchanged', () => {
    const plan = planActPosting(
      actEquipment(),
      actMovement({
        nextUserId: 'emp-next',
        destinationId: 'loc-other',
        previousUserId: 'emp-issuer-not-owner',
      }),
    );
    expect(plan).toEqual({
      ok: true,
      changes: { employee: 'emp-next', status: 'v1' },
    });
  });

  it('returns equipment: clears the owner, sets in-stock, leaves the location unchanged', () => {
    const plan = planActPosting(
      actEquipment({ status: 'v1', employeeId: 'emp-a', locationId: 'loc-desk' }),
      actMovement({
        kind: 'v3',
        previousUserId: 'emp-a',
        nextUserId: 'emp-clerk',
        destinationId: 'loc-stock',
      }),
    );
    expect(plan).toEqual({
      ok: true,
      changes: { employee: null, status: 'v2' },
    });
    expect(
      planActPosting(
        actEquipment({ status: 'v1', employeeId: 'emp-a' }),
        actMovement({ kind: 'v3', previousUserId: 'emp-b' }),
      ).ok,
    ).toBe(false);
  });

  it('transfers to a new owner and applies the effective destination', () => {
    const plan = planActPosting(
      actEquipment({ status: 'v1', employeeId: 'emp-a', locationId: 'loc-desk' }),
      actMovement({
        kind: 'v4',
        previousUserId: 'emp-a',
        nextUserId: 'emp-b',
        destinationId: 'loc-cabinet',
      }),
    );
    expect(plan).toEqual({
      ok: true,
      changes: { employee: 'emp-b', status: 'v1', location: 'loc-cabinet' },
    });
    expect(
      planActPosting(
        actEquipment({ status: 'v1', employeeId: 'emp-a' }),
        actMovement({
          kind: 'v4',
          previousUserId: 'emp-a',
          nextUserId: 'emp-b',
          destinationId: null,
        }),
      ).ok,
    ).toBe(false);
    expect(
      planActPosting(
        actEquipment({ status: 'v1', employeeId: 'emp-a' }),
        actMovement({
          kind: 'v4',
          previousUserId: 'emp-other',
          nextUserId: 'emp-b',
          destinationId: 'loc-cabinet',
        }),
      ).ok,
    ).toBe(false);
  });

  it('moves only the location when origin matches and destination differs', () => {
    const plan = planActPosting(
      actEquipment({ status: 'v1', employeeId: 'emp-a', locationId: 'loc-desk' }),
      actMovement({ kind: 'opt_5', originId: 'loc-desk', destinationId: 'loc-cabinet' }),
    );
    expect(plan).toEqual({
      ok: true,
      changes: { employee: 'emp-a', location: 'loc-cabinet' },
    });
    expect(
      planActPosting(
        actEquipment({ locationId: 'loc-desk' }),
        actMovement({ kind: 'opt_5', originId: 'loc-other', destinationId: 'loc-cabinet' }),
      ).ok,
    ).toBe(false);
    expect(
      planActPosting(
        actEquipment({ locationId: 'loc-desk' }),
        actMovement({ kind: 'opt_5', originId: 'loc-desk', destinationId: 'loc-desk' }),
      ).ok,
    ).toBe(false);
  });

  it('writes off equipment from the current owner without assigning it to the receiver', () => {
    expect(writtenOffCodeFor('office')).toBe('opt_6');
    expect(writtenOffCodeFor('computer')).toBe('v6');
    const plan = planActPosting(
      actEquipment({
        status: 'v1',
        employeeId: 'emp-a',
        locationId: 'loc-desk',
        statusChoices: ['v1', 'v2', 'v6'],
      }),
      actMovement({
        kind: 'v7',
        previousUserId: 'emp-a',
        nextUserId: 'emp-clerk',
        destinationId: 'loc-other',
      }),
    );
    expect(plan).toEqual({
      ok: true,
      changes: { employee: null, status: 'v6' },
    });
    expect(
      planActPosting(
        actEquipment({ status: 'v1', employeeId: 'emp-a' }),
        actMovement({ kind: 'v7', previousUserId: 'emp-b' }),
      ).ok,
    ).toBe(false);
    expect(
      planActPosting(
        actEquipment({ status: 'v1', employeeId: 'emp-a', statusChoices: ['v1', 'v2'] }),
        actMovement({ kind: 'v7', previousUserId: 'emp-a' }),
      ).ok,
    ).toBe(false);
  });

  it('keeps v1, v5, v6 manual even for act posting', () => {
    for (const kind of ['v1', 'v5', 'v6']) {
      const plan = planActPosting(actEquipment(), actMovement({ kind }));
      expect(plan.ok).toBe(false);
      if (!plan.ok) expect(plan.status).toBe(409);
    }
  });
});
