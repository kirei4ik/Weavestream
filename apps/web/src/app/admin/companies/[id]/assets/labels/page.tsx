import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import React from 'react';
import { requireMe } from '../../../../../../lib/server-api/auth';
import { getAsset } from '../../../../../../lib/server-api/assets';
import {
  EQUIPMENT_ID_BASE_URL,
  EQUIPMENT_REGISTRY_TIMEOUT_MS,
  EQUIPMENT_REGISTRY_TOKEN,
  EQUIPMENT_REGISTRY_URL,
} from '../../../../../../lib/api-config';
import { lookupAssetCodes, normalizeEquipmentCode } from '../../../../../../lib/equipment-registry-client';
import { qrSvgPath } from '../../../../../../lib/qr-svg';
import {
  A4_SHEET,
  assertSheetFits,
  bulkLabelsQuery,
  EquipmentLabel,
  LABEL_PRINT_CSS,
  LABEL_PROFILE_50X30,
  LABEL_VARIANTS,
  layoutSheetPages,
  parseLabelVariant,
  parseStartCell,
  resolveRollSize,
  rollLabelCss,
  rollLabelPageCount,
  ROLL_PRESETS,
} from '../../../../../../components/assets/equipment-label';
import { LabelPrintButton } from '../[assetId]/label/print-button';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Пакетная печать наклеек',
  robots: { index: false, follow: false },
};

const EQUIPMENT_LAYOUT_SLUGS = new Set(['computer', 'office', 'peripheral', 'server', 'network', 'nas']);
const MAX_LABELS = 200;

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ids?: string; auto?: string; sheet?: string; variant?: string; w?: string; h?: string; start?: string; profile?: string }>;
};

/**
 * Bulk sticker print for the All-assets selection (task 02).
 *
 * The ids come from the selection in the order the operator picked them. Every
 * id is re-read on the server with this session's cookie, so a selected row
 * the operator can no longer read is skipped instead of printed; a skipped id
 * never contributes a name, a code or a card link to the page. `?auto=1` opens
 * the browser dialog, which still leaves the button usable if it is dismissed.
 */
