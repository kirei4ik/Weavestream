import React from 'react';

/**
 * One physical equipment sticker: permanent number, type, brand + model and
 * the QR that carries the identifier address. Server-safe (no hooks), so the
 * single-label page and the bulk print sheet render exactly the same thing —
 * the preview is the print.
 *
 * The number is always the registry's verified code: the caller refuses to
 * render a label without one. No personal data, IP or secret is placed here.
 */
export type LabelVariant = 'full' | 'short' | 'code';

/** «Полный», «краткий» (код и тип) или «только код». По умолчанию полный. */
export const LABEL_VARIANTS: readonly { id: LabelVariant; label: string }[] = [
  { id: 'full', label: 'Полная' },
  { id: 'short', label: 'Краткая' },
  { id: 'code', label: 'Только код' },
];

export function parseLabelVariant(raw: unknown): LabelVariant {
  return raw === 'short' || raw === 'code' ? raw : 'full';
}

export function EquipmentLabel({
  code,
  layoutName,
  modelLine,
  qr,
  qrValue,
  variant = 'full',
  frame,
}: {
  code: string;
  layoutName: string;
  modelLine: string;
  qr: { size: number; path: string };
  qrValue: string;
  variant?: LabelVariant;
  /** `roll` sizes the sticker to the thermal page (one label per sheet). */
  frame?: 'roll';
}) {
  return (
    <section className={frame === 'roll' ? 'label-sheet roll-label' : 'label-sheet'} aria-label={`Наклейка ${code}`}>
      <div className="label-text">
        <div className={variant === 'code' ? 'label-code label-code-only' : 'label-code'}>{code}</div>
        {variant !== 'code' && <div className="label-type">{layoutName}</div>}
        {variant === 'full' && modelLine && <div className="label-model">{modelLine}</div>}
      </div>
      <div className="label-qr">
        <svg viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={`QR ${qrValue}`} shapeRendering="crispEdges">
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.path} fill="#000" />
        </svg>
      </div>
    </section>
  );
}

/**
 * A4 self-adhesive sheet profile (task 04), millimetres.
 *
 * A4 210×297, 8 mm margins → 194×281 usable. A 60×40 mm sticker with a 4 mm
 * horizontal and 2 mm vertical gap gives 3 columns × 6 rows = 18 cells:
 * 3·60 + 2·4 = 188 ≤ 194 and 6·40 + 5·2 = 250 ≤ 281. Geometry that does not
 * fit the page is refused by `A4_SHEET` below instead of silently printing
 * over the margin — the physical sheet type still has to be confirmed on an
 * actual sample before a print run.
 */
export const A4_SHEET: {
  pageWidthMm: number; pageHeightMm: number; marginMm: number;
  cellWidthMm: number; cellHeightMm: number; gapXMm: number; gapYMm: number;
  readonly columns: number; readonly rows: number; readonly perPage: number;
} = {
  pageWidthMm: 210,
  pageHeightMm: 297,
  marginMm: 8,
  cellWidthMm: 60,
  cellHeightMm: 40,
  gapXMm: 4,
  gapYMm: 2,
  get columns(): number {
    return Math.floor((this.pageWidthMm - 2 * this.marginMm + this.gapXMm) / (this.cellWidthMm + this.gapXMm));
  },
  get rows(): number {
    return Math.floor((this.pageHeightMm - 2 * this.marginMm + this.gapYMm) / (this.cellHeightMm + this.gapYMm));
  },
  get perPage(): number {
    return this.columns * this.rows;
  },
};

/**
 * Thermal roll label sizes, mm. The roll width is fixed by the printer, the
 * length by the sticker on the liner; a label is one printed page, so the
 * chosen W×H is what the browser must be told as the paper size.
 */
