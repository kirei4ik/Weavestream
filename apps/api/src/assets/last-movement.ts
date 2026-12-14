import type { Prisma, PrismaClient } from '@prisma/client';

/** Equipment layouts a movement may name. One field per type, never a shared filter. */
export const EQUIPMENT_LAYOUT_SLUGS = [
  'computer',
  'office',
  'peripheral',
  'server',
  'network',
  'nas',
] as const;

export type EquipmentLayoutSlug = (typeof EQUIPMENT_LAYOUT_SLUGS)[number];

/**
 * Pointers task 05 owns. A client must not write them. They are not catalog
 * columns until a later migration; the card reads the journal instead.
 */
export const EQUIPMENT_POINTER_SLUGS = ['last_movement', 'last_movement_at'] as const;

export function isEquipmentLayout(slug: string): slug is EquipmentLayoutSlug {
  return (EQUIPMENT_LAYOUT_SLUGS as readonly string[]).includes(slug);
}

export function equipmentPointerSlug(
  values: Record<string, unknown> | undefined,
): string | null {
  if (!values) return null;
  for (const slug of Object.keys(values)) {
    if ((EQUIPMENT_POINTER_SLUGS as readonly string[]).includes(slug)) return slug;
  }
  return null;
}

/** Date and link of the latest posted movement. Null when none exists. */
export interface LastPostedMovement {
  id: string;
  name: string;
  /** UTC instant, `Date.prototype.toISOString`. The UI picks the zone. */
  eventAt: string;
}

type MovementDb = Pick<PrismaClient, 'asset'>;

function eventMillis(value: Prisma.JsonValue | undefined): number | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Latest `postingState = posted` movement whose type field points at this
 * equipment. Draft, cancelled and legacy rows are ignored. A row with no
 * event time does not invent a date. Posting already refuses equal times;
 * a tie still picks the greater id so the card is stable.
 */
export async function findLastPostedMovement(
  db: MovementDb,
  companyId: string,
  layoutSlug: string,
  assetId: string,
): Promise<LastPostedMovement | null> {
  if (!isEquipmentLayout(layoutSlug)) return null;
  const rows = await db.asset.findMany({
    where: {
      companyId,
      postingState: 'posted',
      assetLayout: { slug: 'movement' },
      fieldValues: {
        some: {
          assetField: { slug: layoutSlug },
          value: { array_contains: assetId },
        },
      },
    },
    select: {
      id: true,
      name: true,
      fieldValues: {
        where: { assetField: { slug: 'event_at' } },
        select: { value: true },
      },
    },
  });
  let best: { id: string; name: string; when: number } | null = null;
  for (const row of rows) {
    const when = eventMillis(row.fieldValues[0]?.value);
    if (when === null) continue;
    if (!best || when > best.when || (when === best.when && row.id > best.id)) {
      best = { id: row.id, name: row.name, when };
    }
  }
  if (!best) return null;
  return { id: best.id, name: best.name, eventAt: new Date(best.when).toISOString() };
}
