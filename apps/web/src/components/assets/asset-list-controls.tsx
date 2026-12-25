'use client';

import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { CONTAINS_FILTER_FIELD_TYPES, FILTERABLE_FIELD_TYPES, type LayoutFieldSummary } from '@weavestream/shared';
import { apiFetch } from '../../lib/api';
import type { AssetColumnPrefs } from '../../lib/asset-column-prefs';
import { Btn, Icon, RadioOption } from '../ui';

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
    <div role="dialog" aria-label={label} className="asset-popover-panel">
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
  op: 'eq' | 'contains' | 'empty' | 'filled';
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
  if (draft.op === 'contains') {
    return {
      [`op.${draft.slug}`]: 'contains',
      [`field.${draft.slug}`]: draft.value.trim(),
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
  containsFilters: Record<string, string> = {},
): FilterDraft | null {
  const contains = containsFilters[slug];
  if (contains) return { slug, op: 'contains', value: contains };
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
  contains: string;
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
  contains: 'содержит',
};

/** Human label for one applied field filter chip, resolving dropdown and reference values. */
export function fieldFilterChipLabel(
  slug: string,
  value: string,
  fields: readonly LayoutFieldSummary[],
  referenceName?: string | null,
): string {
  const field = fields.find((item) => item.slug === slug);
  let shown = value;
  if (field?.fieldType === 'DROPDOWN') {
    const choices = ((field.options as { choices?: Array<{ slug: string; label: string }> } | null)?.choices) ?? [];
    shown = choices.find((choice) => choice.slug === value)?.label ?? value;
  } else if (field?.fieldType === 'BOOLEAN') {
    shown = value === 'true' ? 'да' : 'нет';
  } else if (field?.fieldType === 'ASSET_REFERENCE' && referenceName) {
    shown = referenceName;
  }
  return `${field?.name ?? slug}: ${shown}`;
}

/** Human label for a contains chip. */
export function containsFilterChipLabel(
  slug: string,
  value: string,
  fields: readonly LayoutFieldSummary[],
): string {
  const field = fields.find((item) => item.slug === slug);
  return `${field?.name ?? slug} ${columnFilterCopy.contains}: ${value}`;
}

/** Human label for an is-empty / is-filled chip. */
export function presenceFilterChipLabel(
  slug: string,
  op: 'empty' | 'filled',
  fields: readonly LayoutFieldSummary[],
): string {
  const field = fields.find((item) => item.slug === slug);
  return `${field?.name ?? slug}: ${op === 'empty' ? 'пусто' : 'заполнено'}`;
}

export function AssetFilterEditor({
  companyId,
  field,
  draft,
  onChange,
  copy = columnFilterCopy,
}: {
  companyId: string;
  field: LayoutFieldSummary | null;
  draft: FilterDraft;
  onChange: (next: FilterDraft) => void;
  copy?: FilterCopy;
}) {
  const radioName = useId();
  const reference = field?.fieldType === 'ASSET_REFERENCE';
  const textLike = field != null && CONTAINS_FILTER_FIELD_TYPES.has(field.fieldType);
  const choices = ((field?.options as { choices?: Array<{ slug: string; label: string }> } | null)?.choices) ?? [];
  const changeOperator = (op: FilterDraft['op']) =>
    onChange({ ...draft, op, value: op === 'empty' || op === 'filled' ? '' : draft.value });
  return (
    <>
      {reference && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 8px' }}>
          <legend style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 4 }}>{copy.operator}</legend>
          <div style={{ display: 'grid', gap: 4 }}>
            <RadioOption
              name={`${radioName}-op`}
              dense
              checked={draft.op === 'eq'}
              onChange={() => changeOperator('eq')}
              label={copy.equals}
            />
            <RadioOption
              name={`${radioName}-op`}
              dense
              checked={draft.op === 'empty'}
              onChange={() => changeOperator('empty')}
              label={copy.empty}
            />
            <RadioOption
              name={`${radioName}-op`}
              dense
              checked={draft.op === 'filled'}
              onChange={() => changeOperator('filled')}
              label={copy.filled}
            />
          </div>
        </fieldset>
      )}
      {textLike && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 8px' }}>
          <legend style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 4 }}>{copy.operator}</legend>
          <div style={{ display: 'grid', gap: 4 }}>
            <RadioOption
              name={`${radioName}-op`}
              dense
              checked={draft.op === 'eq'}
              onChange={() => changeOperator('eq')}
              label={copy.equals}
            />
            <RadioOption
              name={`${radioName}-op`}
              dense
              checked={draft.op === 'contains'}
              onChange={() => changeOperator('contains')}
              label={copy.contains}
            />
            <RadioOption
              name={`${radioName}-op`}
              dense
              checked={draft.op === 'empty'}
              onChange={() => changeOperator('empty')}
              label={copy.empty}
            />
            <RadioOption
              name={`${radioName}-op`}
              dense
              checked={draft.op === 'filled'}
              onChange={() => changeOperator('filled')}
              label={copy.filled}
            />
          </div>
        </fieldset>
      )}
      {draft.op === 'eq' && field?.fieldType === 'DROPDOWN' && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 8px' }}>
          <legend style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 4 }}>{copy.valueLabel}</legend>
          <div style={{ display: 'grid', gap: 4, maxHeight: 180, overflow: 'auto' }}>
            {choices.map((choice) => (
              <RadioOption
                key={choice.slug}
                name={`${radioName}-value`}
                dense
                checked={draft.value === choice.slug}
                onChange={() => onChange({ ...draft, value: choice.slug })}
                label={choice.label}
              />
            ))}
          </div>
        </fieldset>
      )}
      {draft.op === 'eq' && field?.fieldType === 'BOOLEAN' && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 8px' }}>
          <legend style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 4 }}>{copy.valueLabel}</legend>
          <div style={{ display: 'grid', gap: 4 }}>
            <RadioOption
              name={`${radioName}-value`}
              dense
              checked={draft.value === 'true'}
              onChange={() => onChange({ ...draft, value: 'true' })}
              label={copy.yes}
            />
            <RadioOption
              name={`${radioName}-value`}
              dense
              checked={draft.value === 'false'}
              onChange={() => onChange({ ...draft, value: 'false' })}
              label={copy.no}
            />
          </div>
        </fieldset>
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
          value={draft.value}
          onPick={(id) => onChange({ ...draft, value: id })}
        />
      )}
      {(draft.op === 'eq' || draft.op === 'contains') && field && field.fieldType !== 'DROPDOWN' && field.fieldType !== 'BOOLEAN' && !reference && (
        <label style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
          {copy.valueLabel}
          <input
            aria-label={copy.valueLabel}
            value={draft.value}
            onChange={(event) => onChange({ ...draft, value: event.target.value })}
            style={{ display: 'block', width: '100%', marginTop: 4, marginBottom: 6 }}
          />
        </label>
      )}
    </>
  );
}

