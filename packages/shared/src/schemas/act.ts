import { z } from 'zod';

/** Movement kinds an act may name. Posting of v1/v5/v6/v7 stays out of scope. */
export const ACT_KINDS = ['v1', 'v2', 'v3', 'v4', 'opt_5', 'v5', 'v6', 'v7'] as const;
export type ActKind = (typeof ACT_KINDS)[number];

export const ACT_KIND_LABELS: Record<ActKind, string> = {
  v1: 'Поступление',
  v2: 'Выдача',
  v3: 'Возврат',
  v4: 'Передача',
  opt_5: 'Перемещение',
  v5: 'В ремонт',
  v6: 'Из ремонта',
  v7: 'Списание',
};

/** Equipment layouts a line may reference. The act picker searches all of these. */
export const ACT_EQUIPMENT_SLUGS = [
  'computer',
  'office',
  'peripheral',
  'server',
  'network',
  'nas',
] as const;

/** Fields the act picker matches, in the order a hit is explained. */
export const ACT_EQUIPMENT_FIELD_SLUGS = ['inventory_no', 'model', 'serial'] as const;
export type ActEquipmentFieldSlug = (typeof ACT_EQUIPMENT_FIELD_SLUGS)[number];

export const actEquipmentQuerySchema = z
  .object({
    q: z.string().trim().max(200).optional(),
    type: z.enum(ACT_EQUIPMENT_SLUGS).optional(),
    /** Per-transfer sender filter: only equipment assigned to this employee. */
    senderId: z.guid().optional(),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: z.guid().optional(),
  })
  .strict();

export const actEquipmentHitSchema = z
  .object({
    id: z.guid(),
    name: z.string(),
    layoutSlug: z.enum(ACT_EQUIPMENT_SLUGS),
    layoutName: z.string(),
    inventoryNo: z.string().nullable(),
    model: z.string().nullable(),
    serial: z.string().nullable(),
    matchedOn: z.enum(['name', ...ACT_EQUIPMENT_FIELD_SLUGS]).nullable(),
  })
  .strict();

export const actEquipmentPageSchema = z
  .object({
    items: z.array(actEquipmentHitSchema),
    nextCursor: z.guid().nullable(),
  })
  .strict();

export type ActEquipmentQuery = z.infer<typeof actEquipmentQuerySchema>;
export type ActEquipmentHit = z.infer<typeof actEquipmentHitSchema>;
export type ActEquipmentPage = z.infer<typeof actEquipmentPageSchema>;

export const ACT_PARTY_SLUG = {
  organization: 'entity',
  previousUser: 'employee',
  nextUser: 'employee',
  origin: 'location',
  destination: 'location',
} as const;

/**
 * Shape of a server-assigned act number: `ACT-YYYY-NNNNNN`. The year is
 * the API server's UTC year at assignment time (a fixed, documented
 * timezone) — never derived from the act's eventAt. Migration 0105 seeds
 * the per-company/year counters from numbers matching this shape.
 */
export const ACT_NUMBER_PATTERN = /^ACT-\d{4}-\d{6}$/;

/** Format a server-assigned number; refuses anything the series cannot hold. */
export function formatActNumber(year: number, value: number): string {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new RangeError(`Act number year must be 1000..9999, got ${year}`);
  }
  if (!Number.isInteger(value) || value < 1 || value > 999999) {
    throw new RangeError(`Act number value must be 1..999999, got ${value}`);
  }
  return `ACT-${year}-${String(value).padStart(6, '0')}`;
}

export const actNumberSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'Number must be letters, digits, and . _ / -');

export const actKindSchema = z.enum(ACT_KINDS);

const actItemInputSchema = z
  .object({
    assetId: z.guid(),
    position: z.number().int().min(1).max(500),
    /** Optional per-line location override. Omitted keeps an existing
     * line's destination on PATCH; null explicitly clears it. */
    destinationId: z.guid().nullable().optional(),
  })
  .strict();

