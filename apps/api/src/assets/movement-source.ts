import type { PrismaClient } from '@prisma/client';

/** Act reached from a movement by the line link, not by the text number. */
export interface MovementSourceDocument {
  actId: string;
  actItemId: string;
  number: string;
  kind: string;
}

export async function movementSourcesById(
  db: Pick<PrismaClient, 'actItem'>,
  companyId: string,
  movementIds: string[],
): Promise<Map<string, MovementSourceDocument>> {
  const out = new Map<string, MovementSourceDocument>();
  if (movementIds.length === 0) return out;
  const rows = await db.actItem.findMany({
    where: { companyId, movementId: { in: movementIds } },
    select: {
      id: true,
      movementId: true,
      act: { select: { id: true, number: true, kind: true } },
    },
  });
  for (const row of rows) {
    if (!row.movementId) continue;
    out.set(row.movementId, {
      actId: row.act.id,
      actItemId: row.id,
      number: row.act.number,
      kind: row.act.kind,
    });
  }
  return out;
}
