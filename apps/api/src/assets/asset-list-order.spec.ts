import { sortKindForField } from './asset-list-order.js';

describe('sortKindForField', () => {
  it('sorts scalars and a single link, and refuses composites', () => {
    expect(sortKindForField('NUMBER', false)).toBe('number');
    expect(sortKindForField('DATE', false)).toBe('date');
    expect(sortKindForField('DATETIME', false)).toBe('datetime');
    expect(sortKindForField('BOOLEAN', false)).toBe('boolean');
    expect(sortKindForField('DROPDOWN', false)).toBe('text');
    expect(sortKindForField('ASSET_REFERENCE', false)).toBe('reference');
    expect(sortKindForField('ASSET_REFERENCE', true)).toBeNull();
    expect(sortKindForField('RICH_TEXT', false)).toBeNull();
    expect(sortKindForField('FILE', false)).toBeNull();
    expect(sortKindForField('TAGS', false)).toBeNull();
    expect(sortKindForField('MULTISELECT', false)).toBeNull();
  });
});
