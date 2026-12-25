'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LayoutFieldSummary } from '@weavestream/shared';
import { Btn, Icon } from '../ui';
import {
  AssetFilterEditor,
  activeFieldFilter,
  columnFilterCopy,
  isServerFilterableField,
  type FilterDraft,
} from './asset-list-controls';

/**
 * Filter menu for one visible column. Hidden columns and the phone card
 * list stay on the shared Filters button. Only server operators are offered.
 */
export function columnFilterAside({
  companyId,
  field,
  fieldFilters,
  presenceFilters,
  containsFilters = {},
  onApply,
  onClear,
}: {
  companyId: string;
  field: LayoutFieldSummary;
  fieldFilters: Record<string, string>;
  presenceFilters: Record<string, 'empty' | 'filled'>;
  containsFilters?: Record<string, string>;
  onApply: (draft: FilterDraft) => void;
  onClear: (slug: string) => void;
}): ReactNode {
  if (!isServerFilterableField(field)) return undefined;
  return (
    <AssetColumnFilterButton
      companyId={companyId}
      field={field}
      active={activeFieldFilter(field.slug, fieldFilters, presenceFilters, containsFilters)}
      onApply={onApply}
      onClear={() => onClear(field.slug)}
    />
  );
}

function AssetColumnFilterButton({
  companyId,
  field,
  active,
  onApply,
  onClear,
}: {
  companyId: string;
  field: LayoutFieldSummary;
  active: FilterDraft | null;
  onApply: (draft: FilterDraft) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterDraft>({ slug: field.slug, op: 'eq', value: '' });
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dialogId = useId();
  const label = active ? `Фильтр столбца ${field.name}, задан` : `Фильтр столбца ${field.name}`;

  const updatePosition = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect || typeof window === 'undefined') return;
    const width = Math.min(380, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    const estimated = 380;
    let top = rect.bottom + 4;
    if (top + estimated > window.innerHeight - 12 && rect.top > estimated) {
      top = Math.max(12, rect.top - estimated - 4);
    }
    setPosition({ left, top, width });
  }, []);

  const openMenu = useCallback(() => {
    setDraft(active ?? { slug: field.slug, op: 'eq', value: '' });
    updatePosition();
    setOpen(true);
  }, [active, field.slug, updatePosition]);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const node = dialogRef.current?.querySelector<HTMLElement>('select:not([disabled]), input, button');
    node?.focus();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || dialogRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close(true);
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, close, updatePosition]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={dialogId}
        title={label}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          if (open) close(false);
          else openMenu();
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            openMenu();
          }
        }}
        style={{
          all: 'unset',
          boxSizing: 'border-box',
          width: 18,
          height: 18,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 3,
          flexShrink: 0,
          cursor: 'pointer',
          color: active || open ? 'var(--accent)' : 'inherit',
          background: active || open ? 'var(--accent-soft)' : 'transparent',
        }}
      >
        <Icon.filter size={12} />
      </button>
      {open && position && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={dialogRef}
              id={dialogId}
              role="dialog"
              aria-label={`Фильтр столбца ${field.name}`}
              style={{
                position: 'fixed',
                left: position.left,
                top: position.top,
                width: position.width,
                zIndex: 40,
                maxHeight: 280,
                overflow: 'auto',
                background: 'var(--panel)',
                border: '1px solid var(--line-2)',
                borderRadius: 6,
                padding: 8,
                boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                textTransform: 'none',
                letterSpacing: 'normal',
                fontFamily: 'var(--font-sans, inherit)',
                color: 'var(--text)',
              }}
            >
              <AssetFilterEditor
                companyId={companyId}
                field={field}
                draft={draft}
                onChange={setDraft}
                copy={columnFilterCopy}
              />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Btn
                  type="button"
                  kind="primary"
                  size="sm"
                  disabled={(draft.op === 'eq' || draft.op === 'contains') && draft.value.trim() === ''}
                  onClick={() => {
                    onApply(draft);
                    close(true);
                  }}
                >
                  Применить
                </Btn>
                <Btn
                  type="button"
                  kind="outline"
                  size="sm"
                  disabled={!active}
                  onClick={() => {
                    onClear();
                    close(true);
                  }}
                >
                  Сбросить
                </Btn>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
