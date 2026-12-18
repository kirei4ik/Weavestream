import {
  ACT_KIND_LABELS,
  ACT_KINDS,
  ACT_NUMBER_PATTERN,
  actEquipmentQuerySchema,
  actSchema,
  createActSchema,
  formatActNumber,
  postMovementSchema,
  updateActSchema,
} from './act.js';

const header = {
  number: 'A-1',
  eventAt: '2026-12-14T09:00:00.000Z',
  kind: 'v2',
  organizationId: null,
  previousUserId: null,
  nextUserId: null,
  originId: null,
  destinationId: null,
  items: [] as { assetId: string; position: number }[],
};

const assetA = '11111111-1111-4111-8111-111111111111';
const assetB = '22222222-2222-4222-8222-222222222222';

describe('act input', () => {
  it('accepts a draft without a number — the server assigns one', () => {
    const { number: _drop, ...noNumber } = header;
    const parsed = createActSchema.parse({
      ...noNumber,
      items: [{ assetId: assetA, position: 1 }],
    });
    expect(parsed.number).toBeUndefined();
  });

  it('accepts an explicit legacy number and an idempotency client key', () => {
    const key = '77777777-7777-4777-8777-777777777777';
    const parsed = createActSchema.parse({
      ...header,
      clientKey: key,
      items: [{ assetId: assetA, position: 1 }],
    });
    expect(parsed.number).toBe('A-1');
    expect(parsed.clientKey).toBe(key);
  });

  it('rejects a malformed client key', () => {
    expect(createActSchema.safeParse({ ...header, clientKey: 'not-a-uuid' }).success).toBe(false);
  });

  it('accepts a draft header with ordered lines', () => {
    const parsed = createActSchema.parse({
      ...header,
      items: [
        { assetId: assetA, position: 1 },
        { assetId: assetB, position: 2 },
      ],
    });
    expect(parsed.items).toHaveLength(2);
  });

  it('rejects the same equipment twice and a repeated position', () => {
    expect(
      createActSchema.safeParse({
        ...header,
        items: [
          { assetId: assetA, position: 1 },
          { assetId: assetA, position: 2 },
        ],
      }).success,
    ).toBe(false);
    expect(
      createActSchema.safeParse({
        ...header,
        items: [
          { assetId: assetA, position: 1 },
          { assetId: assetB, position: 1 },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects a gap in positions', () => {
    expect(
      createActSchema.safeParse({
        ...header,
        items: [
          { assetId: assetA, position: 1 },
          { assetId: assetB, position: 3 },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects system fields, including posted status and expected version', () => {
    expect(createActSchema.safeParse({ ...header, status: 'posted' }).success).toBe(false);
    expect(updateActSchema.safeParse({ version: 1, status: 'posted' }).success).toBe(false);
    expect(updateActSchema.safeParse({ version: 1, archivedAt: null }).success).toBe(false);
    expect(updateActSchema.safeParse({ version: 1, authorId: assetA }).success).toBe(false);
    expect(
      updateActSchema.safeParse({
        version: 1,
        items: [{ assetId: assetA, position: 1, expectedVersion: 4 }],
      }).success,
    ).toBe(false);
  });
});

describe('act number series', () => {
  it('formats ACT-YYYY-NNNNNN with 6-digit padding', () => {
    expect(formatActNumber(2026, 1)).toBe('ACT-2026-000001');
    expect(formatActNumber(2026, 999999)).toBe('ACT-2026-999999');
  });

  it('refuses anything the series cannot hold', () => {
    expect(() => formatActNumber(2026, 1000000)).toThrow(RangeError);
    expect(() => formatActNumber(2026, 0)).toThrow(RangeError);
    expect(() => formatActNumber(999, 1)).toThrow(RangeError);
    expect(() => formatActNumber(10000, 1)).toThrow(RangeError);
    expect(() => formatActNumber(2026, 1.5)).toThrow(RangeError);
  });

  it('matches only its own shape, not legacy manual numbers', () => {
    expect(ACT_NUMBER_PATTERN.test('ACT-2026-000007')).toBe(true);
    expect(ACT_NUMBER_PATTERN.test('ACT-2026-7')).toBe(false);
    expect(ACT_NUMBER_PATTERN.test('ACT-2026-0000007')).toBe(false);
    expect(ACT_NUMBER_PATTERN.test('A-16')).toBe(false);
    expect(ACT_NUMBER_PATTERN.test('act-2026-000007')).toBe(false);
  });
});

describe('act view', () => {
  it('requires numberAuto so the UI can lock server-assigned numbers', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      companyId: '22222222-2222-4222-8222-222222222222',
      number: 'ACT-2026-000001',
      eventAt: '2026-12-14T09:00:00.000Z',
      kind: 'v2',
      organization: null,
      previousUser: null,
      nextUser: null,
      origin: null,
      destination: null,
      authorId: '33333333-3333-4333-8333-333333333333',
      version: 1,
      status: 'draft',
      postedById: null,
      postedByName: null,
      postedAt: null,
      items: [],
    } as const;
    expect(actSchema.safeParse(base).success).toBe(false);
    expect(actSchema.parse({ ...base, numberAuto: true }).numberAuto).toBe(true);
  });
});

describe('ACT_KIND_LABELS', () => {
  it('labels every kind in Russian (display only — data codes stay ASCII)', () => {
    expect(ACT_KIND_LABELS).toEqual({
      v1: 'Поступление',
      v2: 'Выдача',
      v3: 'Возврат',
      v4: 'Передача',
      opt_5: 'Перемещение',
      v5: 'В ремонт',
      v6: 'Из ремонта',
      v7: 'Списание',
    });
  });

  it('covers every kind exactly once', () => {
    expect(Object.keys(ACT_KIND_LABELS).sort()).toEqual([...ACT_KINDS].sort());
  });
});

describe('act equipment query', () => {
  it('defaults the page size and keeps a type filter', () => {
    const parsed = actEquipmentQuerySchema.parse({ type: 'peripheral', q: '  SN-1  ' });
    expect(parsed).toEqual({ type: 'peripheral', q: 'SN-1', limit: 50 });
  });

  it('accepts the optional transfer sender filter and rejects a malformed id', () => {
    expect(actEquipmentQuerySchema.parse({ senderId: assetA })).toEqual({
      senderId: assetA,
      limit: 50,
    });
    expect(actEquipmentQuerySchema.safeParse({ senderId: 'nope' }).success).toBe(false);
  });

  it('rejects a location type and a page above 200', () => {
    expect(actEquipmentQuerySchema.safeParse({ type: 'location' }).success).toBe(false);
    expect(actEquipmentQuerySchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(actEquipmentQuerySchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
  });
});

describe('act line location override', () => {
  it('accepts a per-line destination on create and update, preserving an omitted key', () => {
    const created = createActSchema.parse({
      ...header,
      items: [{ assetId: assetA, position: 1, destinationId: assetB }],
    });
    expect(created.items[0]?.destinationId).toBe(assetB);
    expect(
      createActSchema.parse({
        ...header,
        items: [{ assetId: assetA, position: 1, destinationId: null }],
      }).items[0]?.destinationId,
    ).toBeNull();
    expect(
      updateActSchema.parse({
        version: 1,
        items: [{ assetId: assetA, position: 1 }],
      }).items?.[0]?.destinationId,
    ).toBeUndefined();
    expect(
      updateActSchema.safeParse({
        version: 1,
        items: [{ assetId: assetA, position: 1, destinationId: 'nope' }],
      }).success,
    ).toBe(false);
  });

  it('returns the flat line destination fields on reads', () => {
    const parsed = actSchema.parse({
      id: assetA,
      companyId: assetB,
      number: 'A-1',
      numberAuto: false,
      eventAt: '2026-12-14T09:00:00.000Z',
      kind: 'v4',
      organization: null,
      previousUser: null,
      nextUser: null,
      origin: null,
      destination: { id: assetB, name: 'Stock' },
      authorId: assetA,
      version: 1,
      status: 'draft',
      postedById: null,
      postedByName: null,
      postedAt: null,
      items: [{
        id: assetA,
        position: 1,
        assetId: assetB,
        assetName: 'Laptop',
        layoutSlug: 'computer',
        layoutName: 'Computer',
        expectedVersion: 1,
        movementId: null,
        destinationId: assetB,
        destinationName: 'Desk',
      }],
    });
    expect(parsed.items[0]).toMatchObject({ destinationId: assetB, destinationName: 'Desk' });
  });
});

describe('post movement body', () => {
  it('accepts an empty body and one act line id', () => {
    expect(postMovementSchema.parse(undefined)).toEqual({});
    expect(postMovementSchema.parse({})).toEqual({});
    const id = '33333333-3333-4333-8333-333333333333';
    expect(postMovementSchema.parse({ actItemId: id })).toEqual({ actItemId: id });
  });

  it('rejects a second field and a bad id', () => {
    expect(postMovementSchema.safeParse({ actItemId: 'nope' }).success).toBe(false);
    expect(postMovementSchema.safeParse({ movementId: assetA }).success).toBe(false);
  });
});
