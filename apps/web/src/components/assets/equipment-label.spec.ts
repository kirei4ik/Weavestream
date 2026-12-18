import { qrSvgPath } from '../../lib/qr-svg';
import {
  A4_SHEET,
  LABEL_PROFILE_50X30,
  assertSheetFits,
  bulkLabelsQuery,
  cellOriginMm,
  isLabel50x30,
  label50x30Fits,
  layoutSheetPages,
  parseStartCell,
  rollLabelCss,
  rollLabelPageCount,
} from './equipment-label';

describe('50×30 label profile', () => {
  it('fits one landscape page with a square QR and a free margin', () => {
    expect(label50x30Fits()).toBe(true);
    expect(isLabel50x30(LABEL_PROFILE_50X30)).toBe(true);
    expect(LABEL_PROFILE_50X30.widthMm).toBe(50);
    expect(LABEL_PROFILE_50X30.heightMm).toBe(30);
    const css = rollLabelCss(LABEL_PROFILE_50X30);
    expect(css).toContain('@page { size: 50mm 30mm; margin: 0; }');
    expect(css).toContain('width: 22mm');
    expect(css).toContain('height: 22mm');
    expect(css).toContain('page-break-after: always');
    expect(css).toContain('break-after: auto');
  });

  it('prints one page per label for one and three records', () => {
    expect(rollLabelPageCount(1)).toBe(1);
    expect(rollLabelPageCount(3)).toBe(3);
    expect(rollLabelPageCount(0)).toBe(0);
    expect(() => rollLabelPageCount(-1)).toThrow(RangeError);
  });

  it('keeps the QR square and inside its quiet zone', () => {
    const value = 'https://id.example/IT-00042';
    const qr = qrSvgPath(value);
    expect(qr.size).toBeGreaterThan(0);
    const moves = [...qr.path.matchAll(/M(\d+) (\d+)h(\d+)/g)];
    expect(moves.length).toBeGreaterThan(0);
    for (const match of moves) {
      const x = Number(match[1]);
      const y = Number(match[2]);
      const run = Number(match[3]);
      expect(x).toBeGreaterThanOrEqual(2);
      expect(y).toBeGreaterThanOrEqual(2);
      expect(x + run).toBeLessThanOrEqual(qr.size);
      expect(y + 1).toBeLessThanOrEqual(qr.size);
    }
  });
});

describe('A4 start cell', () => {
  const perPage = A4_SHEET.perPage;

  beforeAll(() => {
    assertSheetFits();
    expect(perPage).toBe(18);
  });

  it('accepts 1, 8 and N and rejects 0 and N+1', () => {
    expect(parseStartCell(undefined, perPage)).toEqual({ ok: true, cell: 1 });
    expect(parseStartCell('1', perPage)).toEqual({ ok: true, cell: 1 });
    expect(parseStartCell('8', perPage)).toEqual({ ok: true, cell: 8 });
    expect(parseStartCell(String(perPage), perPage)).toEqual({ ok: true, cell: perPage });
    expect(parseStartCell('0', perPage).ok).toBe(false);
    expect(parseStartCell(String(perPage + 1), perPage).ok).toBe(false);
    expect(parseStartCell('1.5', perPage).ok).toBe(false);
    expect(parseStartCell('-1', perPage).ok).toBe(false);
  });

  it('leaves the first seven cells empty and starts the next sheet at cell 1', () => {
    const labels = Array.from({ length: 12 }, (_, index) => `L${index + 1}`);
    const pages = layoutSheetPages(labels, 8, perPage);
    expect(pages).toHaveLength(2);
    expect(pages[0]!.filter((slot) => slot.kind === 'empty')).toHaveLength(7);
    expect(pages[0]![7]).toEqual({ kind: 'label', item: 'L1' });
    expect(pages[0]!.filter((slot) => slot.kind === 'label')).toHaveLength(11);
    expect(pages[1]!.some((slot) => slot.kind === 'empty')).toBe(false);
    expect(pages[1]![0]).toEqual({ kind: 'label', item: 'L12' });
    expect(cellOriginMm(8).xMm).toBe(cellOriginMm(2).xMm);
    expect(cellOriginMm(8).yMm).toBeGreaterThan(cellOriginMm(1).yMm);
    expect(cellOriginMm(1)).toEqual({ xMm: A4_SHEET.marginMm, yMm: A4_SHEET.marginMm });
  });

  it('fills the last cell when starting at N and does not add an empty page', () => {
    const pages = layoutSheetPages(['only'], perPage, perPage);
    expect(pages).toHaveLength(1);
    expect(pages[0]!.filter((slot) => slot.kind === 'empty')).toHaveLength(perPage - 1);
    expect(pages[0]![perPage - 1]).toEqual({ kind: 'label', item: 'only' });
    expect(() => layoutSheetPages(['x'], perPage + 1, perPage)).toThrow(RangeError);
  });

  it('keeps a start cell only on the A4 query for this job', () => {
    expect(bulkLabelsQuery({ ids: 'a,b', sheet: 'a4', startCell: 8 })).toContain('start=8');
    expect(bulkLabelsQuery({ ids: 'a,b', sheet: 'a4', startCell: 1 })).not.toContain('start=');
    expect(bulkLabelsQuery({ ids: 'a,b', sheet: 'roll', widthMm: 50, heightMm: 30, startCell: 8 })).not.toContain(
      'start=',
    );
    expect(bulkLabelsQuery({ ids: 'a,b', sheet: 'roll', widthMm: 50, heightMm: 30 })).toContain('w=50');
    expect(bulkLabelsQuery({ ids: 'a,b', sheet: 'roll', widthMm: 50, heightMm: 30, variant: 'short' })).toContain(
      'variant=short',
    );
  });
});
