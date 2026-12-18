import {
  ACT_STATUS_LABELS,
  MANUAL_ACT_KINDS,
  actCountLabel,
  actDraftPayload,
  actKindChoices,
  actKindOptionLabel,
  actOperationFields,
  actPostGap,
} from './act-labels';

describe('act display labels', () => {
  it('labels statuses in Russian', () => {
    expect(ACT_STATUS_LABELS).toEqual({
      draft: 'Черновик',
      posted: 'Проведён',
      cancelled: 'Отменён',
    });
  });

  it('marks exactly the kinds the server refuses to post', () => {
    expect([...MANUAL_ACT_KINDS].sort()).toEqual(['v1', 'v5', 'v6']);
  });

  it('offers write-off and hides receipt and repair from a new act', () => {
    expect(actKindChoices('v2')).toEqual(['v2', 'v3', 'v4', 'opt_5', 'v7']);
    expect(actKindChoices('v1')).toEqual(['v2', 'v3', 'v4', 'opt_5', 'v7', 'v1']);
    expect(actKindOptionLabel('v1')).toBe('Поступление (исторический вид)');
    expect(actKindOptionLabel('v7')).toBe('Списание');
    expect(actOperationFields('v2').parties).toEqual(['previousUser', 'nextUser']);
    expect(actOperationFields('v4')).toMatchObject({
      parties: ['previousUser', 'nextUser', 'destination'],
      lineLocation: true,
      senderBound: true,
    });
    expect(actOperationFields('opt_5')).toMatchObject({
      parties: ['origin', 'destination'],
      lineLocation: true,
      senderBound: false,
    });
    expect(actOperationFields('v1').parties).toEqual(['previousUser', 'nextUser', 'origin', 'destination']);
  });

  it('names only the parties posting actually requires', () => {
    const empty = {
      previousUserId: null,
      nextUserId: null,
      originId: null,
      destinationId: null,
      lineCount: 1,
      linesMissingLocation: 1,
    };
    expect(actPostGap({ ...empty, kind: 'v2' })).toContain('Принял');
    expect(actPostGap({ ...empty, kind: 'v2' })).not.toContain('Сдал');
    expect(actPostGap({ ...empty, kind: 'v3' })).toContain('Сдал');
    expect(actPostGap({ ...empty, kind: 'v3' })).not.toContain('Принял');
    expect(actPostGap({ ...empty, kind: 'v7' })).toContain('Сдал');
    expect(actPostGap({ ...empty, kind: 'v4' })).toContain('Куда');
    expect(actPostGap({
      kind: 'v4',
      previousUserId: 'a',
      nextUserId: 'b',
      originId: null,
      destinationId: null,
      lineCount: 1,
      linesMissingLocation: 0,
    })).toBeNull();
    expect(actPostGap({ ...empty, kind: 'v1' })).toBeNull();
  });

  it('keeps hidden header values and omits an untouched line location', () => {
    const patch = actDraftPayload({
      mode: 'patch',
      eventAt: '2026-06-02T10:00:00.000Z',
      kind: 'v2',
      organizationId: null,
      previousUserId: 'sender',
      nextUserId: null,
      originId: 'warehouse',
      destinationId: 'room',
      version: 3,
      items: [{ assetId: 'asset', position: 1 }],
    });
    expect(patch.originId).toBe('warehouse');
    expect(patch.destinationId).toBe('room');
    expect(patch.items).toEqual([{ assetId: 'asset', position: 1 }]);
    const cleared = actDraftPayload({
      mode: 'patch',
      eventAt: '2026-06-02T10:00:00.000Z',
      kind: 'v4',
      organizationId: null,
      previousUserId: 'sender',
      nextUserId: 'taker',
      originId: null,
      destinationId: 'room',
      version: 3,
      items: [{ assetId: 'asset', position: 1, destinationId: null }],
    });
    expect((cleared.items as Array<{ destinationId?: string | null }>)[0]?.destinationId).toBeNull();
  });

  it('pluralizes the acts panel title', () => {
    expect(actCountLabel(0)).toBe('0 актов');
    expect(actCountLabel(1)).toBe('1 акт');
    expect(actCountLabel(2)).toBe('2 акта');
    expect(actCountLabel(4)).toBe('4 акта');
    expect(actCountLabel(5)).toBe('5 актов');
    expect(actCountLabel(11)).toBe('11 актов');
    expect(actCountLabel(12)).toBe('12 актов');
    expect(actCountLabel(14)).toBe('14 актов');
    expect(actCountLabel(21)).toBe('21 акт');
    expect(actCountLabel(22)).toBe('22 акта');
    expect(actCountLabel(25)).toBe('25 актов');
  });
});