export const ROLL_DEFAULT = { widthMm: 60, heightMm: 40 } as const;
export const ROLL_PRESETS: readonly { widthMm: number; heightMm: number; label: string }[] = [
  { widthMm: 60, heightMm: 40, label: '60×40' },
  { widthMm: 58, heightMm: 40, label: '58×40' },
  { widthMm: 50, heightMm: 30, label: '50×30' },
  { widthMm: 40, heightMm: 30, label: '40×30' },
];
export const ROLL_LIMITS = { minMm: 10, maxWidthMm: 210, maxHeightMm: 300 } as const;

/**
 * Named 50×30 mm thermal profile (task 13). One sticker is one page.
 * The QR stays the same 22 mm square as the 60×40 sticker, so the symbol
 * is not squeezed to fit the shorter label. Padding is the free margin.
 */
export const LABEL_PROFILE_50X30 = {
  id: '50x30',
  widthMm: 50,
  heightMm: 30,
  paddingMm: 2,
  gapMm: 2,
  qrMm: 22,
} as const;

export function isLabel50x30(size: { widthMm: number; heightMm: number }): boolean {
  return size.widthMm === LABEL_PROFILE_50X30.widthMm && size.heightMm === LABEL_PROFILE_50X30.heightMm;
}

/** True when the 50×30 profile keeps a square QR and a free margin inside the page. */
export function label50x30Fits(profile = LABEL_PROFILE_50X30): boolean {
  const innerWidth = profile.widthMm - 2 * profile.paddingMm;
  const innerHeight = profile.heightMm - 2 * profile.paddingMm;
  return (
    profile.qrMm === 22 &&
    profile.paddingMm >= 2 &&
    profile.qrMm <= innerHeight &&
    profile.qrMm + profile.gapMm < innerWidth &&
    profile.widthMm > profile.heightMm
  );
}

/** One label per printed page. Zero labels produce zero pages. */
export function rollLabelPageCount(count: number): number {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`Label count must be a non-negative integer, got ${String(count)}`);
  }
  return count;
}

/**
 * Screen and print rules for a thermal roll. The 50×30 profile locks the
 * QR box to a square. `@page` size is the sticker itself, with no extra
 * margin the printer could use to clip the code.
 */
export function rollLabelCss(size: { widthMm: number; heightMm: number }): string {
  const fitted = isLabel50x30(size);
  const padding = fitted ? LABEL_PROFILE_50X30.paddingMm : 2;
  const gap = fitted ? LABEL_PROFILE_50X30.gapMm : 3;
  const qr = fitted ? LABEL_PROFILE_50X30.qrMm : 22;
  return `
    .label-sheet.roll-label {
      width: ${size.widthMm}mm;
      height: ${size.heightMm}mm;
      min-height: 0;
      padding: ${padding}mm;
      gap: ${gap}mm;
      box-sizing: border-box;
    }
    .label-sheet.roll-label .label-qr {
      width: ${qr}mm;
      height: ${qr}mm;
    }
    @media print {
      @page { size: ${size.widthMm}mm ${size.heightMm}mm; margin: 0; }
      .label-page { padding: 0; }
      .label-sheet.roll-label {
        border: none;
        break-after: page;
        page-break-after: always;
      }
      .label-sheet.roll-label:last-of-type {
        break-after: auto;
        page-break-after: auto;
      }
    }
  `;
}

function parseMm(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return Number.isInteger(value) ? value : null;
}

/**
 * Effective roll size: explicit `?w=&h=` on the print page wins, then the
 * deployment's `LABEL_ROLL_WIDTH_MM` / `LABEL_ROLL_HEIGHT_MM`, then 60×40.
 * Values outside the sane label range are ignored — a mistyped millimetre
 * must not produce a 2-metre "label".
 */
