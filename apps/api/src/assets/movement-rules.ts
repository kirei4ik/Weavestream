/**
 * Pure rules for posting one movement draft (spec M). No database.
 * The caller holds the movement and equipment row locks and has re-read
 * the values passed in here.
 */

export const MOVEMENT_LAYOUT_SLUG = 'movement';

/** Equipment reference fields on a movement. Exactly one may be set. */
export const MOVEMENT_DEVICE_SLUGS = [
  'computer',
  'office',
  'peripheral',
  'server',
  'network',
  'nas',
] as const;

export type MovementDeviceSlug = (typeof MOVEMENT_DEVICE_SLUGS)[number];

/** Kinds the journal stores but does not apply automatically. */
export const MANUAL_MOVEMENT_KINDS = ['v1', 'v5', 'v6', 'v7'] as const;

/** Act-driven posting implements v7 write-off; standalone movements keep the manual set. */
export const ACT_POSTABLE_KINDS = ['v2', 'v3', 'v4', 'opt_5', 'v7'] as const;

/** Slugs a client must not write. They live on the asset row, not in fields. */
export const MOVEMENT_SYSTEM_SLUGS = [
  'posting_state',
  'postingState',
  'expected_asset_version',
  'expectedAssetVersion',
] as const;

const POSTED_OR_CANCELLED = new Set(['posted', 'cancelled']);

export function movementMutationBlock(postingState: string | null | undefined): string | null {
  if (postingState && POSTED_OR_CANCELLED.has(postingState)) {
    return 'A posted movement cannot be changed.';
  }
  return null;
}

export function systemFieldSlug(values: Record<string, unknown> | undefined): string | null {
  if (!values) return null;
  for (const slug of Object.keys(values)) {
    if ((MOVEMENT_SYSTEM_SLUGS as readonly string[]).includes(slug)) return slug;
  }
  return null;
}

/** First asset id stored in an ASSET_REFERENCE value (array or bare uuid). */
export function referenceId(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (!Array.isArray(value)) return null;
  for (const entry of value) {
    if (typeof entry === 'string' && entry.length > 0) return entry;
  }
  return null;
}

