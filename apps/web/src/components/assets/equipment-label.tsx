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
export function EquipmentLabel({
  code,
  layoutName,
  modelLine,
  qr,
  qrValue,
}: {
  code: string;
  layoutName: string;
  modelLine: string;
  qr: { size: number; path: string };
  qrValue: string;
}) {
  return (
    <section className="label-sheet" aria-label={`Наклейка ${code}`}>
      <div className="label-text">
        <div className="label-code">{code}</div>
        <div className="label-type">{layoutName}</div>
        {modelLine && <div className="label-model">{modelLine}</div>}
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
  .label-type { font-size: 8pt; text-transform: uppercase; letter-spacing: .06em; color: #333; margin-top: 1mm; }
  .label-model { font-size: 8pt; color: #111; margin-top: 1mm; overflow-wrap: anywhere; hyphens: auto; }
  .label-qr { flex: 0 0 auto; width: 22mm; height: 22mm; }
  .label-qr svg { display: block; width: 100%; height: 100%; }
  @media print {
    @page { margin: 8mm; }
    .label-page { padding: 0; }
    .no-print { display: none !important; }
    /* One sticker per printed page until task 04 adds the A4 grid. */
    .label-sheet { border: 1px solid #111; break-inside: avoid; break-after: page; }
    .label-sheet:last-of-type { break-after: auto; }
  }
`;
