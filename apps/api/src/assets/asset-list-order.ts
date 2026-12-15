import { Prisma } from '@prisma/client';

/**
 * Server-side order for one asset list page.
 *
 * Empties stay last in both directions. `id` ascending breaks ties, including
 * across a cursor, so pages neither skip nor repeat a row. Composite values
 * (rich text, files, tags, multi-select, multi-target links) are not sortable;
 * callers reject them before asking for a page.
 */
export type AssetSortKind =
  | 'name'
  | 'updated'
  | 'layout'
  | 'text'
  | 'number'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'reference';

const TEXT_TYPES = new Set([
  'TEXT',
  'TEXTAREA',
  'DROPDOWN',
  'EMAIL',
  'PHONE',
  'IP_ADDRESS',
  'URL',
]);

/** Null when this field type has no single comparable value. */
export function sortKindForField(fieldType: string, multiple: boolean): AssetSortKind | null {
  if (fieldType === 'ASSET_REFERENCE') return multiple ? null : 'reference';
  if (fieldType === 'NUMBER') return 'number';
  if (fieldType === 'BOOLEAN') return 'boolean';
  if (fieldType === 'DATE') return 'date';
  if (fieldType === 'DATETIME') return 'datetime';
  if (TEXT_TYPES.has(fieldType)) return 'text';
  return null;
}

type KeyKind = 'text' | 'num' | 'time';

function keyKind(kind: AssetSortKind): KeyKind {
  if (kind === 'number' || kind === 'boolean') return 'num';
  if (kind === 'updated') return 'time';
  return 'text';
}

const UUID_RE = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

function fieldValueExpr(kind: AssetSortKind, fieldIds: string[]): Prisma.Sql {
  const ids = Prisma.sql`${fieldIds}::uuid[]`;
  const where = Prisma.sql`v.asset_id = a.id AND v.asset_field_id = ANY(${ids})`;
  switch (kind) {
    case 'name':
      return Prisma.sql`lower(a.name)`;
    case 'updated':
      return Prisma.sql`a.updated_at`;
    case 'layout':
      return Prisma.sql`(SELECT lower(l.name) FROM asset_layouts l WHERE l.id = a.asset_layout_id)`;
    case 'text':
      return Prisma.sql`(
        SELECT lower(trim(v.value #>> '{}'))
        FROM asset_field_values v
        WHERE ${where} AND jsonb_typeof(v.value) = 'string'
        LIMIT 1
      )`;
    case 'number':
      return Prisma.sql`(
        SELECT CASE
          WHEN jsonb_typeof(v.value) = 'number' THEN (v.value #>> '{}')::numeric
          ELSE NULL
        END
        FROM asset_field_values v
        WHERE ${where}
        LIMIT 1
      )`;
    case 'boolean':
      return Prisma.sql`(
        SELECT CASE
          WHEN jsonb_typeof(v.value) = 'boolean' AND (v.value #>> '{}') = 'true' THEN 1::numeric
          WHEN jsonb_typeof(v.value) = 'boolean' AND (v.value #>> '{}') = 'false' THEN 0::numeric
          ELSE NULL
        END
        FROM asset_field_values v
        WHERE ${where}
        LIMIT 1
      )`;
    case 'date':
      return Prisma.sql`(
        SELECT CASE
          WHEN jsonb_typeof(v.value) = 'string'
            AND (v.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
            THEN left(v.value #>> '{}', 10)
          ELSE NULL
        END
        FROM asset_field_values v
        WHERE ${where}
        LIMIT 1
      )`;
    case 'datetime':
      return Prisma.sql`(
        SELECT CASE
          WHEN jsonb_typeof(v.value) = 'string' AND length(trim(v.value #>> '{}')) > 0
            THEN trim(v.value #>> '{}')
          ELSE NULL
        END
        FROM asset_field_values v
        WHERE ${where}
        LIMIT 1
      )`;
    case 'reference':
      return Prisma.sql`(
        SELECT lower(ref.name)
        FROM asset_field_values v
        JOIN assets ref
          ON ref.company_id = a.company_id
         AND ref.id = CASE
           WHEN jsonb_typeof(v.value) = 'array'
             AND jsonb_array_length(v.value) = 1
             AND (v.value->>0) ~ ${UUID_RE}
             THEN (v.value->>0)::uuid
           WHEN jsonb_typeof(v.value) = 'string'
             AND (v.value #>> '{}') ~ ${UUID_RE}
             THEN (v.value #>> '{}')::uuid
           ELSE NULL
         END
        WHERE ${where}
        LIMIT 1
      )`;
  }
}

