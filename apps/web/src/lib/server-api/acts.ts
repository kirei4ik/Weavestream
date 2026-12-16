import type { ActSummary, ActView } from '@weavestream/shared';
import { serverApiFetch } from './core';

export async function listActs(companyId: string): Promise<ActSummary[]> {
  const res = await serverApiFetch<{ items: ActSummary[] }>(`/companies/${companyId}/acts`);
  return res.data?.items ?? [];
}

export async function getAct(companyId: string, id: string): Promise<ActView | null> {
  const res = await serverApiFetch<ActView>(`/companies/${companyId}/acts/${id}`);
  if (!res.ok || !res.data) return null;
  return res.data;
}
