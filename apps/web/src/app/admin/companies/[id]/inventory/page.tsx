import type { InventoryHome, InventoryRound } from '@weavestream/shared';
import { requireMe } from '../../../../../lib/server-api/auth';
import { getCompanyDetail } from '../../../../../lib/server-api/companies';
import { serverApiFetch, throwUnlessFound } from '../../../../../lib/server-api/core';
import { getSettings } from '../../../../../lib/server-api/settings';
import { buildTerm } from '../../../../../lib/term';
import { companyCrumbs } from '../../../../../lib/company-crumbs';
import { canWriteCompany, isOperator } from '../../../../../lib/roles';
import { getEffectiveTimezone } from '../../../../../lib/date-format';
import { PageBody, PageHeader } from '../../../../../components/shell/page-header';
import { InventoryClient } from './inventory-client';

export const metadata = { title: 'Инвентаризация' };
export default async function InventoryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await requireMe();
  if (!isOperator(me.role) || !canWriteCompany(me, id))
    return <PageBody>Нет доступа к инвентаризации.</PageBody>;
  const company = throwUnlessFound(await getCompanyDetail(id), `/companies/${id}`);
  const path = `/companies/${company.id}/inventory`;
  const home = throwUnlessFound(await serverApiFetch<InventoryHome>(path), path);
  const active = home.rounds.find((r) => !r.finishedAt);
  const round = active
    ? throwUnlessFound(await serverApiFetch<InventoryRound>(`${path}/${active.id}`), path)
    : null;
  return (
    <>
      <PageHeader
        title="Инвентаризация"
        crumbs={companyCrumbs(buildTerm(await getSettings()), company, { label: 'Инвентаризация' })}
      />
      <PageBody>
        <InventoryClient
          key={company.id}
          companyId={company.id}
          home={home}
          initial={round}
          zone={getEffectiveTimezone(me)}
        />
      </PageBody>
    </>
  );
}
