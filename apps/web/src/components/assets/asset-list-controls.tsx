'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { LayoutFieldSummary } from '@weavestream/shared';
import { apiFetch } from '../../lib/api';
import type { AssetColumnPrefs } from '../../lib/asset-column-prefs';
import { Icon } from '../ui';

export type ColumnChoice = {
  id: string;
  label: string;
  required?: boolean;
};

const buttonStyle = (active: boolean): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 28,
  padding: '0 10px',
  background: active ? 'var(--accent-soft)' : 'transparent',
  border: `1px solid ${active ? 'var(--accent-line)' : 'var(--line-2)'}`,
  borderRadius: 5,
  fontSize: 12,
  color: active ? 'var(--accent)' : 'var(--text-2)',
  cursor: 'pointer',
});

function Panel({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      role="dialog"
      aria-label={label}
      style={{
        position: 'absolute',
        top: '100%',
        right: 0,
        marginTop: 4,
        zIndex: 20,
        width: 280,
        maxHeight: 360,
        overflow: 'auto',
        background: 'var(--panel)',
        border: '1px solid var(--line-2)',
        borderRadius: 6,
        padding: 8,
        boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
      }}
    >
      {children}
    </div>
  );
}

export function AssetColumnsButton({
  choices,
  prefs,
  customized,
  onChange,
  onReset,
}: {
  choices: ColumnChoice[];
  prefs: AssetColumnPrefs;
  customized: boolean;
  onChange: (next: AssetColumnPrefs) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const hidden = new Set(prefs.hidden);
  return (
    <div style={{ position: 'relative' }}>
      <button type="button" aria-expanded={open} aria-label="Columns" style={buttonStyle(customized || open)} onClick={() => setOpen((v) => !v)}>
        <Icon.eye size={12} />
        Columns
      </button>
      {open && (
        <Panel label="Columns">
          {prefs.order.map((id, index) => {
            const choice = choices.find((item) => item.id === id);
            if (!choice) return null;
            const shown = choice.required || !hidden.has(id);
            return (
              <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 0' }}>
                <input
                  type="checkbox"
                  aria-label={`Show ${choice.label}`}
                  checked={shown}
                  disabled={choice.required}
                  onChange={() => {
                    if (choice.required) return;
                    const nextHidden = shown
                      ? [...prefs.hidden, id]
                      : prefs.hidden.filter((item) => item !== id);
                    onChange({ ...prefs, hidden: nextHidden });
                  }}
                />
                <span style={{ flex: 1, fontSize: 12.5 }}>{choice.label}</span>
                <input
                  aria-label={`${choice.label} width`}
                  type="number"
                  min={80}
                  max={800}
                  value={prefs.widths[id] ?? ''}
                  placeholder="auto"
                  onChange={(event) => {
                    const raw = event.target.value;
                    const widths = { ...prefs.widths };
                    if (raw === '') delete widths[id];
                    else widths[id] = Number(raw);
                    onChange({ ...prefs, widths });
                  }}
                  style={{ width: 64, fontSize: 12 }}
                />
                <button
                  type="button"
                  aria-label={`Move ${choice.label} up`}
                  disabled={index === 0}
                  onClick={() => onChange({ ...prefs, order: move(prefs.order, index, -1) })}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${choice.label} down`}
                  disabled={index === prefs.order.length - 1}
                  onClick={() => onChange({ ...prefs, order: move(prefs.order, index, 1) })}
                >
                  ↓
                </button>
              </div>
            );
          })}
          <button type="button" onClick={onReset} style={{ marginTop: 8, fontSize: 12 }}>
            Reset columns
          </button>
        </Panel>
      )}
    </div>
  );
}

function move(order: string[], index: number, delta: number): string[] {
  const next = [...order];
  const target = index + delta;
  if (target < 0 || target >= next.length) return order;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

export type FilterDraft = {
  slug: string;
  op: 'eq' | 'empty' | 'filled';
  value: string;
};

export function AssetFiltersButton({
  companyId,
  fields,
  active,
  onApply,
  onClear,
}: {
  companyId: string;
  fields: LayoutFieldSummary[];
  active: boolean;
  onApply: (draft: FilterDraft) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterDraft>({ slug: fields[0]?.slug ?? '', op: 'eq', value: '' });
  const field = fields.find((item) => item.slug === draft.slug) ?? null;
  const reference = field?.fieldType === 'ASSET_REFERENCE';
  const choices = ((field?.options as { choices?: Array<{ slug: string; label: string }> } | null)?.choices) ?? [];
  return (
    <div style={{ position: 'relative' }}>
      <button type="button" aria-expanded={open} aria-label="Filters" style={buttonStyle(active || open)} onClick={() => setOpen((v) => !v)}>
        <Icon.filter size={12} />
        Filters
      </button>
      {open && (
        <Panel label="Filters">
          {fields.length === 0 ? (
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--muted)' }}>No filterable fields.</p>
          ) : (
            <>
              <label style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                Field
                <select
                  aria-label="Filter field"
                  value={draft.slug}
                  onChange={(event) => setDraft({ slug: event.target.value, op: 'eq', value: '' })}
                  style={{ display: 'block', width: '100%', marginTop: 4 }}
                >
                  {fields.map((item) => (
                    <option key={item.id} value={item.slug}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                Operator
                <select
                  aria-label="Filter operator"
                  value={reference ? draft.op : 'eq'}
                  disabled={!reference}
                  onChange={(event) =>
                    setDraft({ ...draft, op: event.target.value as FilterDraft['op'], value: '' })
                  }
                  style={{ display: 'block', width: '100%', marginTop: 4 }}
                >
                  <option value="eq">equals</option>
                  {reference && <option value="empty">is empty</option>}
                  {reference && <option value="filled">is filled</option>}
                </select>
              </label>
              {draft.op === 'eq' && field?.fieldType === 'DROPDOWN' && (
                <select
                  aria-label="Filter value"
                  value={draft.value}
                  onChange={(event) => setDraft({ ...draft, value: event.target.value })}
                  style={{ display: 'block', width: '100%', marginBottom: 6 }}
                >
                  <option value="">Choose…</option>
                  {choices.map((choice) => (
                    <option key={choice.slug} value={choice.slug}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              )}
              {draft.op === 'eq' && field?.fieldType === 'BOOLEAN' && (
                <select
                  aria-label="Filter value"
                  value={draft.value}
                  onChange={(event) => setDraft({ ...draft, value: event.target.value })}
                  style={{ display: 'block', width: '100%', marginBottom: 6 }}
                >
                  <option value="">Choose…</option>
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              )}
              {draft.op === 'eq' && reference && field && (
                <ReferenceValue
                  companyId={companyId}
                  targetLayoutId={(field.options as { targetLayoutId?: string } | null)?.targetLayoutId ?? ''}
                  onPick={(id) => setDraft({ ...draft, value: id })}
                />
              )}
              {draft.op === 'eq' && field && field.fieldType !== 'DROPDOWN' && field.fieldType !== 'BOOLEAN' && !reference && (
                <input
                  aria-label="Filter value"
                  value={draft.value}
                  onChange={(event) => setDraft({ ...draft, value: event.target.value })}
                  style={{ display: 'block', width: '100%', marginBottom: 6 }}
                />
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  disabled={draft.op === 'eq' && draft.value.trim() === ''}
                  onClick={() => {
                    onApply(draft);
                    setOpen(false);
                  }}
                >
                  Add filter
                </button>
                <button type="button" onClick={onClear}>
                  Reset filters
                </button>
              </div>
            </>
          )}
        </Panel>
      )}
    </div>
  );
}

function ReferenceValue({
  companyId,
  targetLayoutId,
  onPick,
}: {
  companyId: string;
  targetLayoutId: string;
  onPick: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    if (!targetLayoutId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ layout: targetLayoutId, limit: '20' });
      if (query.trim()) params.set('q', query.trim());
      void apiFetch<{ items: Array<{ id: string; name: string }> }>(
        `/companies/${companyId}/assets?${params.toString()}`,
      ).then((res) => {
        if (cancelled) return;
        setItems(res.data?.items ?? []);
      });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [companyId, targetLayoutId, query]);
  return (
    <div style={{ marginBottom: 6 }}>
      <input
        aria-label="Find linked record"
        value={query}
        placeholder="Find by name"
        onChange={(event) => setQuery(event.target.value)}
        style={{ display: 'block', width: '100%', marginBottom: 4 }}
      />
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 120, overflow: 'auto' }}>
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" onClick={() => onPick(item.id)} style={{ fontSize: 12 }}>
              {item.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
