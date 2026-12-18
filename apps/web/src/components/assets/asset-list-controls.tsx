'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { FILTERABLE_FIELD_TYPES, type LayoutFieldSummary } from '@weavestream/shared';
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

/** Same fields the list API accepts: equality, plus empty/filled for links. */
export function isServerFilterableField(field: LayoutFieldSummary): boolean {
  return field.archivedAt == null && (field.fieldType === 'ASSET_REFERENCE' || FILTERABLE_FIELD_TYPES.has(field.fieldType));
}

/** URL patch for one condition. `cursor: null` drops a page cursor; other params stay with the caller. */
export function fieldFilterChange(draft: FilterDraft): Record<string, string | null> {
  if (draft.op === 'eq') {
    return {
      [`field.${draft.slug}`]: draft.value.trim(),
      [`op.${draft.slug}`]: null,
      cursor: null,
    };
  }
  return {
    [`op.${draft.slug}`]: draft.op,
    [`field.${draft.slug}`]: null,
    cursor: null,
  };
}

/** Removes one field's condition and the page cursor. Other filters are untouched. */
export function fieldFilterClear(slug: string): Record<string, string | null> {
  return {
    [`field.${slug}`]: null,
    [`op.${slug}`]: null,
    cursor: null,
  };
}

export function activeFieldFilter(
  slug: string,
  fieldFilters: Record<string, string>,
  presenceFilters: Record<string, 'empty' | 'filled'>,
): FilterDraft | null {
  const presence = presenceFilters[slug];
  if (presence) return { slug, op: presence, value: '' };
  const value = fieldFilters[slug];
  if (value) return { slug, op: 'eq', value };
  return null;
}

export type FilterCopy = {
  operator: string;
  operatorLabel: string;
  equals: string;
  empty: string;
  filled: string;
  valueLabel: string;
  choose: string;
  yes: string;
  no: string;
  findLabel: string;
  findPlaceholder: string;
  searching: string;
  searchFailed: string;
  retry: string;
};

const englishFilterCopy: FilterCopy = {
  operator: 'Operator',
  operatorLabel: 'Filter operator',
  equals: 'equals',
  empty: 'is empty',
  filled: 'is filled',
  valueLabel: 'Filter value',
  choose: 'Choose…',
  yes: 'true',
  no: 'false',
  findLabel: 'Find linked record',
  findPlaceholder: 'Find by name',
  searching: 'Looking…',
  searchFailed: 'Could not load linked records.',
  retry: 'Retry',
};

export const columnFilterCopy: FilterCopy = {
  operator: 'Условие',
  operatorLabel: 'Условие',
  equals: 'равно',
  empty: 'пусто',
  filled: 'заполнено',
  valueLabel: 'Значение',
  choose: 'Выберите…',
  yes: 'да',
  no: 'нет',
  findLabel: 'Найти связанную карточку',
  findPlaceholder: 'По названию',
  searching: 'Ищем…',
  searchFailed: 'Не удалось загрузить связанные карточки.',
  retry: 'Повторить',
};

