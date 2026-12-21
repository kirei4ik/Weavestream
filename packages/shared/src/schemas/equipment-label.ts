import { z } from 'zod';

/**
 * Six equipment layouts from docs/weavestream/catalog.md. Kept for movement
 * links and legacy callers; inventory-number features check the layout's
 * active fields instead (see `hasActiveInventoryNoField`).
 */
export const EQUIPMENT_LAYOUT_SLUGS = [
  'computer',
  'office',
  'peripheral',
  'server',
  'network',
  'nas',
] as const;

export const EQUIPMENT_LABEL_LAYOUT_SLUGS = EQUIPMENT_LAYOUT_SLUGS;

/** Slug of the layout field that carries the inventory number. */
export const INVENTORY_NO_FIELD_SLUG = 'inventory_no' as const;

/**
 * A layout field as returned by the API (`Date | null`) or serialized to the
 * web (`string | null`). The inventory-number features apply to every layout
 * that has an active field with this slug, regardless of the layout slug.
 */
export interface InventoryNoFieldLike {
  slug: string;
  archivedAt: Date | string | null;
}

export type InventoryNoLayoutLike =
  | readonly InventoryNoFieldLike[]
  | { slug?: string; fields: readonly InventoryNoFieldLike[] };

export function isActiveInventoryNoField(field: InventoryNoFieldLike): boolean {
  return field.slug === INVENTORY_NO_FIELD_SLUG && field.archivedAt === null;
}

/** Accepts either a layout object with `fields` or the fields array itself. */
export function hasActiveInventoryNoField(
  input: InventoryNoLayoutLike | null | undefined,
): boolean {
  if (!input) return false;
  const fields = Array.isArray(input)
    ? (input as readonly InventoryNoFieldLike[])
    : (input as { fields?: readonly InventoryNoFieldLike[] }).fields;
  return Array.isArray(fields) && fields.some(isActiveInventoryNoField);
}

export const LABEL_STATUS_VALUES = [
  'unmarked',
  'printed',
  'applied',
  'needs_replacement',
] as const;
export type LabelStatus = (typeof LABEL_STATUS_VALUES)[number];

/** Choices stored on the `label_status` DROPDOWN field of the six layouts. */
export const LABEL_STATUS_CHOICES = [
  { slug: 'unmarked', label: 'Не промаркировано' },
  { slug: 'printed', label: 'Напечатано' },
  { slug: 'applied', label: 'Наклеено' },
  { slug: 'needs_replacement', label: 'Требует замены' },
] as const;

/** Hidden layout fields that hold the label state. Only the server writes them. */
export const LABEL_FIELD_SLUGS = [
  'label_status',
  'printed_at',
  'applied_at',
  'label_actor',
] as const;
export type LabelFieldSlug = (typeof LABEL_FIELD_SLUGS)[number];

export const LABEL_ACTION_VALUES = [
  'confirm_print',
  'confirm_applied',
  'mark_needs_replacement',
] as const;
export type LabelAction = (typeof LABEL_ACTION_VALUES)[number];

export const updateEquipmentLabelSchema = z
  .object({
    action: z.enum(LABEL_ACTION_VALUES),
    /** Asset.updatedAt the caller saw; a stale value is refused with 409. */
    expectedUpdatedAt: z
      .string()
      .refine((value) => Number.isFinite(Date.parse(value)), 'expectedUpdatedAt must be a timestamp'),
  })
  .strict();

export type UpdateEquipmentLabelInput = z.infer<typeof updateEquipmentLabelSchema>;

export const equipmentLabelStateSchema = z
  .object({
    status: z.enum(LABEL_STATUS_VALUES),
    printedAt: z.string().nullable(),
    appliedAt: z.string().nullable(),
    confirmedBy: z.string().nullable(),
    /** Asset.updatedAt returned to the caller for the next optimistic check. */
    updatedAt: z.string(),
    /** False until the layout carries all four hidden label fields. */
    configured: z.boolean(),
  })
  .strict();

export type EquipmentLabelState = z.infer<typeof equipmentLabelStateSchema>;

/** Status label for UI/CSV. Empty legacy data means "not marked". */
export function labelStatusLabel(status: LabelStatus): string {
  return LABEL_STATUS_CHOICES.find((choice) => choice.slug === status)?.label ?? status;
}
