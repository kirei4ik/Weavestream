import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireMe } from '../../../../../../lib/server-api/auth';
import { getSettings } from '../../../../../../lib/server-api/settings';
import { getCompanyDetail } from '../../../../../../lib/server-api/companies';
import { throwUnlessFound } from '../../../../../../lib/server-api/core';
import { getActiveLayouts } from '../../../../../../lib/server-api/layouts';
import { canWriteCompany } from '../../../../../../lib/roles';
import { PageBody, PageHeader } from '../../../../../../components/shell/page-header';
import { Panel } from '../../../../../../components/ui';
import { buildTerm } from '../../../../../../lib/term';
import { companyCrumbs } from '../../../../../../lib/company-crumbs';
import { ACT_EQUIPMENT_SLUGS, ACT_PARTY_SLUG } from '@weavestream/shared';
import { ActEditor } from '../act-editor';

export const metadata: Metadata = { title: 'Новый акт' };

const PARTY_SLUGS = new Set<string>(Object.values(ACT_PARTY_SLUG));
const EQUIPMENT_SLUGS = new Set<string>(ACT_EQUIPMENT_SLUGS);

export default async function NewActPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: companyId } = await params;
  const me = await requireMe();
  const term = buildTerm(await getSettings());
  const company = throwUnlessFound(await getCompanyDetail(companyId), `/companies/${companyId}`);
  if (!canWriteCompany(me, company.id)) notFound();
  const layouts = (await getActiveLayouts())
    .filter((layout) => EQUIPMENT_SLUGS.has(layout.slug) || PARTY_SLUGS.has(layout.slug))
    .map((layout) => ({ id: layout.id, slug: layout.slug, name: layout.name }));
  return (
    <>
      <PageHeader
        crumbs={companyCrumbs(term, company, { label: 'Акты', href: `/admin/companies/${companyId}/acts` })}
        title="Новый акт"
        description="Черновик сохраняется без перемещения оборудования."
      />
      <PageBody>
        <Panel title="Черновик">
          <ActEditor companyId={companyId} layouts={layouts} />
        </Panel>
      </PageBody>
    </>
  );
}
