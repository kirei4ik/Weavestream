import type { LayoutSummary } from '@weavestream/shared';
import { EQUIPMENT_LAYOUT_SLUGS } from '@weavestream/shared';

export const MOVEMENT_LAYOUT_SLUG = 'movement';

/**
 * Prefill values for a movement draft opened from an equipment card. Only the
 * three sender-side references are filled: the selected equipment in its own
 * type field, the current employee as `previous_user`, and the current place
 * as `origin`. The operator still saves and posts through the normal command.
 */
export function movementPrefillValues(
  source: {
    id: string;
    layoutSlug: string;
    archivedAt: string | null;
    fieldValues: Record<string, unknown>;
  } | null,
  movementLayout: LayoutSummary,
): Record<string, unknown> | null {
  if (!source || source.archivedAt !== null) return null;
  if (!(EQUIPMENT_LAYOUT_SLUGS as readonly string[]).includes(source.layoutSlug)) return null;
  if (movementLayout.slug !== MOVEMENT_LAYOUT_SLUG) return null;
  const live = new Set(
    movementLayout.fields.filter((field) => field.archivedAt === null).map((field) => field.slug),
  );
  if (!live.has(source.layoutSlug)) return null;
  const values: Record<string, unknown> = {
    [source.layoutSlug]: [source.id],
  };
  const previousUser = source.fieldValues['employee'];
  if (live.has('previous_user') && previousUser !== undefined && previousUser !== null) {
    values.previous_user = previousUser;
  }
  const origin = source.fieldValues['location'];
  if (live.has('origin') && origin !== undefined && origin !== null) {
    values.origin = origin;
  }
  return values;
}

export function movementDraftHref(
  companyId: string,
  assetId: string,
  movementLayoutId: string,
): string {
  const params = new URLSearchParams({
    layout: movementLayoutId,
    prefillFrom: assetId,
  });
  return `/admin/companies/${companyId}/assets/new?${params.toString()}`;
}
