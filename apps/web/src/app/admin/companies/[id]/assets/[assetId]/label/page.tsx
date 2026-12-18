import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import React from 'react';
import { requireMe } from '../../../../../../../lib/server-api/auth';
import { getAsset } from '../../../../../../../lib/server-api/assets';
import {
  EQUIPMENT_ID_BASE_URL,
  EQUIPMENT_REGISTRY_TIMEOUT_MS,
  EQUIPMENT_REGISTRY_TOKEN,
  EQUIPMENT_REGISTRY_URL,
} from '../../../../../../../lib/api-config';
import { lookupAssetCodes, normalizeEquipmentCode } from '../../../../../../../lib/equipment-registry-client';
import { qrSvgPath } from '../../../../../../../lib/qr-svg';
import {
  EquipmentLabel,
  LABEL_PRINT_CSS,
  LABEL_PROFILE_50X30,
  LABEL_VARIANTS,
  label50x30Fits,
  parseLabelVariant,
  rollLabelCss,
} from '../../../../../../../components/assets/equipment-label';
import { LabelPrintButton } from './print-button';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'QR-наклейка оборудования',
  robots: { index: false, follow: false },
};

/**
 * Layouts that carry a physical device. A label is meaningless for a movement
 * journal entry, an employee card or a location: those are never labelled, and
 * printing one would put an identifier QR on a document that has no device.
 * Kept in sync with the six equipment types in `docs/weavestream/catalog.md`.
 */
const EQUIPMENT_LAYOUT_SLUGS = new Set(['computer', 'office', 'peripheral', 'server', 'network', 'nas']);

type PageProps = {
  params: Promise<{ id: string; assetId: string }>;
  searchParams: Promise<{ auto?: string; variant?: string; profile?: string }>;
};

function problemText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

/**
 * Nothing is printed without a confirmed permanent number: the page explains
 * why and links back to the card. This is the same refusal the server makes —
 * the note is rendered instead of the label, never next to a usable symbol.
 */
function LabelUnavailable({ companyId, assetId, reason }: { companyId: string; assetId: string; reason: string }) {
  return (
    <main className="label-page">
      <div className="label-note">
        <h1>Этикетка недоступна</h1>
        <p>{reason}</p>
        <p>
          <Link href={`/admin/companies/${companyId}/assets/${assetId}`}>Вернуться к карточке</Link>
        </p>
      </div>
    </main>
  );
}

export default async function EquipmentLabelPage({ params, searchParams }: PageProps) {
  const { id: companyId, assetId } = await params;
  const { auto, variant: variantParam, profile } = await searchParams;
  const variant = parseLabelVariant(variantParam);
  const roll50 = profile === LABEL_PROFILE_50X30.id;

  // Session and asset access are checked before anything else: `getAsset`
  // calls the API with this session's cookie, so a revoked operator gets the
  // same 404 as an unknown asset and no label is produced.
  await requireMe();
  const asset = await getAsset(companyId, assetId);
  if (!asset) notFound();

  if (asset.archivedAt) {
    return <LabelUnavailable companyId={companyId} assetId={assetId} reason="Оборудование в архиве: наклейка не печатается." />;
  }
  if (!EQUIPMENT_LAYOUT_SLUGS.has(asset.layoutSlug)) {
    return (
      <LabelUnavailable
        companyId={companyId}
        assetId={assetId}
        reason={`Тип «${asset.layoutName}» не является оборудованием: постоянный QR для него не печатается.`}
      />
    );
  }

  const codes = await lookupAssetCodes(companyId, assetId, {
    baseUrl: EQUIPMENT_REGISTRY_URL,
    token: EQUIPMENT_REGISTRY_TOKEN,
    timeoutMs: EQUIPMENT_REGISTRY_TIMEOUT_MS,
  });
  if (codes.kind === 'unavailable') {
    return (
      <LabelUnavailable
        companyId={companyId}
        assetId={assetId}
        reason="Реестр постоянных номеров недоступен. Печать приостановлена, чтобы не выпустить наклейку с непроверенным адресом."
      />
    );
  }
  if (!codes.primary) {
    return (
      <LabelUnavailable
        companyId={companyId}
        assetId={assetId}
        reason="Постоянный номер не подтверждён в реестре. Сначала подтвердите номер, затем печатайте наклейку."
      />
    );
  }

  const printedCode = codes.primary;
  const cardNumber = problemText(asset.fieldValues['inventory_no']);
  if (cardNumber && normalizeEquipmentCode(cardNumber) !== printedCode) {
    return (
      <LabelUnavailable
        companyId={companyId}
        assetId={assetId}
        reason={`Номер в карточке (${cardNumber}) не совпадает с подтверждённым в реестре (${printedCode}). Сверьте номер, печать остановлена.`}
      />
    );
  }

  const qrValue = `${EQUIPMENT_ID_BASE_URL.replace(/\/+$/, '')}/${encodeURIComponent(printedCode)}`;
  const qr = qrSvgPath(qrValue);
  const brand = problemText(asset.fieldValues['brand']);
  const model = problemText(asset.fieldValues['model']);
  const modelLine = [brand, model].filter(Boolean).join(' ');
  if (roll50 && !label50x30Fits()) {
    return (
      <LabelUnavailable
        companyId={companyId}
        assetId={assetId}
        reason="Профиль 50×30 мм не помещает квадратный QR с полями. Печать остановлена."
      />
    );
  }
  const back = `/admin/companies/${companyId}/assets/${assetId}/label`;

  return (
    <main className="label-page">
      <style>{LABEL_PRINT_CSS}</style>
      {roll50 && <style>{rollLabelCss(LABEL_PROFILE_50X30)}</style>}
      <div className="label-toolbar no-print">
        <LabelPrintButton auto={auto === '1'} />
        <Link href={`/admin/companies/${companyId}/assets/${assetId}`}>К карточке</Link>
        <span className="label-sheet-toggle no-print">
          Формат:{' '}
          <Link href={`${back}?auto=1${variant === 'full' ? '' : `&variant=${variant}`}`} style={{ fontWeight: roll50 ? 400 : 700, marginRight: 8 }}>
            60×40
          </Link>
          <Link
            href={`${back}?auto=1&profile=50x30${variant === 'full' ? '' : `&variant=${variant}`}`}
            style={{ fontWeight: roll50 ? 700 : 400, marginRight: 8 }}
          >
            50×30 мм
          </Link>
        </span>
        <span className="label-variants no-print">
          Состав:{' '}
          {LABEL_VARIANTS.map((option) => (
            <Link
              key={option.id}
              href={`${back}?auto=1${roll50 ? '&profile=50x30' : ''}${option.id === variant ? '' : `&variant=${option.id}`}`}
              style={{ fontWeight: option.id === variant ? 700 : 400, marginRight: 8 }}
            >
              {option.label}
            </Link>
          ))}
        </span>
        <span className="label-hint">Предпросмотр совпадает с печатью. Личные данные на наклейку не выводятся.</span>
      </div>
      <EquipmentLabel
        code={printedCode}
        layoutName={asset.layoutName}
        modelLine={modelLine}
        qr={qr}
        qrValue={qrValue}
        variant={variant}
        frame={roll50 ? 'roll' : undefined}
      />
    </main>
  );
}
