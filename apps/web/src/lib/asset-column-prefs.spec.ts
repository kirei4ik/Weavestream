import type { LayoutFieldSummary, LayoutSummary } from '@weavestream/shared';
import {
  fieldSortable,
  loadColumnPrefs,
  readColumnPrefs,
  saveColumnPrefs,
  sharedTabularFields,
  unionTabularFields,
} from './asset-column-prefs';

function field(partial: Pick<LayoutFieldSummary, 'id' | 'name' | 'slug' | 'fieldType'> & {
  options?: LayoutFieldSummary['options'];
  archivedAt?: string | null;
}): LayoutFieldSummary {
  return {
    position: 0,
    isRequired: false,
    isUniquePerCompany: false,
    visibleToClients: true,
    isPrimary: false,
    showInTable: true,
    options: {},
    archivedAt: null,
    ...partial,
  };
}

function layout(id: string, fields: LayoutFieldSummary[]): LayoutSummary {
  return {
    id,
    name: id,
    slug: id,
    icon: 'box',
    color: '#000',
    isActive: true,
    version: 1,
    position: 0,
    archivedAt: null,
    createdBy: null,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    fields,
  };
}

describe('readColumnPrefs', () => {
  const allowed = ['name', 'field:serial', 'updated'];

  it('hides the default columns and keeps the required name when nothing is stored', () => {
    expect(readColumnPrefs(null, allowed, ['name'], ['field:serial'])).toEqual({
      order: allowed,
      hidden: ['field:serial'],
      widths: {},
    });
  });

  it('drops unknown ids, refuses to hide name, appends new columns, and clamps width', () => {
    const raw = JSON.stringify({
      order: ['gone', 'updated', 'name'],
      hidden: ['name', 'gone', 'updated'],
      widths: { name: 10, updated: 900, 'field:serial': 120.4 },
    });
    expect(readColumnPrefs(raw, allowed, ['name'])).toEqual({
      order: ['updated', 'name', 'field:serial'],
      hidden: ['updated'],
      widths: { name: 80, updated: 800, 'field:serial': 120 },
    });
  });

  it('round-trips through a storage object', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => {
        memory.set(key, value);
      },
    };
    const prefs = { order: ['name'], hidden: [], widths: { name: 200 } };
    saveColumnPrefs(storage, 'k', prefs);
    expect(loadColumnPrefs(storage, 'k', ['name'], ['name'])).toEqual(prefs);
  });
});

describe('shared tabular fields', () => {
  const serial = field({ id: '1', name: 'Serial', slug: 'serial', fieldType: 'TEXT' });
  const statusA = field({
    id: '2',
    name: 'Status',
    slug: 'status',
    fieldType: 'DROPDOWN',
    options: { choices: [{ slug: 'v1', label: 'In office' }] },
  });
  const statusB = field({
    id: '3',
    name: 'Status',
    slug: 'status',
    fieldType: 'DROPDOWN',
    options: { choices: [{ slug: 'opt_1', label: 'In office' }] },
  });

  it('keeps a shared slug and drops a mismatched dropdown or a non-tabular field', () => {
    const file = field({ id: '4', name: 'Photo', slug: 'photo', fieldType: 'FILE' });
    const shared = sharedTabularFields([
      layout('a', [serial, statusA, file]),
      layout('b', [serial, statusB, file]),
    ]);
    expect(shared.map((item) => item.slug)).toEqual(['serial']);
  });

  it('offers a slug that exists on only some layouts for filters, but not conflicting ones', () => {
    const location = field({
      id: '5',
      name: 'Location',
      slug: 'location',
      fieldType: 'ASSET_REFERENCE',
      options: { targetLayoutId: 'layout-locations' },
    });
    const union = unionTabularFields([
      layout('a', [serial, location, statusA]),
      layout('b', [serial, statusB]),
    ]);
    expect(union.map((item) => item.slug)).toEqual(['location', 'serial']);
  });

  it('marks composites and multi-links as not sortable', () => {
    expect(fieldSortable(serial)).toBe(true);
    expect(fieldSortable(field({ id: 't', name: 'Tags', slug: 'tags', fieldType: 'TAGS' }))).toBe(false);
    expect(
      fieldSortable(
        field({
          id: 'r',
          name: 'Links',
          slug: 'links',
          fieldType: 'ASSET_REFERENCE',
          options: { multiple: true },
        }),
      ),
    ).toBe(false);
  });
});
