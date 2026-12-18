import type { Prisma } from '@prisma/client';
import { referenceId } from '../assets/movement-rules.js';

type Tx = Pick<Prisma.TransactionClient, 'assetFieldValue'>;

/**
 * Current `employee` reference of each equipment row (active field of the
 * equipment's own layout only). Missing value or a foreign/archived field
 * reads as null — never as a match.
 */
export async function loadAssignedEmployeeIds(
  tx: Tx,
  companyId: string,
  assetIds: string[],
): Promise<Map<string, string | null>> {
  const ids = [...new Set(assetIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx.assetFieldValue.findMany({
    where: {
      companyId,
      assetId: { in: ids },
      assetField: { slug: 'employee', archivedAt: null },
    },
    select: {
      assetId: true,
      value: true,
      assetField: { select: { assetLayoutId: true } },
      asset: { select: { assetLayoutId: true } },
    },
  });
  const out = new Map<string, string | null>();
  for (const row of rows) {
    if (row.assetField.assetLayoutId !== row.asset.assetLayoutId) continue;
    const id = referenceId(row.value);
    if (id !== null) out.set(row.assetId, id);
  }
  for (const id of ids) if (!out.has(id)) out.set(id, null);
  return out;
}
