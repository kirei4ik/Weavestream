/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type {
  AssetSummary,
  LayoutFieldSummary,
  LayoutSummary,
} from '@weavestream/shared';
import { AssetsTable } from './assets-table';
import { ToastProvider } from '../../../../../components/ui';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn(), replace: jest.fn() }),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
jest.mock('../../../../../lib/api', () => ({
  apiFetch: jest.fn(),
}));

const baseField: LayoutFieldSummary = {
  id: 'f-url',
  name: 'Admin URL',
  slug: 'admin-url',
  fieldType: 'URL',
  position: 1,
  isRequired: false,
  isUniquePerCompany: false,
  visibleToClients: true,
  isPrimary: false,
  showInTable: true,
  options: {},
  archivedAt: null,
};

const inventoryField: LayoutFieldSummary = {
  ...baseField,
  id: 'f-inventory',
  name: 'Inventory number',
  slug: 'inventory_no',
  position: 0,
};

function makeLayout(id: string, slug: string, fields: LayoutFieldSummary[]): LayoutSummary {
  return {
    id,
    name: slug,
    slug,
    icon: 'server',
    color: '#3b6ef5',
    isActive: true,
    version: 1,
    position: 0,
    archivedAt: null,
    createdBy: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    fields,
  };
}

function makeRow(id: string, name: string, layout: LayoutSummary, archivedAt: string | null = null): AssetSummary {
  return {
    id,
    companyId: 'co-1',
    assetLayoutId: layout.id,
    layoutName: layout.name,
    layoutSlug: layout.slug,
    layoutIcon: layout.icon,
    layoutColor: layout.color,
    name,
    externalId: null,
    externalSource: null,
    lastSyncedAt: null,
    syncedFieldIds: [],
    syncSources: [],
    provenance: [],
    archivedAt,
    createdBy: null,
    updatedBy: null,
    createdByUser: null,
    updatedByUser: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
    fieldValues: {},
    fields: [],
    references: {},
    isStarred: false,
  };
}

const devices = makeLayout('l-devices', 'custom_devices', [baseField, inventoryField]);
const people = makeLayout('l-people', 'people', [baseField]);

function renderTable(rows: AssetSummary[], layouts: LayoutSummary[]) {
  return render(
    <ToastProvider>
      <AssetsTable
        companyId="co-1"
        rows={rows}
        passwords={[]}
        layouts={layouts}
        searchTerms={[]}
        layoutId=""
        includeArchived={false}
        fieldFilters={{}}
        canManage={false}
        viewerId="user-1"
        presenceFilters={{}}
        sort={null}
        columnSlugs={[]}
      />
    </ToastProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.open = jest.fn();
});

describe('AssetsTable cross-layout filters', () => {
  it('offers a location filter even when only some layouts define it', () => {
    const location: LayoutFieldSummary = {
      ...baseField,
      id: 'f-location',
      name: 'Location',
      slug: 'location',
      fieldType: 'ASSET_REFERENCE',
      options: { targetLayoutId: 'l-locations' },
    };
    const devicesWithLocation = makeLayout('l-devices', 'custom_devices', [
      baseField,
      inventoryField,
      location,
    ]);
    renderTable([makeRow('a-1', 'Laptop', devicesWithLocation)], [devicesWithLocation, people]);
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByRole('option', { name: 'Location' })).toBeInTheDocument();
  });
});

describe('AssetsTable label printing', () => {
  it('hides print when the selected layout has no active inventory_no', () => {
    renderTable([makeRow('a-1', 'Alice', people)], [devices, people]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alice' }));
    expect(screen.queryByRole('button', { name: 'Печать этикеток' })).toBeNull();
  });

  it('offers print for an arbitrary layout slug with active inventory_no', () => {
    renderTable([makeRow('a-1', 'Laptop', devices)], [devices, people]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Laptop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Печать этикеток' }));
    expect(window.open).toHaveBeenCalledWith(
      '/admin/companies/co-1/assets/labels?ids=a-1&auto=1',
      '_blank',
      'noopener',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Лист наклеивания' }));
    expect(window.open).toHaveBeenCalledWith(
      '/admin/companies/co-1/assets/labels?ids=a-1&sheet=worklist&auto=1',
      '_blank',
      'noopener',
    );
  });

  it('keeps print in a mixed selection and does not offer it for archived-only rows', () => {
    const rows = [
      makeRow('a-1', 'Laptop', devices),
      makeRow('a-2', 'Alice', people),
      makeRow('a-3', 'Old laptop', devices, '2026-07-03T00:00:00.000Z'),
    ];
    const { rerender } = renderTable(rows, [devices, people]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Laptop' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alice' }));
    expect(screen.getByRole('button', { name: 'Печать этикеток' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    rerender(
      <ToastProvider>
        <AssetsTable
          companyId="co-1"
          rows={rows}
          passwords={[]}
          layouts={[devices, people]}
          searchTerms={[]}
          layoutId=""
          includeArchived
          fieldFilters={{}}
          canManage={false}
          viewerId="user-1"
          presenceFilters={{}}
          sort={null}
          columnSlugs={[]}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Old laptop' }));
    expect(screen.queryByRole('button', { name: 'Печать этикеток' })).toBeNull();
  });
});
