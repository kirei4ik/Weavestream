import { confirmedVisibleIds, layoutFilterKey } from './layout-list-selection';

const base = {
  layoutId: 'layout-1',
  searchTerms: ['dell'] as const,
  includeArchived: false,
  tagId: null,
  fieldFilters: { site: 'hq' },
  presenceFilters: { owner: 'filled' as const },
};

describe('layout list selection', () => {
  it('keeps the same key when filter entries are only reordered', () => {
    const left = layoutFilterKey(base);
    const right = layoutFilterKey({
      ...base,
      fieldFilters: { site: 'hq' },
      presenceFilters: { owner: 'filled' },
    });
    expect(left).toBe(right);
  });

  it('changes the key when a filter that can hide rows changes', () => {
    const initial = layoutFilterKey(base);
    expect(layoutFilterKey({ ...base, searchTerms: ['dell', 'lab'] })).not.toBe(initial);
    expect(layoutFilterKey({ ...base, includeArchived: true })).not.toBe(initial);
    expect(layoutFilterKey({ ...base, tagId: 'tag-1' })).not.toBe(initial);
    expect(layoutFilterKey({ ...base, layoutId: 'layout-2' })).not.toBe(initial);
    expect(layoutFilterKey({ ...base, fieldFilters: {} })).not.toBe(initial);
    expect(layoutFilterKey({ ...base, presenceFilters: {} })).not.toBe(initial);
  });

  it('submits only visible checked ids, in list order', () => {
    const selected = new Set(['hidden', 'b', 'a']);
    expect(confirmedVisibleIds(['a', 'b', 'c'], selected)).toEqual(['a', 'b']);
    expect(confirmedVisibleIds(['c'], selected)).toEqual([]);
  });
});