export function referenceIds(value: unknown): string[] {
  if (typeof value === 'string' && value.length > 0) return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

export interface EquipmentState {
  layoutSlug: string;
  archived: boolean;
  /** DROPDOWN slugs on the equipment status field. */
  statusChoices: readonly string[];
  status: string | null;
  employeeId: string | null;
  locationId: string | null;
  usageType: string | null;
}

export interface MovementFacts {
  kind: string | null;
  previousUserId: string | null;
  nextUserId: string | null;
  originId: string | null;
  destinationId: string | null;
}

/** Field writes applied to the equipment. Omitted keys stay as they are. `null` clears. */
export interface EquipmentChanges {
  employee: string | null;
  status?: string;
  location?: string;
}

export type PostingPlan =
  | { ok: true; changes: EquipmentChanges }
  | { ok: false; status: 400 | 409; reason: string };

const UNCHANGED = 'The draft was not changed.';

function refuse(status: 400 | 409, reason: string): PostingPlan {
  return { ok: false, status, reason: `${reason} ${UNCHANGED}` };
}

function sameRef(left: string | null, right: string | null): boolean {
  return left === right;
}

/**
 * In-use and on-stock status codes. Office uses opt_1/opt_2; the other
 * five equipment types use v1/v2. A dictionary that does not contain the
 * code stops the operation — kind is never copied into status.
 */
export function statusCodesFor(layoutSlug: string): { inUse: string; inStock: string } | null {
  if (layoutSlug === 'office') return { inUse: 'opt_1', inStock: 'opt_2' };
  if (
    layoutSlug === 'computer' ||
    layoutSlug === 'peripheral' ||
    layoutSlug === 'server' ||
    layoutSlug === 'network' ||
    layoutSlug === 'nas'
  ) {
    return { inUse: 'v1', inStock: 'v2' };
  }
  return null;
}

/** Written-off status code: office opt_6, the other five layouts v6. */
export function writtenOffCodeFor(layoutSlug: string): string | null {
  if (layoutSlug === 'office') return 'opt_6';
  if (
    layoutSlug === 'computer' ||
    layoutSlug === 'peripheral' ||
    layoutSlug === 'server' ||
    layoutSlug === 'network' ||
    layoutSlug === 'nas'
  ) {
    return 'v6';
  }
  return null;
}

function dictionaryHas(choices: readonly string[], slug: string): boolean {
  return choices.includes(slug);
}

/**
 * Decide the equipment write for one draft. Owner is never part of the
 * result: it changes only through an explicit next_owner instruction,
 * which this task does not apply.
 */
export function planPosting(equipment: EquipmentState, movement: MovementFacts): PostingPlan {
  if (equipment.archived) {
    return refuse(409, 'The equipment is archived.');
  }
  if (equipment.usageType === 'personal') {
    return refuse(409, 'A personal device is not posted automatically.');
  }
  const kind = movement.kind;
  if (!kind) return refuse(400, 'The movement has no kind.');
  if ((MANUAL_MOVEMENT_KINDS as readonly string[]).includes(kind)) {
    return refuse(409, `Automatic posting is not available for kind ${kind}.`);
  }

  const codes = statusCodesFor(equipment.layoutSlug);
  if (!codes) {
    return refuse(409, 'The equipment type has no posting status codes.');
  }

  if (kind === 'v2' || kind === 'v3' || kind === 'v4' || kind === 'opt_5') {
    if (!sameRef(movement.previousUserId, equipment.employeeId)) {
      return refuse(409, 'The movement sender does not match the current employee.');
    }
    if (!sameRef(movement.originId, equipment.locationId)) {
      return refuse(409, 'The movement origin does not match the current location.');
    }
  } else {
    return refuse(400, `Unknown movement kind ${kind}.`);
  }

  if (kind === 'opt_5') {
    if (!movement.originId) return refuse(409, 'A location change needs the current place.');
    if (!movement.destinationId || movement.destinationId === equipment.locationId) {
      return refuse(409, 'A location change needs a different destination.');
    }
    return { ok: true, changes: { employee: equipment.employeeId, location: movement.destinationId } };
  }

  const need = kind === 'v3' ? codes.inStock : codes.inUse;
  if (!dictionaryHas(equipment.statusChoices, codes.inStock) || !dictionaryHas(equipment.statusChoices, codes.inUse)) {
    return refuse(409, 'The status dictionary does not include the required state.');
  }

  if (kind === 'v2') {
    if (equipment.status !== codes.inStock) {
      return refuse(409, 'Issue requires equipment that is in stock.');
    }
    if (!movement.nextUserId) return refuse(409, 'Issue requires a recipient.');
    const changes: EquipmentChanges = { employee: movement.nextUserId, status: codes.inUse };
    if (movement.destinationId) changes.location = movement.destinationId;
    return { ok: true, changes };
  }

  if (kind === 'v3') {
    if (!equipment.employeeId) return refuse(409, 'Return requires a current employee.');
    if (!movement.destinationId) return refuse(409, 'Return requires a stock location.');
    return {
      ok: true,
      changes: { employee: null, status: codes.inStock, location: movement.destinationId },
    };
  }

  // v4 transfer
  if (!equipment.employeeId) return refuse(409, 'Transfer requires a current employee.');
  if (!movement.nextUserId || movement.nextUserId === equipment.employeeId) {
    return refuse(409, 'Transfer requires a different recipient.');
  }
  if (equipment.status !== codes.inUse) {
    return refuse(409, 'Transfer requires equipment that is in use.');
  }
  const changes: EquipmentChanges = { employee: movement.nextUserId, status: codes.inUse };
  if (movement.destinationId) changes.location = movement.destinationId;
  return { ok: true, changes };
}


/**
 * Act posting rules (ws-2ah.15, owner decisions 2026-12-17). Separate from
 * standalone movement drafts: acts follow the agreed operation matrix.
 * `MovementFacts.destinationId` is already the effective per-line override
 * or the global act destination. The caller holds the act, equipment and
 * movement locks and re-read equipment state under them.
 */
export function planActPosting(equipment: EquipmentState, movement: MovementFacts): PostingPlan {
  if (equipment.archived) {
    return refuse(409, 'The equipment is archived.');
  }
  if (equipment.usageType === 'personal') {
    return refuse(409, 'A personal device is not posted automatically.');
  }
  const kind = movement.kind;
  if (!kind) return refuse(400, 'The movement has no kind.');
  if (!(ACT_POSTABLE_KINDS as readonly string[]).includes(kind)) {
    if (kind === 'v1' || kind === 'v5' || kind === 'v6') {
      return refuse(409, `Automatic posting is not available for kind ${kind}.`);
    }
    return refuse(400, `Unknown movement kind ${kind}.`);
  }

  const codes = statusCodesFor(equipment.layoutSlug);
  if (!codes) {
    return refuse(409, 'The equipment type has no posting status codes.');
  }

  if (kind === 'v2') {
    if (
      !dictionaryHas(equipment.statusChoices, codes.inStock) ||
      !dictionaryHas(equipment.statusChoices, codes.inUse)
    ) {
      return refuse(409, 'The status dictionary does not include the required state.');
    }
    if (equipment.status !== codes.inStock) {
      return refuse(409, 'Issue requires equipment that is in stock.');
    }
    if (!movement.nextUserId) return refuse(400, 'Issue requires a recipient.');
    return {
      ok: true,
      changes: { employee: movement.nextUserId, status: codes.inUse },
    };
  }

  if (kind === 'v3') {
    if (!dictionaryHas(equipment.statusChoices, codes.inStock)) {
      return refuse(409, 'The status dictionary does not include the required state.');
    }
    if (!movement.previousUserId) {
      return refuse(400, 'Return requires the sender.');
    }
    if (!sameRef(movement.previousUserId, equipment.employeeId)) {
      return refuse(409, 'Return sender does not match the current employee.');
    }
    return {
      ok: true,
      changes: { employee: null, status: codes.inStock },
    };
  }

  if (kind === 'v4') {
    if (
      !dictionaryHas(equipment.statusChoices, codes.inStock) ||
      !dictionaryHas(equipment.statusChoices, codes.inUse)
    ) {
      return refuse(409, 'The status dictionary does not include the required state.');
    }
    if (!movement.previousUserId) {
      return refuse(400, 'Transfer requires the sender.');
    }
    if (!sameRef(movement.previousUserId, equipment.employeeId)) {
      return refuse(409, 'Transfer sender does not match the current employee.');
    }
    if (!movement.nextUserId) return refuse(400, 'Transfer requires a recipient.');
    if (movement.nextUserId === equipment.employeeId) {
      return refuse(409, 'Transfer requires a different recipient.');
    }
    if (equipment.status !== codes.inUse) {
      return refuse(409, 'Transfer requires equipment that is in use.');
    }
    if (!movement.destinationId) {
      return refuse(400, 'Transfer requires a destination location.');
    }
    return {
      ok: true,
      changes: {
        employee: movement.nextUserId,
        status: codes.inUse,
        location: movement.destinationId,
      },
    };
  }

  if (kind === 'opt_5') {
    if (!movement.originId) {
      return refuse(400, 'A location change needs the current place.');
    }
    if (!sameRef(movement.originId, equipment.locationId)) {
      return refuse(409, 'The movement origin does not match the current location.');
    }
    if (!movement.destinationId) {
      return refuse(400, 'A location change needs a destination.');
    }
    if (movement.destinationId === equipment.locationId) {
      return refuse(409, 'A location change needs a different destination.');
    }
    return {
      ok: true,
      changes: { employee: equipment.employeeId, location: movement.destinationId },
    };
  }

  // v7 write-off: owner must be named and match; the recipient never holds it.
  const writtenOff = writtenOffCodeFor(equipment.layoutSlug);
  if (!writtenOff) {
    return refuse(409, 'The equipment type has no posting status codes.');
  }
  if (!dictionaryHas(equipment.statusChoices, writtenOff)) {
    return refuse(409, 'The status dictionary does not include the written-off state.');
  }
  if (!movement.previousUserId) {
    return refuse(400, 'Write-off requires the current owner as sender.');
  }
  if (!sameRef(movement.previousUserId, equipment.employeeId)) {
    return refuse(409, 'Write-off sender does not match the current owner.');
  }
  return {
    ok: true,
    changes: { employee: null, status: writtenOff },
  };
}