export function AssetFilterEditor({
  companyId,
  field,
  draft,
  onChange,
  copy = englishFilterCopy,
}: {
  companyId: string;
  field: LayoutFieldSummary | null;
  draft: FilterDraft;
  onChange: (next: FilterDraft) => void;
  copy?: FilterCopy;
}) {
  const reference = field?.fieldType === 'ASSET_REFERENCE';
  const choices = ((field?.options as { choices?: Array<{ slug: string; label: string }> } | null)?.choices) ?? [];
  return (
    <>
      <label style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
        {copy.operator}
        <select
          aria-label={copy.operatorLabel}
          value={reference ? draft.op : 'eq'}
          disabled={!reference}
          onChange={(event) =>
            onChange({ ...draft, op: event.target.value as FilterDraft['op'], value: '' })
          }
          style={{ display: 'block', width: '100%', marginTop: 4 }}
        >
          <option value="eq">{copy.equals}</option>
          {reference && <option value="empty">{copy.empty}</option>}
          {reference && <option value="filled">{copy.filled}</option>}
        </select>
      </label>
      {draft.op === 'eq' && field?.fieldType === 'DROPDOWN' && (
        <select
          aria-label={copy.valueLabel}
          value={draft.value}
          onChange={(event) => onChange({ ...draft, value: event.target.value })}
          style={{ display: 'block', width: '100%', marginBottom: 6 }}
        >
          <option value="">{copy.choose}</option>
          {choices.map((choice) => (
            <option key={choice.slug} value={choice.slug}>
              {choice.label}
            </option>
          ))}
        </select>
      )}
      {draft.op === 'eq' && field?.fieldType === 'BOOLEAN' && (
        <select
          aria-label={copy.valueLabel}
          value={draft.value}
          onChange={(event) => onChange({ ...draft, value: event.target.value })}
          style={{ display: 'block', width: '100%', marginBottom: 6 }}
        >
          <option value="">{copy.choose}</option>
          <option value="true">{copy.yes}</option>
          <option value="false">{copy.no}</option>
        </select>
      )}
      {draft.op === 'eq' && reference && field && (
        <ReferenceValue
          companyId={companyId}
          targetLayoutId={(field.options as { targetLayoutId?: string } | null)?.targetLayoutId ?? ''}
          label={copy.findLabel}
          placeholder={copy.findPlaceholder}
          searching={copy.searching}
          searchFailed={copy.searchFailed}
          retry={copy.retry}
          onPick={(id) => onChange({ ...draft, value: id })}
        />
      )}
      {draft.op === 'eq' && field && field.fieldType !== 'DROPDOWN' && field.fieldType !== 'BOOLEAN' && !reference && (
        <input
          aria-label={copy.valueLabel}
          value={draft.value}
          onChange={(event) => onChange({ ...draft, value: event.target.value })}
          style={{ display: 'block', width: '100%', marginBottom: 6 }}
        />
      )}
    </>
  );
}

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
              <AssetFilterEditor
                companyId={companyId}
                field={field}
                draft={draft}
                onChange={setDraft}
              />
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

function isAborted(problem: unknown): boolean {
  return Boolean(
    problem &&
      typeof problem === 'object' &&
      (problem as { aborted?: unknown }).aborted === true,
  );
}

function ReferenceValue({
  companyId,
  targetLayoutId,
  label,
  placeholder,
  searching,
  searchFailed,
  retry,
  onPick,
}: {
  companyId: string;
  targetLayoutId: string;
  label: string;
  placeholder: string;
  searching: string;
  searchFailed: string;
  retry: string;
  onPick: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [items, setItems] = useState<Array<{ id: string; name: string }>>([]);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  useEffect(() => {
    if (!targetLayoutId) return;
    let cancelled = false;
    const controller = new AbortController();
    setPhase('loading');
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ layout: targetLayoutId, limit: '20' });
      if (query.trim()) params.set('q', query.trim());
      apiFetch<{ items: Array<{ id: string; name: string }> }>(
        `/companies/${companyId}/assets?${params.toString()}`,
        { signal: controller.signal },
      )
        .then((res) => {
          if (cancelled || isAborted(res.problem)) return;
          // Dismissed step-up is not a result and not a failure. Stay off the list.
          if (res.stepUpCancelled) {
            setPhase('idle');
            return;
          }
          const list = res.ok && res.data && Array.isArray(res.data.items) ? res.data.items : null;
          if (!list) {
            setPhase('error');
            return;
          }
          setItems(list);
          setPhase('ready');
        })
        .catch(() => {
          if (cancelled) return;
          setPhase('error');
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [companyId, targetLayoutId, query, attempt]);
  return (
    <div style={{ marginBottom: 6 }}>
      <input
        aria-label={label}
        value={query}
        placeholder={placeholder}
        onChange={(event) => setQuery(event.target.value)}
        style={{ display: 'block', width: '100%', marginBottom: 4 }}
      />
      {phase === 'loading' ? (
        <p style={{ margin: '0 0 4px', fontSize: 12, color: 'var(--muted)' }}>{searching}</p>
      ) : null}
      {phase === 'error' ? (
        <p role="alert" style={{ margin: '0 0 4px', fontSize: 12, color: 'var(--danger)' }}>
          {searchFailed}{' '}
          <button type="button" onClick={() => setAttempt((current) => current + 1)}>
            {retry}
          </button>
        </p>
      ) : null}
      {phase === 'ready' ? (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 120, overflow: 'auto' }}>
          {items.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onPick(item.id)} style={{ fontSize: 12 }}>
                {item.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