/**
 * Next page of `ids` in `kind` order. `ids` is the already-filtered set
 * (company, layout, search, field filters). An empty set returns no rows.
 */
export async function orderedAssetIds(
  queryRaw: <T>(query: Prisma.Sql) => Promise<T>,
  args: {
    ids: string[];
    kind: AssetSortKind;
    fieldIds: string[];
    direction: 'asc' | 'desc';
    cursor: string | null;
    take: number;
  },
): Promise<string[]> {
  if (args.ids.length === 0 || args.take <= 0) return [];
  const key = keyKind(args.kind);
  const expr = fieldValueExpr(args.kind, args.fieldIds);
  const sortText = key === 'text' ? expr : Prisma.sql`NULL::text`;
  const sortNum = key === 'num' ? expr : Prisma.sql`NULL::numeric`;
  const sortTime = key === 'time' ? expr : Prisma.sql`NULL::timestamptz`;
  const cursor = args.cursor;
  const after = cursor ? keysetCompare(key, args.direction) : Prisma.sql`TRUE`;
  const dirNum =
    args.direction === 'asc' ? Prisma.sql`k.sort_num ASC NULLS LAST` : Prisma.sql`k.sort_num DESC NULLS LAST`;
  const dirText =
    args.direction === 'asc' ? Prisma.sql`k.sort_text ASC NULLS LAST` : Prisma.sql`k.sort_text DESC NULLS LAST`;
  const dirTime =
    args.direction === 'asc' ? Prisma.sql`k.sort_time ASC NULLS LAST` : Prisma.sql`k.sort_time DESC NULLS LAST`;
  const rows = await queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH keyed AS (
      SELECT a.id,
             ${sortText} AS sort_text,
             ${sortNum} AS sort_num,
             ${sortTime} AS sort_time
      FROM assets a
      WHERE a.id = ANY(${args.ids}::uuid[])
    )
    SELECT k.id
    FROM keyed k
    LEFT JOIN keyed c ON c.id = ${cursor}::uuid
    WHERE ${after}
    ORDER BY
      (k.sort_text IS NULL AND k.sort_num IS NULL AND k.sort_time IS NULL),
      ${dirNum},
      ${dirText},
      ${dirTime},
      k.id ASC
    LIMIT ${args.take}
  `);
  return rows.map((row) => row.id);
}

function keysetCompare(key: KeyKind, direction: 'asc' | 'desc'): Prisma.Sql {
  const valueAhead =
    key === 'num'
      ? direction === 'asc'
        ? Prisma.sql`k.sort_num > c.sort_num`
        : Prisma.sql`k.sort_num < c.sort_num`
      : key === 'time'
        ? direction === 'asc'
          ? Prisma.sql`k.sort_time > c.sort_time`
          : Prisma.sql`k.sort_time < c.sort_time`
        : direction === 'asc'
          ? Prisma.sql`k.sort_text > c.sort_text`
          : Prisma.sql`k.sort_text < c.sort_text`;
  const valueEqual =
    key === 'num'
      ? Prisma.sql`k.sort_num = c.sort_num`
      : key === 'time'
        ? Prisma.sql`k.sort_time = c.sort_time`
        : Prisma.sql`k.sort_text = c.sort_text`;
  const cursorEmpty =
    key === 'num'
      ? Prisma.sql`c.sort_num IS NULL`
      : key === 'time'
        ? Prisma.sql`c.sort_time IS NULL`
        : Prisma.sql`c.sort_text IS NULL`;
  const rowEmpty =
    key === 'num'
      ? Prisma.sql`k.sort_num IS NULL`
      : key === 'time'
        ? Prisma.sql`k.sort_time IS NULL`
        : Prisma.sql`k.sort_text IS NULL`;
  const cursorPresent =
    key === 'num'
      ? Prisma.sql`c.sort_num IS NOT NULL`
      : key === 'time'
        ? Prisma.sql`c.sort_time IS NOT NULL`
        : Prisma.sql`c.sort_text IS NOT NULL`;
  return Prisma.sql`(
    (
      ${cursorPresent}
      AND (${valueAhead} OR (${valueEqual} AND k.id > c.id) OR ${rowEmpty})
    )
    OR (${cursorEmpty} AND ${rowEmpty} AND k.id > c.id)
  )`;
}
