import { hasActiveInventoryNoField, type AssetSummary } from '@weavestream/shared';

/**
 * True when the card's layout carries an active `inventory_no` field.
 * The API serializes only active fields on an asset row, so a missing
 * `archivedAt` means active; an explicit archived timestamp still wins.
 */
export function assetHasActiveInventoryNo(
  asset: Pick<AssetSummary, 'fields'>,
): boolean {
  return hasActiveInventoryNoField(
    asset.fields.map((field) => ({
      slug: field.slug,
      archivedAt:
        (field as { archivedAt?: string | null }).archivedAt ?? null,
    })),
  );
}