export default async function BulkLabelsPage({ params, searchParams }: PageProps) {
  const { id: companyId } = await params;
  const { ids: idsParam, auto, sheet, variant: variantParam, w, h, start: startParam, profile } = await searchParams;
  const variant = parseLabelVariant(variantParam);
  // `sheet=a4` lays the same stickers out on A4 self-adhesive sheets (task 04);
  // `sheet=roll` targets a thermal roll printer: the page itself is one label
  // (60×40 mm, zero margins) so labels print one after another without gaps.
  // The default stays one sticker per printed page (task 02).
  const useSheet = sheet === 'a4';
  const useRoll = !useSheet && (sheet === 'roll' || profile === LABEL_PROFILE_50X30.id);
  if (useSheet) assertSheetFits(A4_SHEET);
  // Размер ленты: именованный профиль 50×30, иначе ?w=&h=, иначе переменные
  // деплоя, иначе 60×40. Сдвиг ячейки относится только к листу А4.
  const roll = profile === LABEL_PROFILE_50X30.id
    ? { widthMm: LABEL_PROFILE_50X30.widthMm, heightMm: LABEL_PROFILE_50X30.heightMm }
    : useRoll
      ? resolveRollSize({ w, h }, { widthMm: process.env.LABEL_ROLL_WIDTH_MM, heightMm: process.env.LABEL_ROLL_HEIGHT_MM })
      : { widthMm: A4_SHEET.cellWidthMm, heightMm: A4_SHEET.cellHeightMm };
  const start = useSheet ? parseStartCell(startParam, A4_SHEET.perPage) : { ok: true as const, cell: 1 };
  const labelQuery = (options: { sheet?: 'a4' | 'roll'; variant?: typeof variant; widthMm?: number; heightMm?: number; startCell?: number }) =>
    bulkLabelsQuery({
      ids: idsParam ?? '',
      ...options,
      variant: options.variant ?? variant,
    });

  await requireMe();
  if (!idsParam) notFound();

  const ids = Array.from(
    new Set(
      idsParam
        .split(',')
        .map((value) => value.trim())
        .filter((value) => /^[0-9a-fA-F-]{36}$/.test(value)),
    ),
  ).slice(0, MAX_LABELS);
  if (ids.length === 0) notFound();

  const printable: { id: string; code: string; layoutName: string; modelLine: string; qrValue: string }[] = [];
  const skipped = { unreadable: 0, archived: 0, notEquipment: 0, noCode: 0, mismatch: 0, registryDown: 0 };

  for (const id of ids) {
    const asset = await getAsset(companyId, id);
    // An id the operator may not read is indistinguishable from one that does
    // not exist: it is counted, never named.
    if (!asset) {
      skipped.unreadable += 1;
      continue;
    }
    if (asset.archivedAt) {
      skipped.archived += 1;
      continue;
    }
    if (!EQUIPMENT_LAYOUT_SLUGS.has(asset.layoutSlug)) {
      skipped.notEquipment += 1;
      continue;
    }
    const codes = await lookupAssetCodes(companyId, id, {
      baseUrl: EQUIPMENT_REGISTRY_URL,
      token: EQUIPMENT_REGISTRY_TOKEN,
      timeoutMs: EQUIPMENT_REGISTRY_TIMEOUT_MS,
    });
    if (codes.kind === 'unavailable') {
      skipped.registryDown += 1;
      continue;
    }
    if (!codes.primary) {
      skipped.noCode += 1;
      continue;
    }
    const cardNumber = typeof asset.fieldValues['inventory_no'] === 'string' ? asset.fieldValues['inventory_no'] : null;
    if (cardNumber && normalizeEquipmentCode(cardNumber) !== codes.primary) {
      skipped.mismatch += 1;
      continue;
    }
    const qrValue = `${EQUIPMENT_ID_BASE_URL.replace(/\/+$/, '')}/${encodeURIComponent(codes.primary)}`;
    const brand = typeof asset.fieldValues['brand'] === 'string' ? asset.fieldValues['brand'].trim() : '';
    const model = typeof asset.fieldValues['model'] === 'string' ? asset.fieldValues['model'].trim() : '';
    printable.push({
      id,
      code: codes.primary,
      layoutName: asset.layoutName,
      modelLine: [brand, model].filter(Boolean).join(' '),
      qrValue,
    });
  }

  const skippedNotes = [
    skipped.archived ? `${skipped.archived} в архиве` : null,
    skipped.notEquipment ? `${skipped.notEquipment} не оборудование` : null,
    skipped.noCode ? `${skipped.noCode} без подтверждённого номера` : null,
    skipped.mismatch ? `${skipped.mismatch} с несовпадающим номером` : null,
    skipped.unreadable ? `${skipped.unreadable} недоступно` : null,
    skipped.registryDown ? `${skipped.registryDown} без ответа реестра` : null,
  ].filter(Boolean);
  const sheetPages = useSheet && start.ok ? layoutSheetPages(printable, start.cell, A4_SHEET.perPage) : null;

  return (
    <main className="label-page">
      <style>{LABEL_PRINT_CSS}</style>
      {useRoll && <style>{rollLabelCss(roll)}</style>}
      <div className="label-toolbar no-print">
        <LabelPrintButton auto={auto === '1'} disabled={printable.length === 0 || !start.ok} />
        <Link href={`/admin/companies/${companyId}/assets`}>К списку</Link>
        <div className="label-sheet-toggle no-print">
          Раскладка:{' '}
          <Link
            href={`/admin/companies/${companyId}/assets/labels?${labelQuery({})}`}
            style={{ fontWeight: !useSheet && !useRoll ? 700 : 400, marginRight: 8 }}
          >
            По одной на страницу
          </Link>
          <Link
            href={`/admin/companies/${companyId}/assets/labels?${labelQuery({ sheet: 'a4', startCell: start.ok ? start.cell : undefined })}`}
            style={{ fontWeight: useSheet ? 700 : 400, marginRight: 8 }}
          >
            Лист А4
          </Link>
          <Link
            href={`/admin/companies/${companyId}/assets/labels?${labelQuery({ sheet: 'roll', widthMm: roll.widthMm, heightMm: roll.heightMm })}`}
            style={{ fontWeight: useRoll ? 700 : 400, marginRight: 8 }}
          >
            Лента
          </Link>
          {useRoll && (
            <>
              <span style={{ color: '#666', marginRight: 6 }}>размер, мм:</span>
              {ROLL_PRESETS.map((preset) => (
                <Link
                  key={preset.label}
                  href={`/admin/companies/${companyId}/assets/labels?${labelQuery({
                    sheet: 'roll',
                    widthMm: preset.widthMm,
                    heightMm: preset.heightMm,
                  })}`}
                  style={{
                    fontWeight: roll.widthMm === preset.widthMm && roll.heightMm === preset.heightMm ? 700 : 400,
                    marginRight: 8,
                  }}
                >
                  {preset.label}
                </Link>
              ))}
              <span style={{ color: '#666', marginRight: 8 }}>
                сейчас {roll.widthMm}×{roll.heightMm}
              </span>
            </>
          )}
          {useSheet && (
            <form method="get" className="no-print" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              <input type="hidden" name="ids" value={idsParam ?? ''} />
              <input type="hidden" name="sheet" value="a4" />
              {variant !== 'full' && <input type="hidden" name="variant" value={variant} />}
              <label style={{ fontSize: 13 }}>
                Первая ячейка{' '}
                <input
                  name="start"
                  type="number"
                  min={1}
                  max={A4_SHEET.perPage}
                  defaultValue={start.ok ? start.cell : typeof startParam === 'string' ? startParam : ''}
                  required
                  style={{ width: 64 }}
                  aria-label="Первая ячейка"
                />
              </label>
              <button type="submit">Применить</button>
            </form>
          )}
        </div>
        <span className="label-variants no-print">
          Состав:{' '}
          {LABEL_VARIANTS.map((option) => (
            <Link
              key={option.id}
              href={`/admin/companies/${companyId}/assets/labels?${labelQuery({
                sheet: useSheet ? 'a4' : useRoll ? 'roll' : undefined,
                variant: option.id,
                widthMm: useRoll ? roll.widthMm : undefined,
                heightMm: useRoll ? roll.heightMm : undefined,
                startCell: useSheet && start.ok ? start.cell : undefined,
              })}`}
              style={{ fontWeight: option.id === variant ? 700 : 400, marginRight: 8 }}
            >
              {option.label}
            </Link>
          ))}
        </span>
        <span className="label-hint">
          Наклеек к печати: {printable.length} из {ids.length} выбранных.
          {useRoll
            ? ` Лента ${roll.widthMm}×${roll.heightMm} мм${roll.widthMm > roll.heightMm ? ', альбомная' : ''}: ${rollLabelPageCount(printable.length)} стр., одна этикетка на страницу.`
            : useSheet
              ? ` Лист А4: ${A4_SHEET.columns}×${A4_SHEET.rows} = ${A4_SHEET.perPage} на страницу, поля ${A4_SHEET.marginMm} мм.${
                  start.ok && start.cell > 1
                    ? ` Первый лист начинается с ячейки ${start.cell}, следующие — с 1. Сдвиг не запоминается.`
                    : ' Сдвиг ячейки действует только на этот первый лист.'
                } Печать 100%, без колонтитулов.`
              : ' Одна наклейка на страницу.'}
        </span>
      </div>
      {useSheet && !start.ok && (
        <div className="label-skipped no-print" role="alert">
          {start.message} Печать не запущена.
        </div>
      )}
      {skippedNotes.length > 0 && (
        <div className="label-skipped no-print" role="status">
          Пропущено: {skippedNotes.join(', ')}. Названия недоступных устройств не показываются.
        </div>
      )}
      {printable.length === 0 ? (
        <p className="no-print">
          Печатать нечего: ни у одного выбранного устройства нет подтверждённого постоянного номера.
        </p>
      ) : useSheet ? (
        sheetPages && (
          <div
            className="label-grid"
            style={{
              '--cols': A4_SHEET.columns,
              '--cell-w': `${A4_SHEET.cellWidthMm}mm`,
              '--cell-h': `${A4_SHEET.cellHeightMm}mm`,
              '--gap-x': `${A4_SHEET.gapXMm}mm`,
              '--gap-y': `${A4_SHEET.gapYMm}mm`,
            } as React.CSSProperties}
          >
            {sheetPages.map((page, pageIndex) => (
              <div className="label-sheet-page" key={`page-${pageIndex}`}>
                {page.map((slot, slotIndex) =>
                  slot.kind === 'empty' ? (
                    <div className="label-cell-empty" key={`empty-${pageIndex}-${slotIndex}`} aria-hidden="true" />
                  ) : (
                    <EquipmentLabel
                      key={slot.item.id}
                      code={slot.item.code}
                      layoutName={slot.item.layoutName}
                      modelLine={slot.item.modelLine}
                      qr={qrSvgPath(slot.item.qrValue)}
                      qrValue={slot.item.qrValue}
                      variant={variant}
                    />
                  ),
                )}
              </div>
            ))}
          </div>
        )
      ) : (
          printable.map((label) => (
            <EquipmentLabel
              key={label.id}
              code={label.code}
              layoutName={label.layoutName}
              modelLine={label.modelLine}
              qr={qrSvgPath(label.qrValue)}
              qrValue={label.qrValue}
              variant={variant}
              frame={useRoll ? 'roll' : undefined}
            />
          ))
        )}
    </main>
  );
}
