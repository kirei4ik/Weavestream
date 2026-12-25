'use client';

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { canShowInTable, hasActiveInventoryNoField, LABEL_FIELD_SLUGS, parseFieldDateTime, problemMessage, safeExternalHref } from '@weavestream/shared';
import type {
  AssetExportColumns,
  AssetSummary,
  FieldType,
  LayoutFieldSummary,
  LayoutSummary,
} from '@weavestream/shared';
import {
  assetColumnPrefsKey,
  fieldSortable,
  loadColumnPrefs,
  saveColumnPrefs,
  visibleColumnIds,
  type AssetColumnPrefs,
} from '../../lib/asset-column-prefs';
import { columnFilterAside } from '../assets/asset-column-filter';
import {
  AssetColumnsButton,
  AssetFiltersButton,
  containsFilterChipLabel,
  fieldFilterChange,
  fieldFilterChipLabel,
  fieldFilterClear,
  isServerFilterableField,
  presenceFilterChipLabel,
} from '../assets/asset-list-controls';
import { vaultLinkLabel } from '../../lib/vault-link';
import {
  FormattedCalendarDate,
  FormattedFieldDateTime,
  useTimezone,
} from '../../lib/timezone-context';
import { fieldDateTimeSortKey } from '../../lib/field-datetime';
import {
  DataTable,
  type DataColumn,
  FilterChipRow,
  type FilterChipItem,
  Icon,
  LayoutSwatch,
  LinkBtn,
  MenuItem,
  MobileCardRow,
  OverflowMenu,
  Tag,
  useToast,
} from '../ui';
import { downloadApiFile } from '../../lib/api';
import { RowCheck, TypeListBulkActions } from './layout-asset-bulk';
import { layoutFilterKey } from './layout-list-selection';
import { TagFilterMenu } from './tag-filter-menu';
import { compactRelative as relative } from '../../lib/relative-time';
import { editsActiveSearch, withSearchTerm } from '../../lib/search-terms';
import { usePendingSearchTerms } from '../../lib/hooks/use-pending-search-terms';

type ReferenceMap = AssetSummary['references'];

/**
 * Per-layout asset table. Columns come from the layout's field
 * configuration: primary field always leads, followed by every
 * field with `showInTable=true` in field `position` order. A
 * trailing "Updated" column is appended for reference — it lives
 * on the asset row itself, not on any field, so we can't make it
 * configurable.
 *
 * Shared between the admin (`/admin/companies/[id]/...`) and
 * portal (`/portal/[slug]/...`) shells. URL construction is
 * parameterised via `basePath` so neither side has to fork this
 * file: pass `/admin/companies/<id>` for the operator view, or
 * `/portal/<slug>` for the client view.
 *
 * Per-`FieldType` cell rendering makes the table feel "real" —
 * `BOOLEAN` becomes a check glyph, `TAGS`/`MULTISELECT` become
 * chips, `URL`/`EMAIL` become anchor tags, etc. Non-tabular types
 * (`RICH_TEXT`, `FILE`) are filtered out upstream; if one leaks
 * through it falls back to a monospace primitive so we never
 * throw from a DB-originated field the UI hasn't caught up with.
 */
