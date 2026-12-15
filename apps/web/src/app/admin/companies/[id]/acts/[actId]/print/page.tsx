import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import React from 'react';
import { requireMe } from '../../../../../../../lib/server-api/auth';
import { getCompanyDetail } from '../../../../../../../lib/server-api/companies';
import { throwUnlessFound } from '../../../../../../../lib/server-api/core';
import { getAct } from '../../../../../../../lib/server-api/acts';
import { canWriteCompany } from '../../../../../../../lib/roles';
import { ACT_KIND_LABELS, formatDateTime } from '@weavestream/shared';
import { getEffectiveTimezone } from '../../../../../../../lib/date-format';
import { LabelPrintButton } from '../../../assets/[assetId]/label/print-button';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Печать акта', robots: { index: false, follow: false } };

const PRINT_CSS = `
  .act-print { font-family: system-ui, sans-serif; color: #111; padding: 24px; max-width: 210mm; }
  .act-print h1 { font-size: 16pt; margin: 0 0 2mm; }
  .act-print .meta { font-size: 9pt; color: #333; margin-bottom: 6mm; }
  .act-print .draft-badge { display: inline-block; border: 1px solid #b45309; color: #b45309; padding: 1px 6px; border-radius: 4px; font-size: 8pt; text-transform: uppercase; letter-spacing: .06em; margin-left: 6px; }
  .act-print .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 2mm 6mm; font-size: 9.5pt; margin-bottom: 6mm; }
  .act-print .party-label { color: #555; }
  .act-print table { width: 100%; border-collapse: collapse; font-size: 9.5pt; margin-bottom: 8mm; }
  .act-print th, .act-print td { border: 1px solid #444; padding: 1.6mm 2mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  .act-print thead { display: table-header-group; }
  .act-print tr { break-inside: avoid; }
  .act-print .num { width: 10mm; text-align: center; }
  .act-print .ver { width: 26mm; text-align: center; white-space: nowrap; }
  .act-print .signatures { display: grid; grid-template-columns: 1fr 1fr; gap: 10mm; font-size: 9.5pt; margin-top: 8mm; }
  .act-print .sign-line { border-bottom: 1px solid #111; height: 10mm; margin-bottom: 1mm; }
  .act-print .footnote { font-size: 8pt; color: #666; margin-top: 6mm; }
  @media print {
    @page { size: A4; margin: 12mm; }
    .act-print { padding: 0; max-width: none; }
    .no-print { display: none !important; }
  }
`;

/**
 * Printable projection of an act (task 17). One data source for the preview and
 * the browser-saved PDF: this page is both. A draft is marked as a draft, the
 * table header repeats on every page and rows never split across pages. The
 * form itself is not approved yet — the footnote says so on paper.
 */
export default async function ActPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; actId: string }>;
  searchParams: Promise<{ auto?: string }>;
}) {
  const { id: companyId, actId } = await params;
  const { auto } = await searchParams;
  const me = await requireMe();
  const company = throwUnlessFound(await getCompanyDetail(companyId), `/companies/${companyId}`);
  if (!canWriteCompany(me, company.id)) notFound();
  const act = await getAct(companyId, actId);
  if (!act) notFound();
  const tz = getEffectiveTimezone(me);

  const party = (value: { name: string } | null) => value?.name ?? '—';
  const kindLabel = ACT_KIND_LABELS[act.kind as keyof typeof ACT_KIND_LABELS] ?? act.kind;

  return (
    <main className="act-print">
      <style>{PRINT_CSS}</style>
      <div className="no-print" style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
        <LabelPrintButton auto={auto === '1'} />
        <Link href={`/admin/companies/${companyId}/acts/${actId}`}>Акт — к документу</Link>
        <span style={{ fontSize: 12, color: '#666' }}>Предпросмотр совпадает с печатью. Масштаб 100%, без колонтитулов.</span>
      </div>

      <h1>
        Акт {kindLabel} № {act.number}
        {act.status === 'draft' && <span className="draft-badge">Черновик</span>}
        {act.status === 'cancelled' && <span className="draft-badge">Отменён</span>}
      </h1>
      <div className="meta">
        {company.name} · дата события {formatDateTime(act.eventAt, tz)}
        {act.status === 'posted' && act.postedAt && <> · проведён {formatDateTime(act.postedAt, tz)}</>}
      </div>

      <div className="parties">
        <div><span className="party-label">Организация:</span> {party(act.organization)}</div>
        <div><span className="party-label">Вид:</span> {kindLabel}</div>
        <div><span className="party-label">Отдающий:</span> {party(act.previousUser)}</div>
        <div><span className="party-label">Получатель:</span> {party(act.nextUser)}</div>
        <div><span className="party-label">Откуда:</span> {party(act.origin)}</div>
        <div><span className="party-label">Куда:</span> {party(act.destination)}</div>
      </div>

      <table>
        <thead>
          <tr>
            <th className="num">№</th>
            <th>Наименование</th>
            <th>Тип</th>
            <th className="ver">Версия</th>
          </tr>
        </thead>
        <tbody>
          {act.items.map((item) => (
            <tr key={item.id}>
              <td className="num">{item.position}</td>
              <td>{item.assetName}</td>
              <td>{item.layoutName}</td>
              <td className="ver">{item.expectedVersion}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="signatures">
        <div>
          <div>Сдал</div>
          <div className="sign-line" />
          <div>подпись / расшифровка</div>
        </div>
        <div>
          <div>Принял</div>
          <div className="sign-line" />
          <div>подпись / расшифровка</div>
        </div>
      </div>

      <div className="footnote">
        Форма не утверждена. Стоимость в документе не выводится до согласования образца.
      </div>
    </main>
  );
}
