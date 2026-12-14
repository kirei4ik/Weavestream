import type { Metadata } from 'next';
import Link from 'next/link';
import { requireMe } from '../../../../../lib/server-api/auth';
import { getSettings } from '../../../../../lib/server-api/settings';
import { getCompanyDetail } from '../../../../../lib/server-api/companies';
import { throwUnlessFound } from '../../../../../lib/server-api/core';
import { listActs } from '../../../../../lib/server-api/acts';
import { canWriteCompany } from '../../../../../lib/roles';
import { PageBody, PageHeader } from '../../../../../components/shell/page-header';
import { LinkBtn, Panel } from '../../../../../components/ui';
import { buildTerm } from '../../../../../lib/term';
import { companyCrumbs } from '../../../../../lib/company-crumbs';
import { ACT_KIND_LABELS } from '@weavestream/shared';

export const metadata: Metadata = { title: 'Acts' };

export default async function CompanyActsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: companyId } = await params;
  const me = await requireMe();
  const term = buildTerm(await getSettings());
  const company = throwUnlessFound(await getCompanyDetail(companyId), `/companies/${companyId}`);
  const base = `/admin/companies/${companyId}`;
  if (!canWriteCompany(me, company.id)) {
    return (
      <>
        <PageHeader crumbs={companyCrumbs(term, company, { label: 'Acts' })} title="Acts" />
        <PageBody>
          <Panel title="Acts">You cannot view acts in this company.</Panel>
        </PageBody>
      </>
    );
  }
  const acts = await listActs(companyId);
  return (
    <>
      <PageHeader
        crumbs={companyCrumbs(term, company, { label: 'Acts' })}
        title="Acts"
        description="Draft documents. Saving a draft does not move equipment."
        actions={<LinkBtn href={`${base}/acts/new`} kind="primary">New act</LinkBtn>}
      />
      <PageBody>
        <Panel title={`${acts.length} act${acts.length === 1 ? '' : 's'}`} noPad>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>
                {['Number', 'When', 'Kind', 'Lines', 'Status'].map((label) => (
                  <th key={label} style={{ textAlign: 'left', padding: '8px 12px', color: 'var(--muted)' }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {acts.map((act) => (
                <tr key={act.id}>
                  <td style={{ padding: '8px 12px' }}>
                    <Link href={`${base}/acts/${act.id}`}>{act.number}</Link>
                  </td>
                  <td style={{ padding: '8px 12px' }}>{act.eventAt.slice(0, 16).replace('T', ' ')}</td>
                  <td style={{ padding: '8px 12px' }}>{ACT_KIND_LABELS[act.kind]}</td>
                  <td style={{ padding: '8px 12px' }}>{act.itemCount}</td>
                  <td style={{ padding: '8px 12px' }}>{act.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </PageBody>
    </>
  );
}
