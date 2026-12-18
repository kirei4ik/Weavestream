import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { nextQuery } from '@weavestream/shared';
import { getMe } from '../../../../../../../../lib/server-api/auth';
import { getAct } from '../../../../../../../../lib/server-api/acts';
import { PageBody, PageHeader } from '../../../../../../../../components/shell/page-header';
import { Panel } from '../../../../../../../../components/ui';
import { ACT_STATUS_LABELS } from '../../../act-labels';
import { ActScanClient } from './scan-client';

export const metadata: Metadata = { title: 'Скан в акт' };

/**
 * The phone half of a draft-act scan session (ws-af2). Reaching this page
 * through its QR carries an opaque session id — not a credential: an
 * unsigned-in visitor is sent to the normal login (which brings the exact
 * path back), and every append re-checks the signed-in user's company,
 * `asset.write` and session ownership on the server. The page never
 * contacts the registry or resolves anything itself.
 */
export default async function ActScanPage({
  params,
}: {
  params: Promise<{ id: string; actId: string; sessionId: string }>;
}) {
  const { id: companyId, actId, sessionId } = await params;
  // Same allow-listed return-path mechanism as the equipment receiver:
  // only this exact internal path survives, so login can never become an
  // open redirect.
  const path = `/admin/companies/${companyId}/acts/${actId}/scan/${sessionId}`;
  const me = await getMe(path);
  if (!me) redirect(`/login${nextQuery(path)}`);

  // A 403 is indistinguishable from a missing act: the API answer alone
  // decides, and this page shows nothing the visitor could not see anyway.
  const act = await getAct(companyId, actId);
  if (!act) notFound();

  return (
    <>
      <PageHeader
        crumbs={[{ label: act.number, mono: true }]}
        title={act.status === 'draft' ? 'Добавление оборудования' : ACT_STATUS_LABELS[act.status]}
        description="Сканируйте QR-наклейку или введите номер вручную."
      />
      <PageBody>
        {act.status !== 'draft' ? (
          <Panel title="Сканирование закрыто">
            <div style={{ fontSize: 13 }}>
              Акт уже не черновик — добавление по QR недоступно. Дальше работайте на компьютере.
            </div>
          </Panel>
        ) : (
          <ActScanClient
            companyId={companyId}
            actId={actId}
            sessionId={sessionId}
            actNumber={act.number}
          />
        )}
      </PageBody>
    </>
  );
}