export const actItemsSchema = z
  .array(actItemInputSchema)
  .max(200)
  .superRefine((items, ctx) => {
    const assets = new Set<string>();
    const positions = new Set<number>();
    for (const item of items) {
      if (assets.has(item.assetId)) {
        ctx.addIssue({
          code: 'custom',
          message: 'The same equipment cannot appear twice in one act.',
          path: ['assetId'],
        });
      }
      assets.add(item.assetId);
      if (positions.has(item.position)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Two lines cannot share a position.',
          path: ['position'],
        });
      }
      positions.add(item.position);
    }
    const ordered = [...positions].sort((a, b) => a - b);
    for (let i = 0; i < ordered.length; i += 1) {
      if (ordered[i] !== i + 1) {
        ctx.addIssue({
          code: 'custom',
          message: 'Positions must be 1 through the number of lines.',
          path: ['position'],
        });
        break;
      }
    }
  });

const headerFields = {
  /**
   * Legacy API-client compatibility: an explicit number is stored as-is
   * and stays PATCH-editable (`numberAuto: false`). Omitted — the
   * standard web flow — means the server assigns ACT-YYYY-NNNNNN at
   * first save and the number is immutable afterwards.
   */
  number: actNumberSchema.optional(),
  /** Idempotency key of one create attempt (randomClientId()). The same
   * key with the same payload returns the same act; another payload
   * under the same key is rejected with a 409. */
  clientKey: z.guid().optional(),
  eventAt: z.string().datetime({ offset: true }),
  kind: actKindSchema,
  organizationId: z.guid().nullable(),
  previousUserId: z.guid().nullable(),
  nextUserId: z.guid().nullable(),
  originId: z.guid().nullable(),
  destinationId: z.guid().nullable(),
  items: actItemsSchema,
};

export const createActSchema = z.object(headerFields).strict();

export const updateActSchema = z
  .object({
    version: z.number().int().min(1),
    number: actNumberSchema.optional(),
    eventAt: z.string().datetime({ offset: true }).optional(),
    kind: actKindSchema.optional(),
    organizationId: z.guid().nullable().optional(),
    previousUserId: z.guid().nullable().optional(),
    nextUserId: z.guid().nullable().optional(),
    originId: z.guid().nullable().optional(),
    destinationId: z.guid().nullable().optional(),
    items: actItemsSchema.optional(),
  })
  .strict();

const actRefSchema = z
  .object({
    id: z.guid(),
    name: z.string(),
  })
  .strict();

export const actItemSchema = z
  .object({
    id: z.guid(),
    position: z.number().int(),
    assetId: z.guid(),
    assetName: z.string(),
    layoutSlug: z.string(),
    layoutName: z.string(),
    expectedVersion: z.number().int().min(0),
    /** Movement this line is the basis of. Null until that movement is posted. */
    movementId: z.guid().nullable(),
    /** Per-line location override; null means use the act's global destination. */
    destinationId: z.guid().nullable().optional(),
    destinationName: z.string().nullable().optional(),
  })
  .strict();

/** Body of POST .../assets/:id/post. Empty body keeps the previous post. */
export const postMovementSchema = z.preprocess(
  (value) => (value == null ? {} : value),
  z
    .object({
      actItemId: z.guid().optional(),
    })
    .strict(),
);

export type PostMovementInput = z.infer<typeof postMovementSchema>;

export const actSchema = z
  .object({
    id: z.guid(),
    companyId: z.guid(),
    number: z.string(),
    /** True when the server assigned the number; such numbers can be
     * echoed back by PATCH but never changed. Legacy manual numbers
     * stay PATCH-editable for old API clients (the web UI is
     * read-only for both). */
    numberAuto: z.boolean(),
    eventAt: z.string().datetime({ offset: true }),
    kind: actKindSchema,
    organization: actRefSchema.nullable(),
    previousUser: actRefSchema.nullable(),
    nextUser: actRefSchema.nullable(),
    origin: actRefSchema.nullable(),
    destination: actRefSchema.nullable(),
    authorId: z.guid(),
    version: z.number().int(),
    status: z.enum(['draft', 'posted', 'cancelled']),
    postedById: z.guid().nullable(),
    postedByName: z.string().nullable(),
    postedAt: z.string().datetime({ offset: true }).nullable(),
    items: z.array(actItemSchema),
  })
  .strict();

export const actSummarySchema = actSchema.omit({ items: true }).extend({
  itemCount: z.number().int().min(0),
});

export type CreateActInput = z.infer<typeof createActSchema>;
export type UpdateActInput = z.infer<typeof updateActSchema>;
export type ActItemView = z.infer<typeof actItemSchema>;
export type ActView = z.infer<typeof actSchema>;
export type ActSummary = z.infer<typeof actSummarySchema>;
