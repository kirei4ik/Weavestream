import type { LayoutSummary } from '@weavestream/shared';
import { movementDraftHref, movementPrefillValues } from './movement-prefill';

function layout(slug: string, fieldSlugs: string[]): LayoutSummary {
  return {
    id: 'layout-move',
    name: 'Movement',
    slug,
    icon: 'link',
    color: '#000',
    isActive: true,
    version: 1,
    position: 0,
    archivedAt: null,
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    fields: fieldSlugs.map((fieldSlug, index) => ({
      id: `f-${index}`,
      slug: fieldSlug,
      name: fieldSlug,
      fieldType: 'TEXT',
      position: index,
      isRequired: false,
      isUniquePerCompany: false,
      visibleToClients: false,
      isPrimary: false,
      showInTable: false,
      options: {},
      archivedAt: null,
    })),
  };
}

const movement = layout('movement', [
  'kind',
  'computer',
  'office',
  'peripheral',
  'server',
  'network',
  'nas',
  'previous_user',
  'origin',
]);

describe('movement prefill', () => {
  it('fills the device field, previous employee and origin from the card', () => {
    expect(
      movementPrefillValues(
        {
          id: 'asset-1',
          layoutSlug: 'computer',
          archivedAt: null,
          fieldValues: { employee: ['emp-1'], location: ['loc-1'], model: 'X' },
        },
        movement,
      ),
    ).toEqual({
      computer: ['asset-1'],
      previous_user: ['emp-1'],
      origin: ['loc-1'],
    });
  });

  it('omits absent references and works for all six equipment types', () => {
    for (const slug of ['computer', 'office', 'peripheral', 'server', 'network', 'nas']) {
      expect(
        movementPrefillValues(
          { id: 'asset-1', layoutSlug: slug, archivedAt: null, fieldValues: {} },
          movement,
        ),
      ).toEqual({ [slug]: ['asset-1'] });
    }
  });

  it('refuses archived, non-equipment, wrong-layout or missing-field sources', () => {
    expect(
      movementPrefillValues(
        { id: 'a', layoutSlug: 'computer', archivedAt: '2026-01-01T00:00:00Z', fieldValues: {} },
        movement,
      ),
    ).toBeNull();
    expect(
      movementPrefillValues(
        { id: 'a', layoutSlug: 'location', archivedAt: null, fieldValues: {} },
        movement,
      ),
    ).toBeNull();
    expect(
      movementPrefillValues(
        { id: 'a', layoutSlug: 'computer', archivedAt: null, fieldValues: {} },
        layout('computer', ['kind']),
      ),
    ).toBeNull();
    expect(
      movementPrefillValues(
        { id: 'a', layoutSlug: 'computer', archivedAt: null, fieldValues: {} },
        layout('movement', ['kind', 'previous_user']),
      ),
    ).toBeNull();
  });

  it('builds the draft URL with the layout and source asset', () => {
    expect(movementDraftHref('co-1', 'asset-1', 'layout-move')).toBe(
      '/admin/companies/co-1/assets/new?layout=layout-move&prefillFrom=asset-1',
    );
  });
});
