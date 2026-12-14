import type { Prisma } from '@prisma/client';
import {
  MOVEMENT_DEVICE_SLUGS,
  referenceId,
  type MovementDeviceSlug,
} from './movement-rules.js';

type DraftTx = Pick<Prisma.TransactionClient, 'assetFieldValue' | 'assetVersion' | 'asset'>;

/**
 * Remember the equipment version a movement draft was written against.
 * Called after the draft's field values are stored. No-op unless the row
 * is still a draft.
 */
export async function stampMovementExpectedVersion(
  tx: DraftTx,
  companyId: string,
  movementId: string,
): Promise<void> {
  const rows = await tx.assetFieldValue.findMany({
    where: { assetId: movementId, companyId },
    select: { value: true, assetField: { select: { slug: true } } },
  });
  let deviceId: string | null = null;
  for (const row of rows) {
    if (!(MOVEMENT_DEVICE_SLUGS as readonly string[]).includes(row.assetField.slug)) continue;
    const id = referenceId(row.value);
    if (id) {
      deviceId = id;
      break;
    }
  }
  let version: number | null = null;
  if (deviceId) {
    const max = await tx.assetVersion.aggregate({
      where: { assetId: deviceId, companyId },
      _max: { version: true },
    });
    version = max._max.version ?? 0;
  }
  await tx.asset.updateMany({
    where: { id: movementId, companyId, postingState: 'draft' },
    data: { expectedAssetVersion: version },
  });
}

export function deviceSlugOf(slug: string): MovementDeviceSlug | null {
  return (MOVEMENT_DEVICE_SLUGS as readonly string[]).includes(slug)
    ? (slug as MovementDeviceSlug)
    : null;
}
