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
  searchParams: Promise<{ auto?: string }>;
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
  const { auto } = await searchParams;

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

  return (
    <main className="label-page">
      <style>{`
        .label-page { padding: 24px; font-family: system-ui, sans-serif; }
        .label-toolbar { display: flex; gap: 12px; align-items: center; margin-bottom: 16px; }
        .label-toolbar a { font-size: 13px; }
        .label-hint { font-size: 12px; color: #666; }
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
          .label-sheet { border: 1px solid #111; break-inside: avoid; }
        }
      `}</style>
      <div className="label-toolbar no-print">
        <LabelPrintButton auto={auto === '1'} />
        <Link href={`/admin/companies/${companyId}/assets/${assetId}`}>К карточке</Link>
        <span className="label-hint">Предпросмотр совпадает с печатью. Личные данные на наклейку не выводятся.</span>
      </div>
      <section className="label-sheet" aria-label={`Наклейка ${printedCode}`}>
        <div className="label-text">
          <div className="label-code">{printedCode}</div>
          <div className="label-type">{asset.layoutName}</div>
          {modelLine && <div className="label-model">{modelLine}</div>}
        </div>
        <div className="label-qr">
          <svg viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={`QR ${qrValue}`} shapeRendering="crispEdges">
            <rect width={qr.size} height={qr.size} fill="#fff" />
            <path d={qr.path} fill="#000" />
          </svg>
        </div>
      </section>
    </main>
  );
}
