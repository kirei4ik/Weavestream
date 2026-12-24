import { canShowInTable, type LayoutFieldSummary, type LayoutSummary } from '@weavestream/shared';

/** Browser-only column layout. Identifiers, order and widths — never values. */
export type AssetColumnPrefs = {
  order: string[];
  hidden: string[];
  widths: Record<string, number>;
};

const PREFIX = 'weavestream.assetColumns.v1';

export function assetColumnPrefsKey(userId: string, companyId: string, view: string): string {
  return `${PREFIX}:${userId}:${companyId}:${view}`;
}

export function readColumnPrefs(
  raw: string | null,
  allowed: readonly string[],
  required: readonly string[],
  defaultHidden: readonly string[] = [],
): AssetColumnPrefs {
  const fallback: AssetColumnPrefs = {
    order: [...allowed],
    hidden: defaultHidden.filter((id) => allowed.includes(id) && !required.includes(id)),
    widths: {},
  };
  if (!raw) return fallback;
  let parsed: Partial<AssetColumnPrefs>;
  try {
    parsed = JSON.parse(raw) as Partial<AssetColumnPrefs>;
  } catch {
    return fallback;
  }
  const allowedSet = new Set(allowed);
  const requiredSet = new Set(required);
  const order = (Array.isArray(parsed.order) ? parsed.order : []).filter(
    (id): id is string => typeof id === 'string' && allowedSet.has(id),
  );
  for (const id of allowed) {
    if (!order.includes(id)) order.push(id);
  }
  const hidden = (Array.isArray(parsed.hidden) ? parsed.hidden : []).filter(
    (id): id is string => typeof id === 'string' && allowedSet.has(id) && !requiredSet.has(id),
  );
  const widths: Record<string, number> = {};
  if (parsed.widths && typeof parsed.widths === 'object') {
    for (const [id, width] of Object.entries(parsed.widths)) {
      if (!allowedSet.has(id) || typeof width !== 'number' || !Number.isFinite(width)) continue;
      widths[id] = Math.max(80, Math.min(800, Math.round(width)));
    }
  }
  return { order, hidden, widths };
}

export function visibleColumnIds(
  prefs: AssetColumnPrefs,
  allowed: readonly string[],
  required: readonly string[],
): string[] {
  const hidden = new Set(prefs.hidden);
  const requiredSet = new Set(required);
  const ids = prefs.order.filter(
    (id) => allowed.includes(id) && (requiredSet.has(id) || !hidden.has(id)),
  );
  for (const id of required) {
    if (!ids.includes(id)) ids.unshift(id);
  }
  return ids;
}

/** Same type and, where it changes the meaning, the same choices or link target. */
export function fieldSignature(field: LayoutFieldSummary): string {
  const options = (field.options ?? {}) as {
    choices?: Array<{ slug?: string }>;
    targetLayoutId?: string;
    multiple?: boolean;
  };
  const choices = (options.choices ?? [])
    .map((choice) => choice.slug ?? '')
    .filter(Boolean)
    .sort()
    .join(',');
  return [
    field.fieldType,
    options.targetLayoutId ?? '',
    options.multiple ? 'multi' : 'single',
    choices,
  ].join('|');
}

export function fieldSortable(field: LayoutFieldSummary): boolean {
  if (!canShowInTable(field.fieldType)) return false;
  if (field.fieldType === 'TAGS' || field.fieldType === 'MULTISELECT' || field.fieldType === 'VAULTWARDEN_LINK') {
    return false;
  }
  if (field.fieldType === 'ASSET_REFERENCE') {
    return (field.options as { multiple?: boolean } | null)?.multiple !== true;
  }
  return true;
}

/**
 * Fields offered on All assets when no type is selected: the slug must exist
 * on every layout, with one compatible definition. A chosen type uses that
 * type's own tabular fields instead.
 */
export function sharedTabularFields(layouts: readonly LayoutSummary[]): LayoutFieldSummary[] {
  if (layouts.length === 0) return [];
  const bySlug = new Map<string, LayoutFieldSummary[]>();
  for (const layout of layouts) {
    const seen = new Set<string>();
    for (const field of layout.fields) {
      if (field.archivedAt || !canShowInTable(field.fieldType) || seen.has(field.slug)) continue;
      seen.add(field.slug);
      const list = bySlug.get(field.slug) ?? [];
      list.push(field);
      bySlug.set(field.slug, list);
    }
  }
  const shared: LayoutFieldSummary[] = [];
  for (const fields of bySlug.values()) {
    if (fields.length !== layouts.length) continue;
    const signature = fieldSignature(fields[0]!);
    if (!fields.every((field) => fieldSignature(field) === signature)) continue;
    shared.push(fields[0]!);
  }
  return shared.sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
}

/**
 * Fields offered in All assets filters: every slug with one compatible
 * definition across the layouts that have it. Unlike `sharedTabularFields`
 * (which is for columns that must exist everywhere), a field present on only
 * some layouts — such as `location` on equipment layouts — is still usable:
 * the list API already resolves a slug across every layout that defines it.
 */
export function unionTabularFields(layouts: readonly LayoutSummary[]): LayoutFieldSummary[] {
  const bySlug = new Map<
    string,
    { field: LayoutFieldSummary; signature: string; conflict: boolean }
  >();
  for (const layout of layouts) {
    const seen = new Set<string>();
    for (const field of layout.fields) {
      if (field.archivedAt || !canShowInTable(field.fieldType) || seen.has(field.slug)) continue;
      seen.add(field.slug);
      const signature = fieldSignature(field);
      const existing = bySlug.get(field.slug);
      if (!existing) {
        bySlug.set(field.slug, { field, signature, conflict: false });
      } else if (existing.signature !== signature) {
        existing.conflict = true;
      }
    }
  }
  return Array.from(bySlug.values())
    .filter((entry) => !entry.conflict)
    .map((entry) => entry.field)
    .sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
}

export function loadColumnPrefs(
  storage: Pick<Storage, 'getItem'>,
  key: string,
  allowed: readonly string[],
  required: readonly string[],
  defaultHidden: readonly string[] = [],
): AssetColumnPrefs {
  return readColumnPrefs(storage.getItem(key), allowed, required, defaultHidden);
}

export function saveColumnPrefs(
  storage: Pick<Storage, 'setItem'>,
  key: string,
  prefs: AssetColumnPrefs,
): void {
  storage.setItem(key, JSON.stringify(prefs));
}
