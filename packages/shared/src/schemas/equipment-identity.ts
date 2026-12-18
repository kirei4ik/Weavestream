import { z } from 'zod';

/**
 * Same code rule as `tools/equipment-registry/src/normalize.mjs`.
 * NFKC, trim, upper case, 1..64 characters, letters, digits and `._/-`.
 */
export const EQUIPMENT_CODE_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,62}$/u;

export function normalizeEquipmentCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.normalize('NFKC').trim().toUpperCase();
  return EQUIPMENT_CODE_PATTERN.test(value) ? value : null;
}

export const EQUIPMENT_IDENTITY_STATES = ['missing', 'pending', 'verified', 'conflict', 'unavailable'] as const;
export type EquipmentIdentityState = (typeof EQUIPMENT_IDENTITY_STATES)[number];

/** What the browser may see. No registry ids and no other asset's target. */
export const equipmentIdentitySchema = z
  .object({
    state: z.enum(EQUIPMENT_IDENTITY_STATES),
    code: z.string().nullable(),
    /** Set when the card has no usable number, so the registry was not asked. */
    codeError: z.enum(['empty', 'invalid']).nullable(),
    printReady: z.boolean(),
    /**
     * Verified in the registry, matching receipt, and no AuditLog row yet.
     * The GET that reports this does not write the row.
     */
    auditPending: z.boolean(),
    updatedAt: z.string(),
    model: z.string().nullable(),
    serial: z.string().nullable(),
  })
  .strict();

export type EquipmentIdentity = z.infer<typeof equipmentIdentitySchema>;

export const confirmEquipmentIdentitySchema = z
  .object({
    updatedAt: z.string().refine((value) => Number.isFinite(Date.parse(value)), 'updatedAt must be a timestamp'),
    acknowledged: z.literal(true),
  })
  .strict();

export type ConfirmEquipmentIdentityInput = z.infer<typeof confirmEquipmentIdentitySchema>;

export const confirmEquipmentIdentityResultSchema = z
  .object({
    state: z.literal('verified'),
    printReady: z.boolean(),
    updatedAt: z.string(),
    /** True when the registry was already verified. The audit actor stays the original one. */
    replayed: z.boolean(),
  })
  .strict();

export type ConfirmEquipmentIdentityResult = z.infer<typeof confirmEquipmentIdentityResultSchema>;
