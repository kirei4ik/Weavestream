import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { qrSvgPath } from '../../lib/qr-svg';
import {
  A4_SHEET,
  EquipmentLabel,
  LABEL_PRINT_CSS,
  LABEL_PROFILE_50X30,
  LABEL_WORKLIST_CSS,
  WORKLIST_ROWS_PER_PAGE,
  assertSheetFits,
  bulkLabelsQuery,
  cellOriginMm,
  effectiveLabelVariant,
  equipmentKindLabel,
  equipmentReferenceText,
  equipmentSerial,
  isLabel50x30,
  label50x30Fits,
  layoutSheetPages,
  layoutWorklistPages,
  parseStartCell,
  ROLL_PRESETS,
  rollLabelCss,
  rollLabelMetrics,
  rollLabelPageCount,
  rollLabelSupportsFull,
} from './equipment-label';

describe('label composition', () => {
  const fields = [
    {
      slug: 'kind',
      options: {
        choices: [
          { slug: 'opt_1', label: 'MON — Монитор' },
          { slug: 'v2', label: 'NB — Ноутбук' },
        ],
      },
    },
  ];

  function render(variant: 'full' | 'short' | 'code') {
    return renderToStaticMarkup(
      React.createElement(EquipmentLabel, {
        code: 'IT-00137',
        kindLabel: equipmentKindLabel(fields, { kind: 'opt_1' }),
        modelLine: 'Dell P2422H',
        serial: equipmentSerial({ serial: '  SN-77  ' }),
        qr: qrSvgPath('https://id.example/IT-00137'),
        qrValue: 'https://id.example/IT-00137',
        variant,
      }),
    );
  }

  it('prints the device kind without the layout name or option code', () => {
    expect(equipmentKindLabel(fields, { kind: 'opt_1' })).toBe('Монитор');
    expect(equipmentKindLabel(fields, { kind: 'v2' })).toBe('Ноутбук');
    expect(equipmentKindLabel(fields, {})).toBe('');
    expect(equipmentKindLabel([], { kind: 'Сервер' })).toBe('Сервер');
  });

  it('shows kind, model and serial in full, kind only in short, code only in code', () => {
    const full = render('full');
    expect(full).toContain('Монитор');
    expect(full).toContain('Dell P2422H');
    expect(full).toContain('SN-77');
    expect(full).not.toContain('Периферия и мобильные устройства');

    const short = render('short');
    expect(short).toContain('Монитор');
    expect(short).not.toContain('SN-77');
    expect(short).not.toContain('Dell P2422H');

    const code = render('code');
    expect(code).toContain('IT-00137');
    expect(code).not.toContain('Монитор');
    expect(code).not.toContain('SN-77');
  });

  it('keeps sticker text dark on the white label background', () => {
    expect(LABEL_PRINT_CSS).toContain('background: #fff; color: #111;');
    expect(LABEL_PRINT_CSS).toContain('.label-serial');
  });

  it('hides the company shell and mobile bar when printing labels', () => {
    expect(LABEL_PRINT_CSS).toContain('body:has(.label-page) .company-shell-root');
    expect(LABEL_PRINT_CSS).toContain('body:has(.label-page) .company-shell-root > aside');
    expect(LABEL_PRINT_CSS).toContain('body:has(.label-page) .company-shell-root .mobile-only');
    expect(LABEL_PRINT_CSS).toContain('body:has(.label-page) .company-shell-root > main.scroll');
  });
});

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

describe('available sticker stock sizes', () => {
  it('offers exactly the two stock sizes 57×39 and 30×20', () => {
    expect(ROLL_PRESETS.map((preset) => preset.label)).toEqual(['57×39', '30×20']);
  });

  it('keeps the full card only where its text column fits', () => {
    expect(rollLabelSupportsFull({ widthMm: 57, heightMm: 39 })).toBe(true);
    expect(rollLabelSupportsFull({ widthMm: 30, heightMm: 20 })).toBe(false);
    expect(effectiveLabelVariant({ widthMm: 57, heightMm: 39 }, 'full')).toBe('full');
    expect(effectiveLabelVariant({ widthMm: 30, heightMm: 20 }, 'full')).toBe('short');
    expect(effectiveLabelVariant({ widthMm: 30, heightMm: 20 }, 'short')).toBe('short');
    expect(effectiveLabelVariant({ widthMm: 30, heightMm: 20 }, 'code')).toBe('code');
  });

  it('fits QR and text inside a 30×20 mm sticker', () => {
    const size = { widthMm: 30, heightMm: 20 };
    const metrics = rollLabelMetrics(size);
    expect(metrics).toEqual({ paddingMm: 1, gapMm: 1, qrMm: 16, compact: true });
    expect(metrics.qrMm + 2 * metrics.paddingMm).toBeLessThanOrEqual(size.heightMm);
    expect(metrics.qrMm + metrics.gapMm + 12).toBeLessThanOrEqual(size.widthMm);
    const css = rollLabelCss(size);
    expect(css).toContain('@page { size: 30mm 20mm; margin: 0; }');
    expect(css).toContain('width: 16mm');
    expect(css).toContain('height: 16mm');
    expect(css).toContain('.label-sheet.roll-label .label-code { font-size: 7pt; }');
  });

  it('keeps the full 22 mm QR on a 57×39 mm sticker', () => {
    const size = { widthMm: 57, heightMm: 39 };
    expect(rollLabelMetrics(size)).toEqual({ paddingMm: 2, gapMm: 3, qrMm: 22, compact: false });
    const css = rollLabelCss(size);
    expect(css).toContain('@page { size: 57mm 39mm; margin: 0; }');
    expect(css).toContain('width: 22mm');
    expect(css).toContain('height: 22mm');
  });
});

describe('A4 worklist for an external person', () => {
  it('resolves place and responsible names without raw UUIDs', () => {
    const refs = {
      'loc-1': { name: 'Кабинет 305' },
      'emp-1': { name: 'Иванов И.И.' },
    };
    expect(equipmentReferenceText({ location: 'loc-1', employee: 'emp-1' }, refs, 'location')).toBe('Кабинет 305');
    expect(equipmentReferenceText({ location: 'loc-1', employee: 'emp-1' }, refs, 'employee')).toBe('Иванов И.И.');
    expect(
      equipmentReferenceText({ location: '00000000-0000-0000-0000-000000000000' }, refs, 'location'),
    ).toBe('');
    expect(equipmentReferenceText({}, refs, 'employee')).toBe('');
  });

  it('splits a batch into A4 pages without an empty trailing page', () => {
    expect(layoutWorklistPages([])).toEqual([]);
    expect(layoutWorklistPages(['a'])).toEqual([['a']]);
    const full = Array.from({ length: WORKLIST_ROWS_PER_PAGE }, (_, index) => `L${index}`);
    expect(layoutWorklistPages(full)).toHaveLength(1);
    const next = layoutWorklistPages([...full, 'extra']);
    expect(next).toHaveLength(2);
    expect(next[1]).toEqual(['extra']);
    expect(() => layoutWorklistPages(['x'], 0)).toThrow(RangeError);
  });

  it('prints an A4 landscape page with checkboxes and a comment column', () => {
    expect(WORKLIST_ROWS_PER_PAGE).toBe(16);
    expect(LABEL_WORKLIST_CSS).toContain('@page { size: A4 landscape; margin: 8mm; }');
    expect(LABEL_WORKLIST_CSS).toContain('background: #fff; color: #111;');
    expect(LABEL_WORKLIST_CSS).toContain('.worklist-check');
    expect(bulkLabelsQuery({ ids: 'a,b', sheet: 'worklist' })).toContain('sheet=worklist');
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