export function LayoutAssetsTable({
  basePath,
  layout,
  rows,
  searchTerms,
  includeArchived,
  canManage,
  exportCompanyId,
  serverList,
}: {
  /** URL prefix for every outbound link (e.g. `/admin/companies/<id>`). */
  basePath: string;
  layout: LayoutSummary;
  rows: AssetSummary[];
  /** Stacked search terms from the URL (`?q=a&q=b`); all must match. */
  searchTerms: string[];
  includeArchived: boolean;
  canManage: boolean;
  /**
   * Company id for the CSV export. Only the admin page passes it, so the
   * portal shows no Export control.
   */
  exportCompanyId?: string;
  /**
   * Admin list: column prefs stay in this browser, and filters plus sort
   * are applied by the API before pagination. The portal omits this and
   * keeps sorting the loaded rows.
   */
  serverList?: {
    viewerId: string;
    companyId: string;
    fieldFilters: Record<string, string>;
    presenceFilters: Record<string, 'empty' | 'filled'>;
    containsFilters?: Record<string, string>;
    sort: { field: string; direction: 'asc' | 'desc' } | null;
    columnSlugs: string[];
  };
}) {
  const router = useRouter();
  const timeZone = useTimezone();
  const [navigating, startTransition] = useTransition();
  // Terms to build on: includes terms pushed but not yet in the URL.
  const [terms, rememberTerms] = usePendingSearchTerms(searchTerms, navigating);
  // The box only holds the term being typed; committed terms are pills.
  const [draft, setDraft] = useState('');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  // Admin type lists only. The portal has no serverList and no bulk bar:
  // a client must not see archive, copy or label print from this table.
  const selectionEnabled = Boolean(serverList);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const hasActiveInventoryNo = useMemo(
    () => hasActiveInventoryNoField(layout.fields),
    [layout.fields],
  );
  // Label bookkeeping fields are only meaningful for layouts that take part
  // in inventory accounting (active inventory_no); hide them from columns
  // and filters for every other layout.
  const layoutFields = useMemo(
    () =>
      hasActiveInventoryNo
        ? layout.fields
        : layout.fields.filter(
            (field) => !(LABEL_FIELD_SLUGS as readonly string[]).includes(field.slug),
          ),
    [layout.fields, hasActiveInventoryNo],
  );
  const tabularFields = useMemo(
    () => layoutFields.filter((field) => field.archivedAt == null && canShowInTable(field.fieldType)),
    [layoutFields],
  );
  const columnAllowed = useMemo(
    () => ['name', ...tabularFields.map((field) => `field:${field.slug}`), 'updated'],
    [tabularFields],
  );
  const columnHiddenByDefault = useMemo(
    () => tabularFields.filter((field) => !field.showInTable).map((field) => `field:${field.slug}`),
    [tabularFields],
  );
  const prefsKey = serverList
    ? assetColumnPrefsKey(serverList.viewerId, serverList.companyId, `layout:${layout.id}`)
    : '';
  const [columnPrefs, setColumnPrefs] = useState<AssetColumnPrefs>({
    order: columnAllowed,
    hidden: columnHiddenByDefault,
    widths: {},
  });
  const [columnPrefsLoaded, setColumnPrefsLoaded] = useState(false);
  useEffect(() => {
    if (!prefsKey) return;
    setColumnPrefs(loadColumnPrefs(window.localStorage, prefsKey, columnAllowed, ['name'], columnHiddenByDefault));
    setColumnPrefsLoaded(true);
  }, [prefsKey, columnAllowed, columnHiddenByDefault]);
  useEffect(() => {
    if (!prefsKey || !columnPrefsLoaded) return;
    saveColumnPrefs(window.localStorage, prefsKey, columnPrefs);
  }, [prefsKey, columnPrefsLoaded, columnPrefs]);

  const columns = useMemo(() => {
    const primary = layoutFields.find((f) => f.isPrimary);
    if (!serverList) {
      const extras = layoutFields
        .filter((f) => f.showInTable && !f.isPrimary)
        .sort((a, b) => a.position - b.position);
      return { primary, extras };
    }
    const visible = new Set(visibleColumnIds(columnPrefs, columnAllowed, ['name']));
    const extras = columnPrefs.order
      .filter((id) => id.startsWith('field:') && visible.has(id))
      .map((id) => tabularFields.find((field) => `field:${field.slug}` === id))
      .filter((field): field is LayoutFieldSummary => Boolean(field));
    return { primary, extras };
  }, [layoutFields, serverList, columnPrefs, columnAllowed, tabularFields]);

  // TAGS field slugs on this layout. The filter is only meaningful when
  // the layout actually has at least one TAGS field, otherwise we don't
  // surface the dropdown at all.
  const tagFieldSlugs = useMemo(
    () =>
      layoutFields
        .filter((f) => f.fieldType === 'TAGS' && f.archivedAt === null)
        .map((f) => f.slug),
    [layoutFields],
  );

  // Distinct `{id, name}` chips referenced by the currently loaded rows.
  // The server hydrates TAGS values into chip objects, so we just walk
  // them here. Sort alphabetically for stable dropdown ordering.
  const availableTags = useMemo(() => {
    if (tagFieldSlugs.length === 0) return [] as Array<{ id: string; name: string }>;
    const byId = new Map<string, string>();
    for (const r of rows) {
      for (const slug of tagFieldSlugs) {
        const v = r.fieldValues[slug];
        if (!Array.isArray(v)) continue;
        for (const entry of v as unknown[]) {
          if (
            entry &&
            typeof entry === 'object' &&
            typeof (entry as { id?: unknown }).id === 'string' &&
            typeof (entry as { name?: unknown }).name === 'string'
          ) {
            const obj = entry as { id: string; name: string };
            if (!byId.has(obj.id)) byId.set(obj.id, obj.name);
          }
        }
      }
    }
    return Array.from(byId.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, tagFieldSlugs]);

  // Drop the tagFilter selection if the underlying tag list no longer
  // contains it (e.g. a search narrowed the rows past every reference).
  useEffect(() => {
    if (tagFilter && !availableTags.some((t) => t.id === tagFilter)) {
      setTagFilter(null);
    }
  }, [availableTags, tagFilter]);

  // Apply the client-side tag filter on top of the server-filtered rows.
  // Server-side TAGS filtering would require a JSON `?| array_contains`
  // query against `AssetFieldValue.value` — out of scope for v1. The
  // current page is capped at 200 rows so iterating in JS is cheap.
  const visibleRows = useMemo(() => {
    if (!tagFilter) return rows;
    return rows.filter((r) =>
      tagFieldSlugs.some((slug) => {
        const v = r.fieldValues[slug];
        if (!Array.isArray(v)) return false;
        return (v as unknown[]).some(
          (entry) =>
            entry &&
            typeof entry === 'object' &&
            (entry as { id?: unknown }).id === tagFilter,
        );
      }),
    );
  }, [rows, tagFieldSlugs, tagFilter]);

  const activeTag = tagFilter
    ? availableTags.find((t) => t.id === tagFilter) ?? null
    : null;

  const filterKey = layoutFilterKey({
    layoutId: layout.id,
    searchTerms: terms,
    includeArchived,
    tagId: tagFilter,
    fieldFilters: serverList?.fieldFilters ?? {},
    presenceFilters: serverList?.presenceFilters ?? {},
    containsFilters: serverList?.containsFilters ?? {},
  });
  const filterKeyRef = useRef(filterKey);
  useEffect(() => {
    if (filterKeyRef.current === filterKey) return;
    filterKeyRef.current = filterKey;
    setSelectedIds(new Set());
  }, [filterKey]);

  const visibleIds = useMemo(() => visibleRows.map((row) => row.id), [visibleRows]);
  const visibleSelectedCount = visibleIds.filter((id) => selectedIds.has(id)).length;
  const allVisibleSelected = visibleIds.length > 0 && visibleSelectedCount === visibleIds.length;
  const someVisibleSelected = visibleSelectedCount > 0 && visibleSelectedCount < visibleIds.length;

  function toggleSelectionMode() {
    setSelectionMode((on) => {
      if (on) setSelectedIds(new Set());
      return !on;
    });
  }

  function toggleRowSelection(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
  }

  function pushParams(
    next: Record<string, string | undefined | null>,
    nextTerms: readonly string[] = terms,
  ) {
    rememberTerms(nextTerms);
    const params = new URLSearchParams();
    for (const term of nextTerms) params.append('q', term);
    if (includeArchived) params.set('archived', '1');
    if (serverList) {
      for (const [key, value] of Object.entries(serverList.fieldFilters)) params.set(`field.${key}`, value);
      for (const [key, value] of Object.entries(serverList.containsFilters ?? {})) {
        params.set(`field.${key}`, value);
        params.set(`op.${key}`, 'contains');
      }
      for (const [key, value] of Object.entries(serverList.presenceFilters)) params.set(`op.${key}`, value);
      if (serverList.sort) {
        params.set('sort', serverList.sort.field);
        params.set('dir', serverList.sort.direction);
      }
      if (serverList.columnSlugs.length > 0) params.set('columns', serverList.columnSlugs.join(','));
    }
    for (const [k, v] of Object.entries(next)) {
      if (v == null || v === '') params.delete(k);
      else params.set(k, v);
    }
    const qs = params.toString();
    const href = `${basePath}/layouts/${layout.slug}${qs ? `?${qs}` : ''}`;
    const replace = editsActiveSearch(terms, nextTerms);
    startTransition(() => {
      if (replace) router.replace(href);
      else router.push(href);
    });
  }

  const extraColumnKey = serverList?.columnSlugs.join(',') ?? '';
  useEffect(() => {
    if (!serverList || !columnPrefsLoaded) return;
    const visible = visibleColumnIds(columnPrefs, columnAllowed, ['name']);
    const extras = visible
      .filter((id) => id.startsWith('field:'))
      .map((id) => id.slice('field:'.length))
      .filter((slug) => tabularFields.some((field) => field.slug === slug && !field.showInTable))
      .sort();
    if (extras.join(',') === extraColumnKey) return;
    pushParams({ columns: extras.length > 0 ? extras.join(',') : null });
    // pushParams closes over the latest URL pieces; extraColumnKey stops the loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnPrefsLoaded, columnPrefs, columnAllowed, tabularFields, extraColumnKey]);

  function commitSearch() {
    const next = withSearchTerm(terms, draft);
    setDraft('');
    if (next) pushParams({}, next);
  }

  function removeSearchTerm(index: number) {
    pushParams(
      {},
      terms.filter((_, i) => i !== index),
    );
  }

  function clearAll() {
    setDraft('');
    setTagFilter(null);
    rememberTerms([]);
    startTransition(() => {
      router.push(`${basePath}/layouts/${layout.slug}`);
    });
  }

  const referenceNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const row of rows) {
      for (const [id, ref] of Object.entries(row.references ?? {})) {
        if (ref?.name) names.set(id, ref.name);
      }
    }
    return names;
  }, [rows]);

  const chips: FilterChipItem[] = [
    ...terms.map((term, i) => ({
      key: `q:${term}`,
      label: `search: ${term}`,
      onRemove: () => removeSearchTerm(i),
    })),
    ...(activeTag
      ? [{ key: 'tag', label: `tag: ${activeTag.name}`, onRemove: () => setTagFilter(null) }]
      : []),
    ...(includeArchived
      ? [{ key: 'archived', label: 'incl. archived', onRemove: () => pushParams({ archived: null }) }]
      : []),
    ...Object.entries(serverList?.fieldFilters ?? {}).map(([slug, value]) => ({
      key: `field:${slug}`,
      label: fieldFilterChipLabel(slug, value, layoutFields, referenceNames.get(value)),
      onRemove: () => pushParams({ [`field.${slug}`]: null }),
    })),
    ...Object.entries(serverList?.containsFilters ?? {}).map(([slug, value]) => ({
      key: `contains:${slug}`,
      label: containsFilterChipLabel(slug, value, layoutFields),
      onRemove: () => pushParams({ [`field.${slug}`]: null, [`op.${slug}`]: null }),
    })),
    ...Object.entries(serverList?.presenceFilters ?? {}).map(([slug, op]) => ({
      key: `op:${slug}`,
      label: presenceFilterChipLabel(slug, op, layoutFields),
      onRemove: () => pushParams({ [`op.${slug}`]: null }),
    })),
  ];

  const serverFiltered =
    !!serverList &&
    (Object.keys(serverList.fieldFilters).length > 0 ||
      Object.keys(serverList.containsFilters ?? {}).length > 0 ||
      Object.keys(serverList.presenceFilters).length > 0);

  if (rows.length === 0 && terms.length === 0 && !includeArchived && !serverFiltered) {
    return (
      <div
        style={{
          padding: '48px 24px',
          textAlign: 'center',
          color: 'var(--muted)',
          fontSize: 13,
        }}
      >
        <div style={{ display: 'grid', placeItems: 'center', gap: 10 }}>
          <LayoutSwatch icon={layout.icon} color={layout.color} size={42} />
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
            No {layout.name} yet for this company.
          </div>
          {canManage && (
            <LinkBtn
              kind="primary"
              size="md"
              icon={<Icon.plus size={13} />}
              href={`${basePath}/assets/new?layout=${layout.id}`}
            >
              New {layout.name}
            </LinkBtn>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
      }}
    >
      {/* Filter bar */}
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid var(--line)',
          display: 'flex',
          gap: 8,
          alignItems: 'center',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            flex: 1,
            minWidth: 180,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            height: 28,
            padding: '0 10px',
            background: 'var(--panel-2)',
            border: '1px solid var(--line)',
            borderRadius: 5,
          }}
        >
          <Icon.search size={12} style={{ color: 'var(--muted)' }} />
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitSearch();
              // Backspace in an empty box removes the last search pill.
              if (e.key === 'Backspace' && draft === '' && terms.length > 0) {
                removeSearchTerm(terms.length - 1);
              }
            }}
            placeholder={
              terms.length > 0 ? 'Add a search term…' : `Search ${layout.name}…`
            }
            aria-label="Add a search term"
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              fontSize: 12.5,
              color: 'var(--text)',
            }}
          />
          <span
            className="hide-on-mobile"
            style={{ width: 1, height: 14, background: 'var(--line-2)' }}
          />
          <span
            className="hide-on-mobile"
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              color: 'var(--muted)',
              whiteSpace: 'nowrap',
            }}
          >
            {visibleRows.length === rows.length
              ? `${rows.length} results`
              : `${visibleRows.length} of ${rows.length}`}
          </span>
        </div>

        {availableTags.length > 0 && (
          <TagFilterMenu
            tags={availableTags}
            value={tagFilter}
            activeName={activeTag?.name ?? null}
            onChange={setTagFilter}
          />
        )}

        <button
          type="button"
          onClick={() => pushParams({ archived: includeArchived ? null : '1' })}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 28,
            padding: '0 10px',
            background: includeArchived ? 'var(--panel-2)' : 'transparent',
            border: '1px solid var(--line-2)',
            borderRadius: 5,
            fontSize: 12,
            color: 'var(--text-2)',
            cursor: 'pointer',
          }}
        >
          <Icon.archive size={12} />
          {includeArchived ? 'Hide archived' : 'Show archived'}
        </button>

        {serverList && (
          <>
            <AssetColumnsButton
              choices={[
                { id: 'name', label: 'Name', required: true },
                ...tabularFields.map((field) => ({ id: `field:${field.slug}`, label: field.name })),
                { id: 'updated', label: 'Updated' },
              ]}
              prefs={columnPrefs}
              customized={columnPrefs.hidden.length > 0 || Object.keys(columnPrefs.widths).length > 0}
              onChange={setColumnPrefs}
              onReset={() =>
                setColumnPrefs({ order: columnAllowed, hidden: columnHiddenByDefault, widths: {} })
              }
            />
            <AssetFiltersButton
              companyId={serverList.companyId}
              fields={layoutFields.filter((field) => isServerFilterableField(field))}
              active={serverFiltered}
              activeCount={
                Object.keys(serverList.fieldFilters).length +
                Object.keys(serverList.containsFilters ?? {}).length +
                Object.keys(serverList.presenceFilters).length
              }
              onApply={(draft) => pushParams(fieldFilterChange(draft))}
              onClear={() => {
                const next: Record<string, string | null> = { cursor: null };
                for (const slug of Object.keys(serverList.fieldFilters)) next[`field.${slug}`] = null;
                for (const slug of Object.keys(serverList.containsFilters ?? {})) {
                  next[`field.${slug}`] = null;
                  next[`op.${slug}`] = null;
                }
                for (const slug of Object.keys(serverList.presenceFilters)) next[`op.${slug}`] = null;
                pushParams(next);
              }}
            />
          </>
        )}

        {exportCompanyId && (
          <LayoutExportMenu
            companyId={exportCompanyId}
            layout={layout}
            terms={terms}
            includeArchived={includeArchived}
            tagFilter={tagFilter}
            fieldFilters={serverList?.fieldFilters}
            containsFilters={serverList?.containsFilters}
            presenceFilters={serverList?.presenceFilters}
            disabled={visibleRows.length === 0}
          />
        )}

        {selectionEnabled && (
          <button
            type="button"
            onClick={toggleSelectionMode}
            aria-pressed={selectionMode}
            title={selectionMode ? 'Exit selection mode' : 'Select multiple'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 28,
              padding: '0 10px',
              background: selectionMode ? 'var(--accent-soft)' : 'transparent',
              border: `1px solid ${selectionMode ? 'var(--accent-line)' : 'var(--line-2)'}`,
              borderRadius: 5,
              fontSize: 12,
              color: selectionMode ? 'var(--accent)' : 'var(--text-2)',
              cursor: 'pointer',
            }}
          >
            <Icon.checkSquare size={12} />
            {selectionMode ? 'Exit select' : 'Select'}
          </button>
        )}

      </div>

      {selectionEnabled && selectionMode && selectedIds.size > 0 && serverList && (
        <TypeListBulkActions
          companyId={serverList.companyId}
          basePath={basePath}
          canManage={canManage}
          visibleIds={visibleIds}
          selectedIds={selectedIds}
          rows={rows}
          canPrintLabels={hasActiveInventoryNo}
          onSelectionChange={setSelectedIds}
        />
      )}

      <FilterChipRow chips={chips} onClearAll={clearAll} />

      {/* Table / cards — `flex: 1; min-height: 0` so the DataTable's
          fillHeight scroll region claims the leftover viewport rather
          than the whole page scrolling under it. */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {visibleRows.length === 0 ? (
          <div
            style={{
              padding: '40px 24px',
              textAlign: 'center',
              color: 'var(--muted)',
              fontSize: 13,
            }}
          >
            No {layout.name} match the current filters.
          </div>
        ) : (
          <div
            style={{
              opacity: navigating ? 0.6 : 1,
              transition: 'opacity 120ms ease',
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <DataTable
              fillHeight
              columns={layoutColumns({
                layout,
                extras: columns.extras,
                basePath,
                timeZone,
                widths: serverList ? columnPrefs.widths : undefined,
                serverSort: Boolean(serverList),
                showUpdated:
                  !serverList || visibleColumnIds(columnPrefs, columnAllowed, ['name']).includes('updated'),
                columnFilter: serverList
                  ? (field) =>
                      columnFilterAside({
                        companyId: serverList.companyId,
                        field,
                        fieldFilters: serverList.fieldFilters,
                        presenceFilters: serverList.presenceFilters,
                        containsFilters: serverList.containsFilters ?? {},
                        onApply: (draft) => pushParams(fieldFilterChange(draft)),
                        onClear: (slug) => pushParams(fieldFilterClear(slug)),
                      })
                  : undefined,
                selection: selectionEnabled && selectionMode
                  ? {
                      selectedIds,
                      allVisibleSelected,
                      someVisibleSelected,
                      onToggleAll: toggleSelectAllVisible,
                      onToggleRow: toggleRowSelection,
                    }
                  : null,
              })}
              rows={visibleRows}
              sort={
                serverList?.sort
                  ? {
                      columnId: serverList.sort.field === 'name' || serverList.sort.field === 'updated'
                        ? serverList.sort.field
                        : `field:${serverList.sort.field}`,
                      direction: serverList.sort.direction,
                    }
                  : undefined
              }
              onSortChange={
                serverList
                  ? (next) => {
                      if (!next) {
                        pushParams({ sort: null, dir: null });
                        return;
                      }
                      const field = next.columnId.startsWith('field:')
                        ? next.columnId.slice('field:'.length)
                        : next.columnId;
                      pushParams({ sort: field, dir: next.direction });
                    }
                  : undefined
              }
              renderMobileCard={(r) => (
                <LayoutAssetMobileBody
                  row={r}
                  layout={layout}
                  extras={columns.extras}
                  basePath={basePath}
                  selected={selectionEnabled && selectionMode ? selectedIds.has(r.id) : null}
                  onToggle={selectionEnabled && selectionMode ? () => toggleRowSelection(r.id) : undefined}
                />
              )}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * "Export" next to "Show archived": a CSV of this table, built by the
 * server from the same filters (search, archive toggle, and the tag
 * filter after the row cap), so the file holds the rows shown here.
 */
function LayoutExportMenu({
  companyId,
  layout,
  terms,
  includeArchived,
  tagFilter,
  fieldFilters,
  containsFilters,
  presenceFilters,
  disabled,
}: {
  companyId: string;
  layout: LayoutSummary;
  terms: readonly string[];
  includeArchived: boolean;
  tagFilter: string | null;
  fieldFilters?: Record<string, string>;
  containsFilters?: Record<string, string>;
  presenceFilters?: Record<string, 'empty' | 'filled'>;
  disabled: boolean;
}) {
  const toast = useToast();
  const [exporting, setExporting] = useState(false);

  async function exportCsv(mode: AssetExportColumns) {
    const params = new URLSearchParams({ layout: layout.id, columns: mode });
    for (const term of terms) params.append('q', term);
    if (includeArchived) params.set('includeArchived', 'true');
    if (tagFilter) params.set('tag', tagFilter);
    for (const [slug, value] of Object.entries(fieldFilters ?? {})) params.set(`field.${slug}`, value);
    for (const [slug, value] of Object.entries(containsFilters ?? {})) {
      params.set(`field.${slug}`, value);
      params.set(`op.${slug}`, 'contains');
    }
    for (const [slug, op] of Object.entries(presenceFilters ?? {})) params.set(`op.${slug}`, op);
    setExporting(true);
    try {
      const date = new Date().toISOString().slice(0, 10);
      const res = await downloadApiFile(
        `/companies/${companyId}/assets/export?${params.toString()}`,
        `${layout.slug}-${date}.csv`,
      );
      if (!res.ok) {
        toast.push(
          res.status === 429
            ? 'Too many exports. Wait a minute and try again.'
            : problemMessage(res.problem) ?? 'Export failed.',
          'danger',
        );
      } else if (res.truncated) {
        toast.push(
          'Exported the first 5,000 rows only. Narrow the search to export the rest.',
          'warn',
        );
      } else {
        toast.push('Export downloaded.', 'ok');
      }
    } catch {
      // Network failure: fetch rejected before any response arrived.
      toast.push('Export failed. Check your connection and try again.', 'danger');
    } finally {
      setExporting(false);
    }
  }

  const rowDisabled = exporting || disabled;
  return (
    <OverflowMenu
      label="Export to CSV"
      trigger={
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 28,
            padding: '0 10px',
            border: '1px solid var(--line-2)',
            borderRadius: 5,
            fontSize: 12,
            color: 'var(--text-2)',
          }}
        >
          <Icon.download size={12} />
          {exporting ? 'Exporting…' : 'Export'}
        </span>
      }
    >
      {(close) => (
        <>
          <MenuItem
            icon={Icon.list}
            disabled={rowDisabled}
            onClick={() => {
              close();
              void exportCsv('table');
            }}
          >
            Visible columns (CSV)
          </MenuItem>
          <MenuItem
            icon={Icon.grid}
            disabled={rowDisabled}
            onClick={() => {
              close();
              void exportCsv('all');
            }}
          >
            All fields (CSV)
          </MenuItem>
        </>
      )}
    </OverflowMenu>
  );
}

function layoutColumns({
  layout,
  extras,
  basePath,
  timeZone,
  widths,
  serverSort = false,
  showUpdated = true,
  columnFilter,
  selection,
}: {
  layout: LayoutSummary;
  extras: LayoutFieldSummary[];
  basePath: string;
  /** The viewer's zone, so DATETIME columns sort in the order they display. */
  timeZone: string;
  widths?: Record<string, number>;
  /** Header clicks report a server sort instead of reordering this page. */
  serverSort?: boolean;
  showUpdated?: boolean;
  /** Header menu for a visible server-filterable field. Absent on the portal list. */
  columnFilter?: (field: LayoutFieldSummary) => ReactNode;
  selection?: {
    selectedIds: Set<string>;
    allVisibleSelected: boolean;
    someVisibleSelected: boolean;
    onToggleAll: () => void;
    onToggleRow: (id: string) => void;
  } | null;
}): DataColumn<AssetSummary>[] {
  const cols: DataColumn<AssetSummary>[] = [];
  if (selection) {
    cols.push({
      id: '_select',
      header: (
        <RowCheck
          checked={selection.allVisibleSelected}
          indeterminate={selection.someVisibleSelected}
          onChange={selection.onToggleAll}
          ariaLabel={selection.allVisibleSelected ? 'Deselect all visible' : 'Select all visible'}
        />
      ),
      width: 40,
      sortable: false,
      render: (row) => (
        <RowCheck
          checked={selection.selectedIds.has(row.id)}
          onChange={() => selection.onToggleRow(row.id)}
          ariaLabel={`Select ${row.name}`}
        />
      ),
    });
  }
  cols.push(
    {
      id: 'name',
      header: 'Name',
      width: widths?.name ?? 320,
      sortValue: (r) => r.name.toLowerCase(),
      render: (r) => (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            opacity: r.archivedAt ? 0.55 : 1,
          }}
        >
          <LayoutSwatch icon={layout.icon} color={layout.color} size={22} />
          <Link
            href={`${basePath}/assets/${r.id}`}
            style={{ color: 'inherit', fontWeight: 500 }}
          >
            {r.name}
            {r.archivedAt && (
              <Tag tone="warn" style={{ marginLeft: 8 }}>
                archived
              </Tag>
            )}
          </Link>
        </span>
      ),
    },
  );

  for (const f of extras) {
    cols.push({
      id: `field:${f.slug}`,
      header: f.name,
      headerAside: columnFilter?.(f),
      width: widths?.[`field:${f.slug}`] ?? 240,
      sortable: serverSort ? fieldSortable(f) : undefined,
      sortValue: !serverSort || fieldSortable(f)
        ? (r) => fieldSortValue(f.fieldType, r.fieldValues[f.slug], r.references, timeZone)
        : undefined,
      render: (r) => (
        <FieldCell
          fieldType={f.fieldType}
          value={r.fieldValues[f.slug]}
          references={r.references}
        />
      ),
    });
  }

  if (showUpdated) cols.push({
    id: 'updated',
    header: 'Updated',
    width: widths?.updated ?? 120,
    align: 'right',
    mono: true,
    sortValue: (r) => new Date(r.updatedAt),
    render: (r) => (
      <span style={{ color: 'var(--dim)', whiteSpace: 'nowrap' }}>
        {relative(new Date(r.updatedAt))}
      </span>
    ),
  });

  cols.push({
    id: 'open',
    header: '',
    width: 80,
    align: 'right',
    sortable: false,
    render: (r) => (
      <Link
        href={`${basePath}/assets/${r.id}`}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          fontSize: 11.5,
          color: 'var(--accent)',
          fontFamily: 'var(--font-mono)',
        }}
      >
        open
        <Icon.chevron size={10} />
      </Link>
    ),
  });

  return cols;
}