export function resolveRollSize(
  query: { w?: unknown; h?: unknown },
  env: { widthMm?: string; heightMm?: string } = {},
): { widthMm: number; heightMm: number } {
  const { minMm, maxWidthMm, maxHeightMm } = ROLL_LIMITS;
  const valid = (value: number | null, max: number): value is number => value !== null && value >= minMm && value <= max;
  const qw = parseMm(query.w);
  const qh = parseMm(query.h);
  const ew = parseMm(env.widthMm);
  const eh = parseMm(env.heightMm);
  const widthMm = valid(qw, maxWidthMm) ? qw : valid(ew, maxWidthMm) ? ew : ROLL_DEFAULT.widthMm;
  const heightMm = valid(qh, maxHeightMm) ? qh : valid(eh, maxHeightMm) ? eh : ROLL_DEFAULT.heightMm;
  return { widthMm, heightMm };
}

export type SheetSlot<T> = { kind: 'empty' } | { kind: 'label'; item: T };

/**
 * First cell on the first A4 sheet, 1…perPage (task 26).
 * An empty query means cell 1. The value is not stored: the caller passes
 * only the current request.
 */
export function parseStartCell(
  raw: unknown,
  perPage: number,
): { ok: true; cell: number } | { ok: false; message: string } {
  if (!Number.isInteger(perPage) || perPage < 1) {
    return { ok: false, message: 'Профиль листа не задан.' };
  }
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: true, cell: 1 };
  }
  const text = typeof raw === 'string' ? raw.trim() : '';
  const rejected = `Первая ячейка должна быть целым числом от 1 до ${perPage}.`;
  if (!/^\d{1,3}$/.test(text)) return { ok: false, message: rejected };
  const cell = Number(text);
  if (cell < 1 || cell > perPage) {
    return { ok: false, message: `${rejected} Значение ${cell} отклонено.` };
  }
  return { ok: true, cell };
}

/**
 * Place labels on A4 sheets. `startCell` skips cells only on the first
 * sheet, left to right. Every later sheet starts at cell 1. No empty
 * trailing sheet is added.
 */
export function layoutSheetPages<T>(items: readonly T[], startCell: number, perPage: number): SheetSlot<T>[][] {
  if (!Number.isInteger(perPage) || perPage < 1) {
    throw new RangeError(`perPage must be a positive integer, got ${String(perPage)}`);
  }
  if (!Number.isInteger(startCell) || startCell < 1 || startCell > perPage) {
    throw new RangeError(`startCell must be from 1 to ${perPage}, got ${String(startCell)}`);
  }
  if (items.length === 0) return [];
  const pages: SheetSlot<T>[][] = [];
  const skip = startCell - 1;
  const first: SheetSlot<T>[] = Array.from({ length: skip }, () => ({ kind: 'empty' }));
  const firstTake = Math.min(items.length, perPage - skip);
  for (let index = 0; index < firstTake; index += 1) {
    first.push({ kind: 'label', item: items[index] as T });
  }
  pages.push(first);
  let cursor = firstTake;
  while (cursor < items.length) {
    const take = Math.min(perPage, items.length - cursor);
    const page: SheetSlot<T>[] = [];
    for (let index = 0; index < take; index += 1) {
      page.push({ kind: 'label', item: items[cursor + index] as T });
    }
    pages.push(page);
    cursor += take;
  }
  return pages;
}

/** Top-left of a 1-based cell on the physical A4 page, millimetres. */
export function cellOriginMm(
  cell: number,
  profile: {
    columns: number;
    marginMm: number;
    cellWidthMm: number;
    cellHeightMm: number;
    gapXMm: number;
    gapYMm: number;
    perPage: number;
  } = A4_SHEET,
): { xMm: number; yMm: number } {
  if (!Number.isInteger(cell) || cell < 1 || cell > profile.perPage) {
    throw new RangeError(`cell must be from 1 to ${profile.perPage}, got ${String(cell)}`);
  }
  const index = cell - 1;
  const column = index % profile.columns;
  const row = Math.floor(index / profile.columns);
  return {
    xMm: profile.marginMm + column * (profile.cellWidthMm + profile.gapXMm),
    yMm: profile.marginMm + row * (profile.cellHeightMm + profile.gapYMm),
  };
}

