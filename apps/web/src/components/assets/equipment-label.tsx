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
}: {
  code: string;
  layoutName: string;
  modelLine: string;
  qr: { size: number; path: string };
  qrValue: string;
  variant?: LabelVariant;
}) {
  return (
    <section className="label-sheet" aria-label={`Наклейка ${code}`}>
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