function LayoutAssetMobileBody({
  row,
  layout,
  extras,
  basePath,
  selected = null,
  onToggle,
}: {
  row: AssetSummary;
  layout: LayoutSummary;
  extras: LayoutFieldSummary[];
  basePath: string;
  /** `null` hides the checkbox. A boolean is the checked state in selection mode. */
  selected?: boolean | null;
  onToggle?: () => void;
}) {
  const updated = new Date(row.updatedAt);
  const firstTwoExtras = extras.slice(0, 2);
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
      {selected !== null && onToggle && (
        <RowCheck checked={selected} onChange={onToggle} ariaLabel={`Select ${row.name}`} />
      )}
    <Link
      href={`${basePath}/assets/${row.id}`}
      style={{
        display: 'flex',
        flex: 1,
        minWidth: 0,
        flexDirection: 'column',
        gap: 8,
        color: 'inherit',
        opacity: row.archivedAt ? 0.7 : 1,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <LayoutSwatch icon={layout.icon} color={layout.color} size={24} />
        <div
          style={{
            flex: 1,
            minWidth: 0,
            fontWeight: 600,
            fontSize: 14,
            color: 'var(--text)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {row.name}
        </div>
        <Icon.chevron size={12} style={{ color: 'var(--dim)' }} />
      </div>
      {firstTwoExtras.map((f) => (
        <MobileCardRow key={f.id} label={f.name}>
          <FieldCell
            fieldType={f.fieldType}
            value={row.fieldValues[f.slug]}
            references={row.references}
          />
        </MobileCardRow>
      ))}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
        }}
      >
        {row.archivedAt && <Tag tone="warn">archived</Tag>}
        <span
          style={{
            marginLeft: 'auto',
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            color: 'var(--dim)',
          }}
        >
          {relative(updated)}
        </span>
      </div>
    </Link>
    </div>
  );
}

/**
 * Sortable representation of an arbitrary field value. Keeps the
 * comparison stable across the heterogeneous shapes the API can return
 * (chip arrays for TAGS, ISO strings for DATE, raw strings/booleans/
 * numbers for the simple types). Returns null/undefined for empties so
 * the comparator naturally pushes them to the bottom.
 */
function fieldSortValue(
  type: FieldType,
  value: unknown,
  references: ReferenceMap,
  timeZone: string,
): string | number | boolean | Date | null | undefined {
  if (value == null || value === '') return null;
  switch (type) {
    case 'BOOLEAN':
      return value === true || value === 'true';
    case 'NUMBER':
      return Number(value);
    case 'DATE': {
      const d = new Date(String(value));
      return Number.isNaN(d.getTime()) ? String(value) : d;
    }
    case 'DATETIME':
      // Sort by the time the cell SHOWS (see `fieldDateTimeSortKey`), not the
      // absolute instant: zone-less values are wall-clock times.
      return fieldDateTimeSortKey(String(value), timeZone) ?? String(value);
    case 'TAGS':
    case 'MULTISELECT': {
      const arr = Array.isArray(value) ? (value as unknown[]) : [];
      if (arr.length === 0) return null;
      const first = arr[0];
      if (
        first &&
        typeof first === 'object' &&
        typeof (first as { name?: unknown }).name === 'string'
      ) {
        return ((first as { name: string }).name || '').toLowerCase();
      }
      return String(first ?? '').toLowerCase();
    }
    case 'ASSET_REFERENCE': {
      const ids = Array.isArray(value) ? value : [value];
      const id = String(ids[0] ?? '');
      const hit = references[id];
      return (hit?.name ?? id).toLowerCase();
    }
    default:
      return String(value).toLowerCase();
  }
}

function FieldCell({
  fieldType,
  value,
  references,
}: {
  fieldType: FieldType;
  value: unknown;
  references: ReferenceMap;
}) {
  if (value == null || value === '') return <Dim>—</Dim>;

  switch (fieldType) {
    case 'BOOLEAN': {
      const on = value === true || value === 'true';
      return on ? (
        <Icon.check size={14} style={{ color: 'var(--ok)' }} />
      ) : (
        <Dim>false</Dim>
      );
    }
    case 'DATE': {
      const d = new Date(String(value));
      if (Number.isNaN(d.getTime())) return <Dim>{String(value)}</Dim>;
      return (
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
          <FormattedCalendarDate value={d} />
        </span>
      );
    }
    case 'DATETIME': {
      // Never `new Date(raw)` here: this renders on the server AND in the
      // browser, and each reads a zone-less value in its own zone.
      const s = String(value);
      if (!parseFieldDateTime(s)) return <Dim>{s}</Dim>;
      return (
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
          <FormattedFieldDateTime value={s} />
        </span>
      );
    }
    case 'URL': {
      const s = String(value);
      if (!s.trim()) return <Dim>—</Dim>;
      const href = safeExternalHref(s);
      if (!href) {
        return (
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 11.5,
              color: 'var(--text-2)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              display: 'inline-block',
              maxWidth: '100%',
            }}
          >
            {stripProtocol(s)}
          </span>
        );
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          style={{
            color: 'var(--accent)',
            fontFamily: 'var(--font-mono)',
            fontSize: 11.5,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            display: 'inline-block',
            maxWidth: '100%',
          }}
        >
          {stripProtocol(s)}
        </a>
      );
    }
    case 'EMAIL': {
      return (
        <a
          href={`mailto:${String(value)}`}
          onClick={(e) => e.stopPropagation()}
          style={{
            color: 'var(--accent)',
            fontFamily: 'var(--font-mono)',
            fontSize: 11.5,
          }}
        >
          {String(value)}
        </a>
      );
    }
    case 'TAGS': {
      // Server-side `hydrateTagFields` rewrites the stored UUID array into
      // `{ id, name }` snapshots. Pre-migration data may still arrive as
      // raw strings — those degrade gracefully through the fallback below.
      if (!Array.isArray(value)) return <Dim>—</Dim>;
      const chips = (value as unknown[])
        .map((v) => {
          if (
            v &&
            typeof v === 'object' &&
            typeof (v as { name?: unknown }).name === 'string'
          ) {
            const obj = v as { id?: string; name: string };
            return { key: obj.id ?? obj.name, label: obj.name };
          }
          if (typeof v === 'string' && v.length > 0) {
            return { key: v, label: v };
          }
          return null;
        })
        .filter((x): x is { key: string; label: string } => x !== null);
      if (chips.length === 0) return <Dim>—</Dim>;
      return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {chips.slice(0, 4).map((c) => (
            <Tag key={c.key} tone="outline">
              {c.label}
            </Tag>
          ))}
          {chips.length > 4 && <Dim>+{chips.length - 4}</Dim>}
        </div>
      );
    }
    case 'MULTISELECT': {
      const arr = Array.isArray(value)
        ? value
        : String(value)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
      if (arr.length === 0) return <Dim>—</Dim>;
      return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {arr.slice(0, 4).map((v, i) => (
            <Tag key={`${v}-${i}`} tone="outline">
              {String(v)}
            </Tag>
          ))}
          {arr.length > 4 && <Dim>+{arr.length - 4}</Dim>}
        </div>
      );
    }
    case 'NUMBER': {
      return (
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
          {String(value)}
        </span>
      );
    }
    case 'IP_ADDRESS':
    case 'PHONE':
    case 'VAULTWARDEN_LINK': {
      const text =
        fieldType === 'VAULTWARDEN_LINK' ? vaultLinkLabel(value) : String(value);
      return (
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 11.5,
            color: 'var(--text-2)',
          }}
        >
          {text}
        </span>
      );
    }
    case 'ASSET_REFERENCE': {
      const ids = Array.isArray(value) ? value : [value];
      return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {ids.slice(0, 3).map((v, i) => {
            const id = String(v);
            const hit = references[id];
            const label = hit?.name ?? `${truncate(id, 8)} (missing)`;
            return (
              <span
                key={`${id}-${i}`}
                title={hit ? id : 'Referenced asset is no longer available'}
                style={{ display: 'inline-flex' }}
              >
                <Tag
                  tone={hit ? 'info' : 'outline'}
                  style={
                    hit?.archivedAt
                      ? { textDecoration: 'line-through', opacity: 0.75 }
                      : undefined
                  }
                >
                  {truncate(label, 28)}
                </Tag>
              </span>
            );
          })}
          {ids.length > 3 && <Dim>+{ids.length - 3}</Dim>}
        </div>
      );
    }
    case 'DROPDOWN':
    case 'TEXT':
    case 'TEXTAREA':
    default:
      return (
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            display: 'inline-block',
            maxWidth: '100%',
            color: 'var(--text-2)',
          }}
        >
          {renderCellPrimitive(fieldType, value, references)}
        </span>
      );
  }
}

function Dim({ children }: { children: React.ReactNode }) {
  return (
    <span
      style={{
        fontFamily: 'var(--font-mono)',
        fontSize: 11,
        color: 'var(--dim)',
      }}
    >
      {children}
    </span>
  );
}

function renderCellPrimitive(
  type: FieldType,
  value: unknown,
  references?: ReferenceMap,
): string {
  if (value == null) return '—';
  if (type === 'ASSET_REFERENCE' && references) {
    const ids = Array.isArray(value) ? value : [value];
    return ids
      .map((v) => {
        const id = String(v);
        return references[id]?.name ?? `${truncate(id, 8)} (missing)`;
      })
      .join(', ');
  }
  if (Array.isArray(value)) return value.map((v) => String(v)).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function stripProtocol(s: string): string {
  return s.replace(/^https?:\/\//i, '');
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n)}…`;
}