export function AssetFiltersButton({
  companyId,
  fields,
  active,
  activeCount,
  onApply,
  onClear,
}: {
  companyId: string;
  fields: LayoutFieldSummary[];
  active: boolean;
  /** Number of active conditions shown as a badge; defaults to active ? 1 : 0. */
  activeCount?: number;
  onApply: (draft: FilterDraft) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const fieldListId = useId();
  const count = activeCount ?? (active ? 1 : 0);
  const [draft, setDraft] = useState<FilterDraft>({ slug: fields[0]?.slug ?? '', op: 'eq', value: '' });
  const field = fields.find((item) => item.slug === draft.slug) ?? null;
  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        aria-expanded={open}
        aria-label="Filters"
        style={buttonStyle(active || open)}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon.filter size={12} />
        Filters
        {count > 0 && (
          <span
            aria-hidden="true"
            style={{
              display: 'inline-grid',
              placeItems: 'center',
              minWidth: 16,
              height: 16,
              padding: '0 4px',
              borderRadius: 8,
              background: 'var(--accent)',
              color: 'var(--accent-fill-ink)',
              fontSize: 10,
              fontWeight: 700,
            }}
          >
            {count}
          </span>
        )}
      </button>
      {open && (
        <Panel label="Filters">
          {fields.length === 0 ? (
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--muted)' }}>No filterable fields.</p>
          ) : (
            <>
              <fieldset style={{ border: 0, padding: 0, margin: '0 0 10px' }}>
                <legend style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 4 }}>Поле</legend>
                <div style={{ display: 'grid', gap: 4, maxHeight: 240, overflow: 'auto' }}>
                  {fields.map((item) => (
                    <RadioOption
                      key={item.id}
                      name={`${fieldListId}-field`}
                      dense
                      checked={item.slug === draft.slug}
                      onChange={() => setDraft({ slug: item.slug, op: 'eq', value: '' })}
                      label={item.name}
                    />
                  ))}
                </div>
              </fieldset>
              <AssetFilterEditor
                companyId={companyId}
                field={field}
                draft={draft}
                onChange={setDraft}
              />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Btn
                  type="button"
                  kind="primary"
                  size="sm"
                  disabled={(draft.op === 'eq' || draft.op === 'contains') && draft.value.trim() === ''}
                  onClick={() => {
                    onApply(draft);
                    setOpen(false);
                  }}
                >
                  Применить
                </Btn>
                <Btn
                  type="button"
                  kind="outline"
                  size="sm"
                  onClick={onClear}
                >
                  Сбросить
                </Btn>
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
  value,
  onPick,
}: {
  companyId: string;
  targetLayoutId: string;
  label: string;
  placeholder: string;
  searching: string;
  searchFailed: string;
  retry: string;
  value: string;
  onPick: (id: string) => void;
}) {
  const radioName = useId();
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
      const params = new URLSearchParams({ layout: targetLayoutId, limit: '50' });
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
      <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 4 }}>{label}</div>
      <input
        aria-label={label}
        value={query}
        placeholder={placeholder}
        onChange={(event) => setQuery(event.target.value)}
        style={{
          display: 'block',
          width: '100%',
          marginBottom: 6,
          padding: '7px 9px',
          fontSize: 13,
          boxSizing: 'border-box',
        }}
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
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 320, overflow: 'auto', display: 'grid', gap: 4 }}>
          {items.map((item) => (
            <li key={item.id}>
              <RadioOption
                name={`${radioName}-ref`}
                dense
                checked={value === item.id}
                onChange={() => onPick(item.id)}
                label={item.name}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
