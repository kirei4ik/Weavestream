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
import { A4_SHEET, assertSheetFits, EquipmentLabel, LABEL_PRINT_CSS, LABEL_VARIANTS, parseLabelVariant, resolveRollSize, ROLL_PRESETS } from '../../../../../../components/assets/equipment-label';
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
  searchParams: Promise<{ ids?: string; auto?: string; sheet?: string; variant?: string; w?: string; h?: string }>;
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
  const { ids: idsParam, auto, sheet, variant: variantParam, w, h } = await searchParams;
  const variant = parseLabelVariant(variantParam);
  // `sheet=a4` lays the same stickers out on A4 self-adhesive sheets (task 04);
  // `sheet=roll` targets a thermal roll printer: the page itself is one label
  // (60×40 mm, zero margins) so labels print one after another without gaps.
  // The default stays one sticker per printed page (task 02).
  const useSheet = sheet === 'a4';
  const useRoll = sheet === 'roll';
  if (useSheet) assertSheetFits(A4_SHEET);
  // Размер ленты: ?w=&h= со страницы, иначе переменные деплоя Coolify
  // LABEL_ROLL_WIDTH_MM / LABEL_ROLL_HEIGHT_MM, иначе 60×40.
  const roll = useRoll
    ? resolveRollSize({ w, h }, { widthMm: process.env.LABEL_ROLL_WIDTH_MM, heightMm: process.env.LABEL_ROLL_HEIGHT_MM })
    : { widthMm: A4_SHEET.cellWidthMm, heightMm: A4_SHEET.cellHeightMm };
  const rollSuffix = `&sheet=roll&w=${roll.widthMm}&h=${roll.heightMm}${variant === 'full' ? '' : `&variant=${variant}`}`;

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

  return (
    <main className="label-page">
      <style>{LABEL_PRINT_CSS}</style>
      {useRoll && (
        <style>{`
          @page { size: ${roll.widthMm}mm ${roll.heightMm}mm; margin: 0; }
          @media print {
            .label-page { padding: 0; }
            .label-sheet {
              width: ${roll.widthMm}mm; height: ${roll.heightMm}mm;
              min-height: 0; padding: 2mm; border: none;
              break-after: page; page-break-after: always;
            }
            .label-sheet:last-of-type { break-after: auto; page-break-after: auto; }
          }
        `}</style>
      )}
      <div className="label-toolbar no-print">
        <LabelPrintButton auto={auto === '1'} disabled={printable.length === 0} />
        <Link href={`/admin/companies/${companyId}/assets`}>К списку</Link>
        <span className="label-sheet-toggle no-print">
          Раскладка:{' '}
          <Link
            href={`/admin/companies/${companyId}/assets/labels?ids=${encodeURIComponent(idsParam ?? '')}${variant === 'full' ? '' : `&variant=${variant}`}`}
            style={{ fontWeight: useSheet ? 400 : 700, marginRight: 8 }}
          >
            По одной на страницу
          </Link>
          <Link
            href={`/admin/companies/${companyId}/assets/labels?ids=${encodeURIComponent(idsParam ?? '')}&sheet=a4${variant === 'full' ? '' : `&variant=${variant}`}`}
            style={{ fontWeight: useSheet ? 700 : 400, marginRight: 8 }}
          >
            Лист А4
          </Link>
          <Link
            href={`/admin/companies/${companyId}/assets/labels?ids=${encodeURIComponent(idsParam ?? '')}&sheet=roll${variant === 'full' ? '' : `&variant=${variant}`}`}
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
                  href={`/admin/companies/${companyId}/assets/labels?ids=${encodeURIComponent(idsParam ?? '')}&sheet=roll&w=${preset.widthMm}&h=${preset.heightMm}${variant === 'full' ? '' : `&variant=${variant}`}`}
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
        </span>
        <span className="label-variants no-print">
          Состав:{' '}
          {LABEL_VARIANTS.map((option) => (
            <Link
              key={option.id}
              href={`/admin/companies/${companyId}/assets/labels?ids=${encodeURIComponent(idsParam ?? '')}${useSheet ? '&sheet=a4' : ''}${option.id === variant ? '' : `&variant=${option.id}`}`}
              style={{ fontWeight: option.id === variant ? 700 : 400, marginRight: 8 }}
            >
              {option.label}
            </Link>
          ))}
        </span>
        <span className="label-hint">
          Наклеек к печати: {printable.length} из {ids.length} выбранных.
          {useRoll
            ? ` Лента: страница ${roll.widthMm}×${roll.heightMm} мм без полей, по одной этикетке подряд.`
            : useSheet
              ? ` Лист А4: ${A4_SHEET.columns}×${A4_SHEET.rows} = ${A4_SHEET.perPage} на страницу, поля ${A4_SHEET.marginMm} мм.`
              : ' Одна наклейка на страницу.'}
        </span>
      </div>
      {skippedNotes.length > 0 && (
        <div className="label-skipped no-print" role="status">
          Пропущено: {skippedNotes.join(', ')}. Названия недоступных устройств не показываются.
        </div>
      )}
      {printable.length === 0 ? (
        <p className="no-print">
          Печатать нечего: ни у одного выбранного устройства нет подтверждённого постоянного номера.
        </p>
      ) : (
        useSheet ? (
          <div
            className="label-grid"
            style={{
              '--cols': A4_SHEET.columns,
              '--cell-w': `${A4_SHEET.cellWidthMm}mm`,
              '--gap-x': `${A4_SHEET.gapXMm}mm`,
              '--gap-y': `${A4_SHEET.gapYMm}mm`,
            } as React.CSSProperties}
          >
            {Array.from({ length: Math.ceil(printable.length / A4_SHEET.perPage) }, (_, pageIndex) => (
              <div className="label-sheet-page" key={`page-${pageIndex}`}>
                {printable
                  .slice(pageIndex * A4_SHEET.perPage, (pageIndex + 1) * A4_SHEET.perPage)
                  .map((label) => (
                    <EquipmentLabel
                      key={label.id}
                      code={label.code}
                      layoutName={label.layoutName}
                      modelLine={label.modelLine}
                      qr={qrSvgPath(label.qrValue)}
                      qrValue={label.qrValue}
                      variant={variant}
                    />
                  ))}
              </div>
            ))}
          </div>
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
            />
          ))
        )
      )}
    </main>
  );
}
