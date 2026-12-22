'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { BULK_ASSET_IDS_MAX, problemMessage, type AssetSummary, type BulkAssetResult } from '@weavestream/shared';
import { apiFetch } from '../../lib/api';
import { runInBatches } from '../../app/admin/companies/[id]/assets/bulk-batches';
import { CopyAssetsDialog } from '../../app/admin/companies/[id]/assets/copy-assets-dialog';
import { Btn, Dialog, Icon, useToast } from '../ui';
import { confirmedVisibleIds } from './layout-list-selection';

/**
 * Checkbox used by the type-list selection column and its phone cards.
 * A native input would submit with the filter form; this control is a
 * button-like checkbox so Space and Enter toggle the row.
 */
export function RowCheck({
  checked,
  indeterminate = false,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
  ariaLabel: string;
}) {
  return (
    <span
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      aria-label={ariaLabel}
      tabIndex={0}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        onChange();
      }}
      onKeyDown={(event) => {
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          onChange();
        }
      }}
      style={{
        display: 'inline-grid',
        placeItems: 'center',
        width: 16,
        height: 16,
        flexShrink: 0,
        borderRadius: 3,
        border: `1px solid ${checked || indeterminate ? 'var(--accent-fill)' : 'var(--line-2)'}`,
        background: checked || indeterminate ? 'var(--accent-fill)' : 'var(--panel-2)',
        color: 'var(--accent-fill-ink)',
        cursor: 'pointer',
      }}
    >
      {indeterminate ? (
        <span style={{ width: 8, height: 2, background: 'var(--accent-fill-ink)', borderRadius: 1 }} />
      ) : checked ? (
        <Icon.check size={10} />
      ) : null}
    </span>
  );
}

/**
 * Action bar for one type list. Mounted only while something is selected,
 * so a portal page that never selects does not need this subtree.
 * Archive, restore and delete require `canManage`. Every request sends
 * only ids that are still visible.
 */
