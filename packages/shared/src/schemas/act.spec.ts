import { actEquipmentQuerySchema, createActSchema, postMovementSchema, updateActSchema } from './act.js';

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

describe('act equipment query', () => {
  it('defaults the page size and keeps a type filter', () => {
    const parsed = actEquipmentQuerySchema.parse({ type: 'peripheral', q: '  SN-1  ' });
    expect(parsed).toEqual({ type: 'peripheral', q: 'SN-1', limit: 50 });
  });

  it('rejects a location type and a page above 200', () => {
    expect(actEquipmentQuerySchema.safeParse({ type: 'location' }).success).toBe(false);
    expect(actEquipmentQuerySchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(actEquipmentQuerySchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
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
