import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireMe } from '../../../../../../lib/server-api/auth';
import { getSettings } from '../../../../../../lib/server-api/settings';
import { getCompanyDetail } from '../../../../../../lib/server-api/companies';
import { throwUnlessFound } from '../../../../../../lib/server-api/core';
import { getAct } from '../../../../../../lib/server-api/acts';
import { getActiveLayouts } from '../../../../../../lib/server-api/layouts';
import { canWriteCompany } from '../../../../../../lib/roles';
import Link from 'next/link';
import { PageBody, PageHeader } from '../../../../../../components/shell/page-header';
import { Panel } from '../../../../../../components/ui';
import { buildTerm } from '../../../../../../lib/term';
import { companyCrumbs } from '../../../../../../lib/company-crumbs';
import { ACT_EQUIPMENT_SLUGS, ACT_PARTY_SLUG, hasCapability } from '@weavestream/shared';
import { ActEditor } from '../act-editor';

export const metadata: Metadata = { title: 'Act' };

const PARTY_SLUGS = new Set<string>(Object.values(ACT_PARTY_SLUG));
const EQUIPMENT_SLUGS = new Set<string>(ACT_EQUIPMENT_SLUGS);

export default async function ActDetailPage({
  params,
}: {
  params: Promise<{ id: string; actId: string }>;
}) {
  const { id: companyId, actId } = await params;
  const me = await requireMe();
  const term = buildTerm(await getSettings());
  const company = throwUnlessFound(await getCompanyDetail(companyId), `/companies/${companyId}`);
  if (!canWriteCompany(me, company.id)) notFound();
  const act = await getAct(companyId, actId);
  if (!act) notFound();
  const layouts = (await getActiveLayouts())
    .filter((layout) => EQUIPMENT_SLUGS.has(layout.slug) || PARTY_SLUGS.has(layout.slug))
    .map((layout) => ({ id: layout.id, slug: layout.slug, name: layout.name }));
  return (
    <>
      <PageHeader
        crumbs={companyCrumbs(term, company, { label: 'Acts', href: `/admin/companies/${companyId}/acts` })}
        title={act.number}
        description={act.status === 'posted'
          ? `Posted ${act.postedAt?.slice(0, 16).replace('T', ' ') ?? ''} by ${act.postedByName ?? 'unknown'}.`
          : `${act.status} · version ${act.version}. Saving does not move equipment.`}
        actions={
          <Link href={`/admin/companies/${companyId}/acts/${actId}/print?auto=1`} target="_blank">
            Печать
          </Link>
        }
      />
      <PageBody>
        <Panel title={act.status === 'posted' ? 'Posted' : 'Draft'}>
          <ActEditor companyId={companyId} layouts={layouts} act={act} canPost={me.role === 'SUPER_ADMIN' || hasCapability(me, 'COMPANY_MANAGE')} />
        </Panel>
      </PageBody>
    </>
  );
}