export function TypeListBulkActions({
  companyId,
  basePath,
  canManage,
  visibleIds,
  selectedIds,
  rows,
  canPrintLabels,
  onSelectionChange,
}: {
  companyId: string;
  basePath: string;
  canManage: boolean;
  visibleIds: readonly string[];
  selectedIds: ReadonlySet<string>;
  rows: readonly AssetSummary[];
  /** The list's layout has an active `inventory_no` field. */
  canPrintLabels: boolean;
  onSelectionChange: (next: Set<string>) => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const actionableIds = confirmedVisibleIds(visibleIds, selectedIds);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visibleSelected = actionableIds
    .map((id) => byId.get(id))
    .filter((row): row is AssetSummary => Boolean(row));
  const archivedSelected = visibleSelected.filter((row) => row.archivedAt).length;
  const activeSelected = visibleSelected.length - archivedSelected;
  const unknownSelected = selectedIds.size - actionableIds.length;

  async function runBulk(action: 'archive' | 'restore' | 'purge') {
    const ids = confirmedVisibleIds(visibleIds, selectedIds);
    if (ids.length === 0) return;
    setPending(true);
    let result: Awaited<ReturnType<typeof runInBatches>>;
    try {
      result = await runInBatches(ids, BULK_ASSET_IDS_MAX, (batch) =>
        apiFetch<BulkAssetResult>(`/companies/${companyId}/assets/bulk/${action}`, {
          method: 'POST',
          body: JSON.stringify({ ids: batch }),
        }),
      );
    } finally {
      setPending(false);
    }
    const verb = action === 'archive' ? 'Archived' : action === 'restore' ? 'Restored' : 'Deleted';
    if (result.stopped) {
      const reason = result.stopped.thrown
        ? `Bulk ${action} stopped — check your connection.`
        : (problemMessage(result.stopped.problem) ?? `Bulk ${action} failed.`);
      toast.push(
        result.ok.length > 0 ? `${reason} ${verb} ${result.ok.length} before this; the rest are still selected.` : reason,
        'danger',
      );
      onSelectionChange(new Set(result.remaining));
      if (result.ok.length + result.failed.length > 0) router.refresh();
      return;
    }
    if (result.failed.length === 0) {
      toast.push(`${verb} ${result.ok.length} asset${result.ok.length === 1 ? '' : 's'}.`, 'ok');
      onSelectionChange(new Set());
    } else if (result.ok.length === 0) {
      toast.push(`Bulk ${action} failed for all ${result.failed.length} assets.`, 'danger');
    } else {
      toast.push(`${verb} ${result.ok.length}, ${result.failed.length} failed.`, 'warn');
      onSelectionChange(new Set(result.failed.map((failure) => failure.id)));
    }
    router.refresh();
  }

  return (
    <>
      <LayoutBulkBar
        totalSelected={selectedIds.size}
        visibleSelected={actionableIds.length}
        activeSelected={activeSelected}
        archivedSelected={archivedSelected}
        unknownSelected={unknownSelected}
        pending={pending}
        canManage={canManage}
        canPrintLabels={canPrintLabels}
        onArchive={() => void runBulk('archive')}
        onRestore={() => void runBulk('restore')}
        onPurge={() => void runBulk('purge')}
        onClear={() => onSelectionChange(new Set())}
        onCopy={() => setCopyOpen(true)}
        onPrint={() => {
          const ids = confirmedVisibleIds(visibleIds, selectedIds);
          if (ids.length === 0) return;
          window.open(
            `${basePath}/assets/labels?ids=${encodeURIComponent(ids.join(','))}&auto=1`,
            '_blank',
            'noopener,noreferrer',
          );
        }}
        onPrintWorklist={() => {
          const ids = confirmedVisibleIds(visibleIds, selectedIds);
          if (ids.length === 0) return;
          window.open(
            `${basePath}/assets/labels?ids=${encodeURIComponent(ids.join(','))}&sheet=worklist&auto=1`,
            '_blank',
            'noopener,noreferrer',
          );
        }}
      />
      {copyOpen && (
        <CopyAssetsDialog
          open
          onClose={() => setCopyOpen(false)}
          companyId={companyId}
          assetIds={confirmedVisibleIds(visibleIds, selectedIds)}
          onDone={(failedIds) => onSelectionChange(new Set(failedIds))}
        />
      )}
    </>
  );
}

function LayoutBulkBar({
  totalSelected,
  visibleSelected,
  activeSelected,
  archivedSelected,
  unknownSelected,
  pending,
  canManage,
  canPrintLabels,
  onArchive,
  onRestore,
  onCopy,
  onPurge,
  onClear,
  onPrint,
  onPrintWorklist,
}: {
  totalSelected: number;
  visibleSelected: number;
  activeSelected: number;
  archivedSelected: number;
  unknownSelected: number;
  pending: boolean;
  canManage: boolean;
  canPrintLabels: boolean;
  onArchive: () => void;
  onRestore: () => void;
  onCopy: () => void;
  onPurge: () => void;
  onClear: () => void;
  onPrint: () => void;
  onPrintWorklist: () => void;
}) {
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeText, setPurgeText] = useState('');
  const purgeReady = purgeText.trim().toLowerCase() === 'delete';

  return (
    <>
      <div
        role="region"
        aria-label="Bulk actions"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          padding: '8px 14px',
          background: 'var(--accent-soft)',
          borderBottom: '1px solid var(--accent-line)',
          flexShrink: 0,
        }}
      >
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            color: 'var(--accent)',
            fontWeight: 600,
            letterSpacing: 0.3,
            textTransform: 'uppercase',
          }}
        >
          {totalSelected} selected
        </span>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--muted)' }}>
          ({activeSelected} active, {archivedSelected} archived
          {unknownSelected > 0 ? `, ${unknownSelected} hidden not included` : ''})
        </span>
        <span style={{ flex: 1 }} />
        {canPrintLabels && (
          <>
            <Btn
              kind="outline"
              size="sm"
              icon={Icon.tag}
              disabled={visibleSelected === 0 || pending}
              onClick={onPrint}
            >
              Печать этикеток
            </Btn>
            <Btn
              kind="outline"
              size="sm"
              icon={Icon.doc}
              disabled={visibleSelected === 0 || pending}
              onClick={onPrintWorklist}
            >
              Лист наклеивания
            </Btn>
          </>
        )}
        <Btn
          kind="outline"
          size="sm"
          icon={Icon.copy}
          disabled={activeSelected === 0 || pending}
          onClick={onCopy}
        >
          Copy to…
        </Btn>
        {canManage && (
          <>
            <Btn
              kind="outline"
              size="sm"
              icon={Icon.archive}
              disabled={activeSelected === 0 || pending}
              onClick={onArchive}
            >
              Archive
            </Btn>
            <Btn
              kind="outline"
              size="sm"
              icon={Icon.check}
              disabled={archivedSelected === 0 || pending}
              onClick={onRestore}
            >
              Restore
            </Btn>
            <Btn
              kind="danger"
              size="sm"
              icon={Icon.trash}
              disabled={archivedSelected === 0 || pending}
              title={archivedSelected > 0 ? undefined : 'Archive assets before deleting them'}
              onClick={() => {
                setPurgeText('');
                setPurgeOpen(true);
              }}
            >
              Delete forever
            </Btn>
          </>
        )}
        <Btn kind="ghost" size="sm" disabled={pending} onClick={onClear}>
          Clear
        </Btn>
      </div>
      <Dialog
        open={purgeOpen}
        onClose={() => !pending && setPurgeOpen(false)}
        title={`Permanently delete ${archivedSelected} archived asset${archivedSelected === 1 ? '' : 's'}?`}
        footer={
          <>
            <Btn kind="ghost" onClick={() => setPurgeOpen(false)} disabled={pending}>
              Cancel
            </Btn>
            <Btn
              kind="danger"
              loading={pending}
              disabled={!purgeReady || archivedSelected === 0}
              onClick={() => {
                setPurgeOpen(false);
                setPurgeText('');
                onPurge();
              }}
            >
              Delete forever
            </Btn>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-2)', lineHeight: 1.5 }}>
            <strong>{archivedSelected}</strong> archived asset
            {archivedSelected === 1 ? '' : 's'} will be permanently removed. This cannot be undone.
          </p>
          {unknownSelected > 0 && (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--warn)', lineHeight: 1.5 }}>
              <strong>{unknownSelected}</strong> selected asset
              {unknownSelected === 1 ? ' is' : 's are'} hidden by the current filters and will not be deleted.
            </p>
          )}
          <label
            style={{
              fontSize: 11.5,
              fontFamily: 'var(--font-mono)',
              color: 'var(--muted)',
              textTransform: 'uppercase',
              letterSpacing: 0.6,
            }}
          >
            Type &ldquo;delete&rdquo; to confirm
            <input
              value={purgeText}
              onChange={(event) => setPurgeText(event.target.value)}
              placeholder="delete"
              style={{
                marginTop: 6,
                width: '100%',
                padding: '8px 10px',
                fontSize: 13,
                fontFamily: 'var(--font-mono)',
                background: 'var(--panel-2)',
                border: '1px solid var(--line-2)',
                borderRadius: 6,
                color: 'var(--text)',
              }}
            />
          </label>
        </div>
      </Dialog>
    </>
  );
}
