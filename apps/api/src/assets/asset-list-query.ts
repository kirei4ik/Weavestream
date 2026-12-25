import { BadRequestException } from '@nestjs/common';
import { fieldSlugSchema } from '@weavestream/shared';

const SYSTEM_SORTS = new Set(['name', 'updated', 'layout']);
const MAX_COLUMN_SLUGS = 40;

export interface AssetListQuery {
  fieldFilters: Record<string, string>;
  /** `op.<slug>=empty|filled` — linked or text fields. */
  presenceFilters: Record<string, 'empty' | 'filled'>;
  /** `op.<slug>=contains` plus `field.<slug>=text` — text-like fields. */
  containsFilters: Record<string, string>;
  sort?: { field: string; direction: 'asc' | 'desc' };
  /** Extra tabular slugs to include in the list projection. */
  columnSlugs: string[];
}

function single(
  query: Record<string, string | string[] | undefined>,
  key: string,
): string | undefined {
  const value = query[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Read the asset list's filter, sort and column query. Equality stays
 * `field.<slug>=<value>`. Presence is a separate `op.<slug>` so an empty
 * string is never a sentinel value. A repeated key other than `q` is ignored,
 * matching the previous list parser.
 */
export function readAssetListQuery(
  query: Record<string, string | string[] | undefined>,
): AssetListQuery {
  const fieldFilters: Record<string, string> = Object.fromEntries(
    Object.entries(query).flatMap(([key, value]) => {
      if (!key.startsWith('field.') || typeof value !== 'string') return [];
      const slug = key.slice('field.'.length);
      return fieldSlugSchema.safeParse(slug).success ? ([[slug, value]] as const) : [];
    }),
  );
  const presenceFilters: Record<string, 'empty' | 'filled'> = {};
  const containsFilters: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (!key.startsWith('op.') || typeof value !== 'string') continue;
    const slug = key.slice('op.'.length);
    if (!fieldSlugSchema.safeParse(slug).success) continue;
    if (value === 'contains') {
      const text = fieldFilters[slug];
      if (text === undefined || text.trim() === '') {
        throw new BadRequestException({
          error: 'InvalidFilterOperator',
          slug,
          message: `Operator "contains" for "${slug}" needs a value.`,
        });
      }
      containsFilters[slug] = text;
      delete fieldFilters[slug];
      continue;
    }
    if (value !== 'empty' && value !== 'filled') {
      throw new BadRequestException({
        error: 'InvalidFilterOperator',
        slug,
        message: `Operator for "${slug}" must be contains, empty or filled.`,
      });
    }
    if (slug in fieldFilters) {
      throw new BadRequestException({
        error: 'InvalidFilterOperator',
        slug,
        message: `Field "${slug}" cannot be both an equality and a presence filter.`,
      });
    }
    presenceFilters[slug] = value;
  }

  const sortField = single(query, 'sort');
  const dir = single(query, 'dir');
  let sort: AssetListQuery['sort'];
  if (sortField !== undefined || dir !== undefined) {
    if (!sortField || (dir !== 'asc' && dir !== 'desc')) {
      throw new BadRequestException({
        error: 'InvalidSort',
        message: 'Sort needs sort=<field>&dir=asc|desc.',
      });
    }
    if (!SYSTEM_SORTS.has(sortField) && !fieldSlugSchema.safeParse(sortField).success) {
      throw new BadRequestException({
        error: 'InvalidSort',
        message: 'That column cannot be sorted.',
      });
    }
    sort = { field: sortField, direction: dir };
  }

  const columnSlugs: string[] = [];
  const rawColumns = single(query, 'columns');
  if (rawColumns) {
    for (const part of rawColumns.split(',')) {
      const slug = part.trim();
      if (!slug || !fieldSlugSchema.safeParse(slug).success) continue;
      if (!columnSlugs.includes(slug)) columnSlugs.push(slug);
      if (columnSlugs.length >= MAX_COLUMN_SLUGS) break;
    }
  }

  return { fieldFilters, presenceFilters, containsFilters, sort, columnSlugs };
}
