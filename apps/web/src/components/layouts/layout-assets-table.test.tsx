/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  AssetSummary,
  LayoutFieldSummary,
  LayoutSummary,
} from '@weavestream/shared';
import { LayoutAssetsTable } from './layout-assets-table';
import { TimezoneProvider } from '../../lib/timezone-context';
import { ToastProvider } from '../ui';
import { apiFetch, downloadApiFile } from '../../lib/api';

jest.mock('../../lib/api', () => ({
  downloadApiFile: jest.fn(async () => ({ ok: true, truncated: false })),
  apiFetch: jest.fn(),
}));

const push = jest.fn();
const replace = jest.fn();

/**
 * `useTransition` runs the callback at once and reports `navigating` as
 * its pending flag. With the flag true, the table sees a navigation
 * still in flight, as Next reports until a pushed URL lands.
 */
const mockTransition = { navigating: false };
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useTransition: () => [mockTransition.navigating, (fn: () => void) => fn()],
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: jest.fn(), replace }),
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
jest.mock('../../lib/timezone-context', () => {
  const Stamp = ({ value }: { value: unknown }) => <span>{String(value)}</span>;
  // Keep the real provider, `useTimezone` and `FormattedFieldDateTime`: the
  // DATETIME sort test depends on the viewer's zone.
  return {
    ...jest.requireActual('../../lib/timezone-context'),
    FormattedCalendarDate: Stamp,
    FormattedDateTime: Stamp,
  };
});

const urlField: LayoutFieldSummary = {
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

const layout: LayoutSummary = {
  id: 'l-1',
  name: 'Devices',
  slug: 'devices',
  icon: 'server',
  color: '#3b6ef5',
  isActive: true,
  version: 1,
  position: 0,
  archivedAt: null,
  createdBy: null,
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
  fields: [urlField],
};

const inventoryNoField: LayoutFieldSummary = {
  ...urlField,
  id: 'f-inventory',
  name: 'Inventory number',
  slug: 'inventory_no',
  position: 0,
};

const labelStatusField: LayoutFieldSummary = {
  ...urlField,
  id: 'f-label-status',
  name: 'Label status',
  slug: 'label_status',
  position: 4,
};

function makeRow(id: string, name: string, url: string): AssetSummary {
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
    archivedAt: null,
    createdBy: null,
    updatedBy: null,
    createdByUser: null,
    updatedByUser: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
    fieldValues: { 'admin-url': url },
    fields: [],
    references: {},
    isStarred: false,
  };
}

function renderTable(
  rows: AssetSummary[],
  overrides: Partial<
    Pick<
      React.ComponentProps<typeof LayoutAssetsTable>,
      'searchTerms' | 'includeArchived' | 'canManage' | 'exportCompanyId'
    >
  > = {},
) {
  return render(
    <ToastProvider>
      <LayoutAssetsTable
        basePath="/admin/companies/co-1"
        layout={layout}
        rows={rows}
        searchTerms={overrides.searchTerms ?? []}
        includeArchived={overrides.includeArchived ?? false}
        canManage={overrides.canManage ?? false}
        exportCompanyId={overrides.exportCompanyId}
      />
    </ToastProvider>,
  );
}