/** Query string for the bulk label page. A start of 1 is omitted so it is not carried forward. */
export function bulkLabelsQuery(options: {
  ids: string;
  sheet?: 'a4' | 'roll';
  variant?: LabelVariant;
  widthMm?: number;
  heightMm?: number;
  startCell?: number;
}): string {
  const params = new URLSearchParams();
  params.set('ids', options.ids);
  if (options.sheet) params.set('sheet', options.sheet);
  if (options.variant && options.variant !== 'full') params.set('variant', options.variant);
  if (options.sheet === 'roll' && options.widthMm && options.heightMm) {
    params.set('w', String(options.widthMm));
    params.set('h', String(options.heightMm));
  }
  if (options.sheet === 'a4' && options.startCell && options.startCell > 1) {
    params.set('start', String(options.startCell));
  }
  return params.toString();
}

/** Fails when the profile cannot fit — callers must not print a clipped sheet. */
export function assertSheetFits(profile = A4_SHEET): void {
  const width = profile.columns * profile.cellWidthMm + (profile.columns - 1) * profile.gapXMm;
  const height = profile.rows * profile.cellHeightMm + (profile.rows - 1) * profile.gapYMm;
  if (
    profile.columns < 1 ||
    profile.rows < 1 ||
    width > profile.pageWidthMm - 2 * profile.marginMm ||
    height > profile.pageHeightMm - 2 * profile.marginMm
  ) {
    throw new Error(`Label sheet geometry does not fit: ${width}×${height} mm`);
  }
}

/** Print styles shared by every label surface (single sticker and bulk sheet). */
export const LABEL_PRINT_CSS = `
  .label-page { padding: 24px; font-family: system-ui, sans-serif; }
  .label-toolbar { display: flex; gap: 12px; align-items: center; margin-bottom: 16px; flex-wrap: wrap; }
  .label-toolbar a { font-size: 13px; }
  .label-hint { font-size: 12px; color: #666; }
  .label-skipped { font-size: 12px; color: #7a3b00; background: #fff4e5; border: 1px solid #f0c48a; padding: 8px 10px; border-radius: 6px; margin-bottom: 12px; max-width: 60mm; }
  .label-sheet {
    width: 60mm; min-height: 40mm; padding: 3mm; box-sizing: border-box;
    border: 1px solid #111; display: flex; gap: 3mm; align-items: center;
    background: #fff;
  }
  .label-text { flex: 1 1 auto; min-width: 0; }
  .label-code { font-size: 12pt; font-weight: 700; letter-spacing: .02em; word-break: break-all; }
  .label-code-only { font-size: 15pt; }
  .label-type { font-size: 8pt; text-transform: uppercase; letter-spacing: .06em; color: #333; margin-top: 1mm; }
  .label-model { font-size: 8pt; color: #111; margin-top: 1mm; overflow-wrap: anywhere; hyphens: auto; }
  .label-qr { flex: 0 0 auto; width: 22mm; height: 22mm; }
  .label-qr svg { display: block; width: 100%; height: 100%; }
  /* A4 sheet grid (task 04): cells flow left to right, row by row; one
     .label-sheet-page per printed page, no trailing empty page. */
  .label-sheet-page { display: grid; grid-template-columns: repeat(var(--cols), var(--cell-w)); gap: var(--gap-y) var(--gap-x); margin-bottom: 8mm; }
  .label-cell-empty { min-height: var(--cell-h); }
  @media print {
    @page { margin: 8mm; }
    .label-page { padding: 0; }
    .no-print { display: none !important; }
    /* One sticker per printed page until task 04 adds the A4 grid. */
    .label-sheet { border: 1px solid #111; break-inside: avoid; break-after: page; }
    .label-sheet:last-of-type { break-after: auto; }
    .label-grid .label-sheet { break-after: auto; }
    .label-sheet-page { page-break-after: always; break-after: page; margin-bottom: 0; }
    .label-sheet-page:last-of-type { page-break-after: auto; break-after: auto; }
  }
`;