describe('LayoutAssetsTable URL cell', () => {
  // Row-name and "open" cells legitimately contain internal links, so
  // every assertion is scoped to the URL cell's own text node.
  it('links a scheme-less value via safeExternalHref instead of a relative route', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')]);
    const cellLink = screen.getByText('example.com').closest('a');
    expect(cellLink).not.toBeNull();
    expect(cellLink).toHaveAttribute('href', 'https://example.com/');
    expect(cellLink).toHaveAttribute('target', '_blank');
    expect(cellLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('never produces a data: link — the value renders as plain text', () => {
    const { container } = renderTable([
      makeRow('a-2', 'Beta', 'data:text/html,hi'),
    ]);
    expect(screen.getByText('data:text/html,hi').closest('a')).toBeNull();
    expect(container.querySelector('a[href^="data:"]')).toBeNull();
  });

  it('renders — for a whitespace-only value, with no anchor', () => {
    renderTable([makeRow('a-3', 'Gamma', '   ')]);
    expect(screen.getByText('—').closest('a')).toBeNull();
  });
});

describe('LayoutAssetsTable filters', () => {
  beforeEach(() => {
    push.mockClear();
    replace.mockClear();
  });

  it('keeps filter controls available when a server-side filter has no matches', () => {
    renderTable([], { searchTerms: ['missing'], includeArchived: true });

    expect(screen.getByPlaceholderText('Add a search term…')).toHaveValue('');
    expect(screen.getByText('search: missing')).toBeInTheDocument();
    expect(screen.getByText('incl. archived')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide archived' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'clear all' })).toBeInTheDocument();
    expect(screen.getByText('No Devices match the current filters.')).toBeInTheDocument();
  });

  it('clears all URL-backed filters without reloading', () => {
    renderTable([], { searchTerms: ['missing'], includeArchived: true });

    fireEvent.click(screen.getByRole('button', { name: 'clear all' }));

    expect(push).toHaveBeenCalledWith('/admin/companies/co-1/layouts/devices');
  });

  it('stacks a new search term as a pill and clears the box (#99)', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')], { searchTerms: ['dell'] });
    const box = screen.getByPlaceholderText('Add a search term…');

    fireEvent.change(box, { target: { value: ' 10.2.4 ' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    // An added term edits the active search: it replaces the history
    // entry, so Back removes the whole search.
    expect(replace).toHaveBeenCalledWith('/admin/companies/co-1/layouts/devices?q=dell&q=10.2.4');
    expect(push).not.toHaveBeenCalled();
    expect(box).toHaveValue('');
  });

  it('ignores a blank or repeated term and never commits on blur', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')], { searchTerms: ['dell'] });
    const box = screen.getByPlaceholderText('Add a search term…');

    fireEvent.change(box, { target: { value: 'DELL' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: '   ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'typed only' } });
    fireEvent.blur(box);

    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('removes one search pill and keeps the others', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')], {
      searchTerms: ['dell', 'lab', 'rack 4'],
      includeArchived: true,
    });

    const pill = screen.getByText('search: lab').closest('span')!;
    fireEvent.click(within(pill).getByRole('button', { name: 'Remove filter' }));

    expect(replace).toHaveBeenCalledWith(
      '/admin/companies/co-1/layouts/devices?q=dell&q=rack+4&archived=1',
    );
  });

  it('keeps a term entered while the previous search is still navigating', () => {
    // Next keeps the push transition pending until the new URL lands, so
    // the URL (the `searchTerms` prop) still has no terms here.
    mockTransition.navigating = true;
    try {
      renderTable([makeRow('a-1', 'Alpha', 'example.com')]);
      const box = screen.getByPlaceholderText('Search Devices…');

      fireEvent.change(box, { target: { value: 'dell' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      fireEvent.change(box, { target: { value: 'lab' } });
      fireEvent.keyDown(box, { key: 'Enter' });

      // The 1st term starts the search (a new history entry); the 2nd
      // edits it (replaces that entry).
      expect(push).toHaveBeenCalledTimes(1);
      expect(push).toHaveBeenCalledWith('/admin/companies/co-1/layouts/devices?q=dell');
      expect(replace).toHaveBeenLastCalledWith('/admin/companies/co-1/layouts/devices?q=dell&q=lab');
      expect(screen.getByText('search: dell')).toBeInTheDocument();
      expect(screen.getByText('search: lab')).toBeInTheDocument();
    } finally {
      mockTransition.navigating = false;
    }
  });

  it('forgets pushed terms once navigation settles, so a later navigation cannot bring them back', () => {
    const rows = [makeRow('a-1', 'Alpha', 'example.com')];
    const table = (navigating: boolean) => {
      mockTransition.navigating = navigating;
      return (
        <LayoutAssetsTable
          basePath="/admin/companies/co-1"
          layout={layout}
          rows={rows}
          searchTerms={[]}
          includeArchived={false}
          canManage={false}
        />
      );
    };
    try {
      // Search for `dell` while a navigation is in flight.
      const { rerender } = render(table(true));
      const box = screen.getByPlaceholderText('Search Devices…');
      fireEvent.change(box, { target: { value: 'dell' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(screen.getByText('search: dell')).toBeInTheDocument();

      // Navigation settles; then Back leaves a URL with no terms.
      rerender(table(false));
      // A later navigation (for example removing another pill) starts.
      rerender(table(true));

      expect(screen.queryByText('search: dell')).not.toBeInTheDocument();
      fireEvent.change(box, { target: { value: 'lab' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(push).toHaveBeenLastCalledWith('/admin/companies/co-1/layouts/devices?q=lab');
    } finally {
      mockTransition.navigating = false;
    }
  });

  it('follows the URL again once navigation settles', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')]);
    const box = screen.getByPlaceholderText('Search Devices…');

    // The mocked push never changes the URL and the transition is not
    // pending, so the URL's empty term list is what the next push uses.
    fireEvent.change(box, { target: { value: 'dell' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'lab' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(push).toHaveBeenLastCalledWith('/admin/companies/co-1/layouts/devices?q=lab');
  });

  it('removes the last search pill on Backspace in an empty box', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')], { searchTerms: ['dell', 'lab'] });

    fireEvent.keyDown(screen.getByPlaceholderText('Add a search term…'), { key: 'Backspace' });

    expect(replace).toHaveBeenCalledWith('/admin/companies/co-1/layouts/devices?q=dell');
  });

  it('retains the dedicated creation state for an unfiltered empty layout', () => {
    renderTable([], { canManage: true });

    expect(screen.getByText('No Devices yet for this company.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New Devices' })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search Devices…')).not.toBeInTheDocument();
  });
});

describe('LayoutAssetsTable column header filters', () => {
  const tagsField: LayoutFieldSummary = {
    ...urlField,
    id: 'f-tags',
    name: 'Labels',
    slug: 'labels',
    fieldType: 'TAGS',
    position: 3,
    showInTable: true,
  };

  beforeEach(() => {
    push.mockClear();
    replace.mockClear();
    window.localStorage.clear();
  });

  function renderServerList(
    fieldFilters: Record<string, string>,
    fields: LayoutFieldSummary[] = [urlField, tagsField],
  ) {
    render(
      <ToastProvider>
        <LayoutAssetsTable
          basePath="/admin/companies/co-1"
          layout={{ ...layout, fields }}
          rows={[makeRow('a-1', 'Alpha', 'https://old.example')]}
          searchTerms={['dell']}
          includeArchived={false}
          canManage={false}
          serverList={{
            viewerId: 'user-1',
            companyId: 'co-1',
            fieldFilters,
            presenceFilters: {},
            sort: null,
            columnSlugs: [],
          }}
        />
      </ToastProvider>,
    );
  }

  it('filters one visible column without dropping search, another filter, or inventing a cursor', () => {
    renderServerList({ site: 'hq', 'admin-url': 'https://old.example' });
    push.mockClear();
    const header = screen.getByRole('columnheader', { name: /Admin URL/ });
    expect(within(header).queryByRole('button', { name: /Фильтр столбца Labels/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Фильтр столбца Labels/ })).toBeNull();

    fireEvent.click(within(header).getByRole('button', { name: 'Admin URL' }));
    const sorted = String(push.mock.calls.at(-1)?.[0]);
    expect(sorted).toContain('sort=admin-url');
    expect(sorted).toContain('dir=asc');
    expect(sorted).toContain('field.site=hq');
    expect(sorted).not.toContain('cursor');

    fireEvent.click(within(header).getByRole('button', { name: 'Фильтр столбца Admin URL, задан' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Значение' }), {
      target: { value: 'https://a.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    const applied = String(push.mock.calls.at(-1)?.[0]);
    expect(applied).toContain('q=dell');
    expect(applied).toContain('field.site=hq');
    expect(applied).toContain('field.admin-url=https%3A%2F%2Fa.example');
    expect(applied).not.toContain('cursor');
    expect(screen.getByText('site: hq')).toBeInTheDocument();

    fireEvent.click(within(header).getByRole('button', { name: 'Фильтр столбца Admin URL, задан' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    const cleared = String(push.mock.calls.at(-1)?.[0]);
    expect(cleared).toContain('field.site=hq');
    expect(cleared).toContain('q=dell');
    expect(cleared).not.toContain('field.admin-url');
    expect(cleared).not.toContain('cursor');
  });
});

describe('LayoutAssetsTable DATETIME sorting', () => {
  // Issue #98 review: a zone-less value is wall-clock time and an instant
  // shows in the viewer's zone, so the sort must follow the displayed time.
  // For a Los Angeles viewer `20:00Z` shows as 01:00 PM and must sort before
  // the zone-less `15:00` (03:00 PM), although it is the later instant.
  const whenField: LayoutFieldSummary = {
    ...urlField,
    id: 'f-when',
    name: 'Installed',
    slug: 'installed',
    fieldType: 'DATETIME',
    position: 2,
  };
  const whenLayout: LayoutSummary = { ...layout, fields: [urlField, whenField] };

  function whenRow(id: string, name: string, installed: string): AssetSummary {
    const row = makeRow(id, name, 'example.com');
    return { ...row, fieldValues: { ...row.fieldValues, installed } };
  }

  function displayedTimes(): string[] {
    return screen
      .getAllByText(/^Jul 1, 2026, /)
      .map((el) => el.textContent ?? '');
  }

  it('sorts mixed zone-less and zoned values in displayed order', () => {
    render(
      <TimezoneProvider timezone="America/Los_Angeles">
        <LayoutAssetsTable
          basePath="/admin/companies/co-1"
          layout={whenLayout}
          rows={[
            whenRow('a-1', 'Wall clock', '2026-07-01T15:00'),
            whenRow('a-2', 'Instant', '2026-07-01T20:00:00Z'),
            whenRow('a-3', 'Earlier wall clock', '2026-07-01T14:59'),
          ]}
          searchTerms={[]}
          includeArchived={false}
          canManage={false}
        />
      </TimezoneProvider>,
    );

    const header = screen.getByRole('columnheader', { name: /Installed/ });
    fireEvent.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(displayedTimes()).toEqual([
      'Jul 1, 2026, 01:00 PM',
      'Jul 1, 2026, 02:59 PM',
      'Jul 1, 2026, 03:00 PM',
    ]);

    fireEvent.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(displayedTimes()).toEqual([
      'Jul 1, 2026, 03:00 PM',
      'Jul 1, 2026, 02:59 PM',
      'Jul 1, 2026, 01:00 PM',
    ]);
  });
});

describe('LayoutAssetsTable CSV export', () => {
  const download = downloadApiFile as jest.MockedFunction<typeof downloadApiFile>;
  beforeEach(() => download.mockClear());

  it('shows no Export control without exportCompanyId (the portal)', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')]);
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });

  it('puts Export right after Show archived', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')], { exportCompanyId: 'co-1' });
    const archived = screen.getByRole('button', { name: 'Show archived' });
    const exportBtn = screen.getByRole('button', { name: 'Export' });
    expect(archived.nextElementSibling).toBe(exportBtn);
  });

  it.each([
    ['Visible columns (CSV)', 'table'],
    ['All fields (CSV)', 'all'],
  ])('%s requests the export with the active filters', async (label, mode) => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')], {
      exportCompanyId: 'co-1',
      searchTerms: ['dell', '10.2'],
      includeArchived: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
    });

    expect(download).toHaveBeenCalledTimes(1);
    const [path, filename] = download.mock.calls[0]!;
    const url = new URL(path, 'http://x');
    expect(url.pathname).toBe('/companies/co-1/assets/export');
    expect(url.searchParams.get('layout')).toBe('l-1');
    expect(url.searchParams.get('columns')).toBe(mode);
    expect(url.searchParams.getAll('q')).toEqual(['dell', '10.2']);
    expect(url.searchParams.get('includeArchived')).toBe('true');
    expect(url.searchParams.has('tag')).toBe(false);
    expect(filename).toMatch(/^devices-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('passes the active tag filter', async () => {
    const tagField: LayoutFieldSummary = {
      ...urlField,
      id: 'f-tags',
      name: 'Tags',
      slug: 'tags',
      fieldType: 'TAGS',
      position: 2,
      showInTable: false,
    };
    const row = makeRow('a-1', 'Alpha', 'example.com');
    row.fieldValues = { ...row.fieldValues, tags: [{ id: 't-1', name: 'Prod' }] };
    render(
      <ToastProvider>
        <LayoutAssetsTable
          basePath="/admin/companies/co-1"
          layout={{ ...layout, fields: [urlField, tagField] }}
          rows={[row]}
          searchTerms={[]}
          includeArchived={false}
          canManage={false}
          exportCompanyId="co-1"
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Filter by tag/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Prod' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Visible columns (CSV)' }));
    });
    const url = new URL(download.mock.calls[0]![0], 'http://x');
    expect(url.searchParams.get('tag')).toBe('t-1');
  });

  it('disables the export rows when no rows show', () => {
    renderTable([], { exportCompanyId: 'co-1', searchTerms: ['missing'] });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.getByRole('menuitem', { name: 'Visible columns (CSV)' })).toBeDisabled();
  });
});

describe('LayoutAssetsTable bulk selection', () => {
  const fetchMock = apiFetch as jest.Mock;
  const serverList = {
    viewerId: 'user-1',
    companyId: 'co-1',
    fieldFilters: {} as Record<string, string>,
    presenceFilters: {} as Record<string, 'empty' | 'filled'>,
    sort: null,
    columnSlugs: [] as string[],
  };

  type AdminOverrides = {
    canManage?: boolean;
    searchTerms?: string[];
    layoutId?: string;
    fields?: LayoutFieldSummary[];
    includeArchived?: boolean;
    fieldFilters?: Record<string, string>;
    presenceFilters?: Record<string, 'empty' | 'filled'>;
  };

  function adminTableElement(
    rows: AssetSummary[],
    overrides: AdminOverrides = {},
  ) {
    return (
      <ToastProvider>
        <LayoutAssetsTable
          basePath="/admin/companies/co-1"
          layout={{
            ...layout,
            id: overrides.layoutId ?? layout.id,
            fields: overrides.fields ?? layout.fields,
          }}
          rows={rows}
          searchTerms={overrides.searchTerms ?? []}
          includeArchived={overrides.includeArchived ?? false}
          canManage={overrides.canManage ?? false}
          exportCompanyId="co-1"
          serverList={{
            ...serverList,
            fieldFilters: overrides.fieldFilters ?? serverList.fieldFilters,
            presenceFilters: overrides.presenceFilters ?? serverList.presenceFilters,
          }}
        />
      </ToastProvider>
    );
  }

  function renderAdmin(rows: AssetSummary[], overrides: AdminOverrides = {}) {
    return render(adminTableElement(rows, overrides));
  }

  beforeEach(() => {
    fetchMock.mockReset();
    window.open = jest.fn();
    if (typeof window.matchMedia !== 'function') {
      window.matchMedia = ((query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      })) as unknown as typeof window.matchMedia;
    }
  });

  it('hides selection on the portal list', () => {
    renderTable([makeRow('a-1', 'Alpha', 'example.com')]);
    expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();
  });

  it('selects with the mouse and the keyboard, then clears', () => {
    renderAdmin([makeRow('a-1', 'Alpha', 'example.com'), makeRow('a-2', 'Beta', 'example.com')]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
    const beta = screen.getByRole('checkbox', { name: 'Select Beta' });
    beta.focus();
    fireEvent.keyDown(beta, { key: ' ' });
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent('2 selected');

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
  });

  it('keeps archive, restore and delete behind write access', () => {
    const archived = { ...makeRow('a-2', 'Beta', 'example.com'), archivedAt: '2026-07-03T00:00:00.000Z' };
    renderAdmin([makeRow('a-1', 'Alpha', 'example.com'), archived], {
      canManage: false,
      fields: [urlField, inventoryNoField],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible' }));
    expect(screen.getByRole('button', { name: 'Печать этикеток' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Copy to…' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete forever' })).toBeNull();
  });

  it('archives only the visible checked ids', async () => {
    fetchMock.mockResolvedValue({ ok: true, data: { ok: ['a-1'], failed: [] } });
    const hidden = makeRow('a-2', 'Hidden', 'example.com');
    const { rerender } = renderAdmin([makeRow('a-1', 'Alpha', 'example.com'), hidden], { canManage: true });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible' }));

    rerender(
      <ToastProvider>
        <LayoutAssetsTable
          basePath="/admin/companies/co-1"
          layout={layout}
          rows={[makeRow('a-1', 'Alpha', 'example.com')]}
          searchTerms={['alpha']}
          includeArchived={false}
          canManage
          exportCompanyId="co-1"
          serverList={serverList}
        />
      </ToastProvider>,
    );
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(path).toBe('/companies/co-1/assets/bulk/archive');
    expect(JSON.parse(init.body)).toEqual({ ids: ['a-1'] });
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
  });

  it('prints the visible checked ids and resets when the tag filter changes', () => {
    const tagField: LayoutFieldSummary = {
      ...urlField,
      id: 'f-tags',
      name: 'Tags',
      slug: 'tags',
      fieldType: 'TAGS',
      position: 2,
      showInTable: false,
    };
    const alpha = makeRow('a-1', 'Alpha', 'example.com');
    alpha.fieldValues = { ...alpha.fieldValues, tags: [{ id: 't-1', name: 'Prod' }] };
    const beta = makeRow('a-2', 'Beta', 'example.com');
    render(
      <ToastProvider>
        <LayoutAssetsTable
          basePath="/admin/companies/co-1"
          layout={{ ...layout, fields: [urlField, tagField, inventoryNoField] }}
          rows={[alpha, beta]}
          searchTerms={[]}
          includeArchived={false}
          canManage={false}
          serverList={serverList}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible' }));
    fireEvent.click(screen.getByRole('button', { name: 'Печать этикеток' }));
    expect(window.open).toHaveBeenCalledWith(
      '/admin/companies/co-1/assets/labels?ids=a-1%2Ca-2&auto=1',
      '_blank',
      'noopener,noreferrer',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Лист наклеивания' }));
    expect(window.open).toHaveBeenCalledWith(
      '/admin/companies/co-1/assets/labels?ids=a-1%2Ca-2&sheet=worklist&auto=1',
      '_blank',
      'noopener,noreferrer',
    );

    fireEvent.click(screen.getByRole('button', { name: /Filter by tag/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Prod' }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    expect(screen.queryByText('Beta')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Печать этикеток' }));
    expect(window.open).toHaveBeenLastCalledWith(
      '/admin/companies/co-1/assets/labels?ids=a-1&auto=1',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('hides label printing when the layout has no active inventory_no field', () => {
    renderAdmin([makeRow('a-1', 'Alpha', 'example.com')], {
      fields: [urlField, { ...inventoryNoField, archivedAt: '2026-07-01T00:00:00.000Z' }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible' }));
    expect(screen.queryByRole('button', { name: 'Печать этикеток' })).toBeNull();
  });

  it('offers label printing for an arbitrary layout slug that has inventory_no', () => {
    renderAdmin([makeRow('a-1', 'Alpha', 'example.com')], {
      fields: [urlField, inventoryNoField],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible' }));
    expect(screen.getByRole('button', { name: 'Печать этикеток' })).toBeEnabled();
  });

  it('hides label fields from column chooser and filters without active inventory_no', () => {
    const { rerender } = renderAdmin([makeRow('a-1', 'Alpha', 'example.com')], {
      fields: [urlField, labelStatusField],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
    expect(screen.queryByRole('checkbox', { name: 'Show Label status' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.queryByRole('option', { name: 'Label status' })).toBeNull();

    rerender(
      <ToastProvider>
        <LayoutAssetsTable
          basePath="/admin/companies/co-1"
          layout={{ ...layout, fields: [urlField, labelStatusField, inventoryNoField] }}
          rows={[makeRow('a-1', 'Alpha', 'example.com')]}
          searchTerms={[]}
          includeArchived={false}
          canManage={false}
          serverList={serverList}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
    expect(screen.getByRole('checkbox', { name: 'Show Label status' })).toBeInTheDocument();
  });

  it('shows a checkbox on the phone card', () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
      onchange: null,
    })) as unknown as typeof window.matchMedia;
    try {
      renderAdmin([makeRow('a-1', 'Alpha', '   ')]);
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      expect(screen.getByRole('checkbox', { name: 'Select Alpha' })).toBeInTheDocument();
      expect(screen.queryByRole('columnheader')).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });

  it('toggles row and select-all checkboxes with Enter', () => {
    renderAdmin([
      makeRow('a-1', 'Alpha', 'example.com'),
      makeRow('a-2', 'Beta', 'example.com'),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));

    const selectAll = screen.getByRole('checkbox', { name: 'Select all visible' });
    selectAll.focus();
    fireEvent.keyDown(selectAll, { key: 'Enter' });
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent(
      '2 selected',
    );

    const alpha = screen.getByRole('checkbox', { name: 'Select Alpha' });
    alpha.focus();
    fireEvent.keyDown(alpha, { key: 'Enter' });
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent(
      '1 selected',
    );
  });

  it('clears selection when search, archive, field, presence or layout changes', () => {
    const rows = [makeRow('a-1', 'Alpha', 'example.com')];
    const { rerender } = renderAdmin(rows);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));

    const selectAlpha = () => {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
      expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent(
        '1 selected',
      );
    };
    const expectCleared = () => {
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    };

    selectAlpha();
    rerender(adminTableElement(rows, { searchTerms: ['alpha'] }));
    expectCleared();
    selectAlpha();

    rerender(adminTableElement(rows, { searchTerms: ['alpha'], includeArchived: true }));
    expectCleared();
    selectAlpha();

    rerender(
      adminTableElement(rows, {
        searchTerms: ['alpha'],
        includeArchived: true,
        fieldFilters: { site: 'hq' },
      }),
    );
    expectCleared();
    selectAlpha();

    rerender(
      adminTableElement(rows, {
        searchTerms: ['alpha'],
        includeArchived: true,
        fieldFilters: { site: 'hq' },
        presenceFilters: { owner: 'filled' },
      }),
    );
    expectCleared();
    selectAlpha();

    rerender(
      adminTableElement(rows, {
        searchTerms: ['alpha'],
        includeArchived: true,
        fieldFilters: { site: 'hq' },
        presenceFilters: { owner: 'filled' },
        layoutId: 'l-2',
      }),
    );
    expectCleared();
  });

  it('tracks active and archived counts in a mixed selection', () => {
    const archived = {
      ...makeRow('a-2', 'Beta', 'example.com'),
      archivedAt: '2026-07-03T00:00:00.000Z',
    };
    renderAdmin([makeRow('a-1', 'Alpha', 'example.com'), archived], {
      canManage: true,
      includeArchived: true,
      fields: [urlField, inventoryNoField],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible' }));

    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    expect(bar).toHaveTextContent('2 selected');
    expect(bar).toHaveTextContent(/1 active, 1 archived/);
    expect(screen.getByRole('button', { name: 'Archive' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete forever' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Copy to…' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Печать этикеток' })).toBeEnabled();
  });

  it('restores an archived row and clears the selection', async () => {
    fetchMock.mockResolvedValue({ ok: true, data: { ok: ['a-2'], failed: [] } });
    const archived = {
      ...makeRow('a-2', 'Beta', 'example.com'),
      archivedAt: '2026-07-03T00:00:00.000Z',
    };
    renderAdmin([makeRow('a-1', 'Alpha', 'example.com'), archived], {
      canManage: true,
      includeArchived: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Beta' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(path).toBe('/companies/co-1/assets/bulk/restore');
    expect(JSON.parse(init.body)).toEqual({ ids: ['a-2'] });
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    expect(screen.getByText('Restored 1 asset.')).toBeInTheDocument();
  });

  it('keeps the archived row selected when restore stops on a network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const archived = {
      ...makeRow('a-2', 'Beta', 'example.com'),
      archivedAt: '2026-07-03T00:00:00.000Z',
    };
    renderAdmin([archived], { canManage: true, includeArchived: true });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Beta' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent(
      '1 selected',
    );
    expect(
      screen.getByText('Bulk restore stopped — check your connection.'),
    ).toBeInTheDocument();
  });

  it('confirms purge with the typed word before submitting archived ids', async () => {
    fetchMock.mockResolvedValue({ ok: true, data: { ok: ['a-2'], failed: [] } });
    const archived = {
      ...makeRow('a-2', 'Beta', 'example.com'),
      archivedAt: '2026-07-03T00:00:00.000Z',
    };
    renderAdmin([makeRow('a-1', 'Alpha', 'example.com'), archived], {
      canManage: true,
      includeArchived: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Beta' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
    const dialog = screen.getByRole('dialog', {
      name: 'Permanently delete 1 archived asset?',
    });
    const confirm = within(dialog).getByRole('button', { name: 'Delete forever' });
    expect(confirm).toBeDisabled();

    const input = within(dialog).getByPlaceholderText('delete');
    fireEvent.change(input, { target: { value: 'delet' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(input, { target: { value: '  Delete  ' } });
    expect(confirm).toBeEnabled();

    await act(async () => {
      fireEvent.click(confirm);
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(path).toBe('/companies/co-1/assets/bulk/purge');
    expect(JSON.parse(init.body)).toEqual({ ids: ['a-2'] });
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    expect(screen.getByText('Deleted 1 asset.')).toBeInTheDocument();
  });

  it('keeps the archived row selected when purge is blocked by step-up', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      data: null,
      problem: {
        title: 'Re-authentication required',
        code: 'step_up_required',
        factor: 'password',
      },
      stepUpCancelled: true,
    });
    const archived = {
      ...makeRow('a-2', 'Beta', 'example.com'),
      archivedAt: '2026-07-03T00:00:00.000Z',
    };
    renderAdmin([archived], { canManage: true, includeArchived: true });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Beta' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }));

    const dialog = screen.getByRole('dialog', {
      name: 'Permanently delete 1 archived asset?',
    });
    fireEvent.change(within(dialog).getByPlaceholderText('delete'), {
      target: { value: 'delete' },
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete forever' }));
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent(
      '1 selected',
    );
    expect(screen.getByText('Re-authentication required')).toBeInTheDocument();
  });

  it('opens Copy to… for visible selected ids and copies through the dialog', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/companies?')) {
        return {
          ok: true,
          data: {
            items: [
              {
                id: 'co-2',
                name: 'Beta Corp',
                slug: 'beta',
                type: 'CLIENT',
                archivedAt: null,
              },
            ],
          },
        };
      }
      if (path === '/companies/co-1/assets/bulk/clone') {
        return { ok: true, data: { ok: ['a-2', 'a-3'], failed: [] } };
      }
      throw new Error(`Unexpected request ${path}`);
    });
    const alpha = makeRow('a-1', 'Alpha', 'example.com');
    const beta = makeRow('a-2', 'Beta', 'example.com');
    const gamma = makeRow('a-3', 'Gamma', 'example.com');
    const { rerender } = renderAdmin([alpha, beta, gamma]);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Beta' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Gamma' }));

    rerender(adminTableElement([beta, gamma]));
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent(
      '1 hidden not included',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy to…' }));

    const dialog = screen.getByRole('dialog', {
      name: 'Copy 2 assets to a company',
    });
    const picker = within(dialog).getByPlaceholderText('Search for a company…');
    fireEvent.focus(picker);
    const option = await screen.findByRole('button', { name: /Beta Corp/ });
    fireEvent.click(option);
    const copy = within(dialog).getByRole('button', { name: 'Copy' });
    expect(copy).toBeEnabled();

    await act(async () => {
      fireEvent.click(copy);
    });

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).toBeNull(),
    );
    const cloneCall = fetchMock.mock.calls.find(
      ([path]) => path === '/companies/co-1/assets/bulk/clone',
    ) as [string, { body: string }] | undefined;
    expect(cloneCall).toBeTruthy();
    expect(JSON.parse(cloneCall![1].body)).toEqual({
      targetCompanyId: 'co-2',
      archiveOriginal: false,
      ids: ['a-2', 'a-3'],
    });
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
  });

  it('shows label printing only while the layout inventory_no field is active', () => {
    const archivedInventory = {
      ...inventoryNoField,
      archivedAt: '2026-07-01T00:00:00.000Z',
    };
    const rows = [makeRow('a-1', 'Alpha', 'example.com')];
    const { rerender } = renderAdmin(rows, {
      fields: [urlField, archivedInventory],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
    expect(screen.queryByRole('button', { name: 'Печать этикеток' })).toBeNull();

    rerender(adminTableElement(rows, { fields: [urlField, inventoryNoField] }));
    expect(screen.getByRole('button', { name: 'Печать этикеток' })).toBeEnabled();

    rerender(adminTableElement(rows, { fields: [urlField, archivedInventory] }));
    expect(screen.queryByRole('button', { name: 'Печать этикеток' })).toBeNull();
  });

  it('archives a row selected on the phone card', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
      onchange: null,
    })) as unknown as typeof window.matchMedia;
    try {
      fetchMock.mockResolvedValue({ ok: true, data: { ok: ['a-1'], failed: [] } });
      renderAdmin([makeRow('a-1', 'Alpha', 'example.com')], { canManage: true });
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alpha' }));
      expect(
        screen.getByRole('region', { name: 'Bulk actions' }),
      ).toHaveTextContent('1 selected');

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [path, init] = fetchMock.mock.calls[0] as [string, { body: string }];
      expect(path).toBe('/companies/co-1/assets/bulk/archive');
      expect(JSON.parse(init.body)).toEqual({ ids: ['a-1'] });
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });
});
