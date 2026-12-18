import {
  LABEL_ACTION_VALUES,
  LABEL_FIELD_SLUGS,
  LABEL_STATUS_VALUES,
  type EquipmentLabelState,
  type LabelAction,
  type LabelStatus,
} from '@weavestream/shared';

/** Current label values read from the four hidden layout fields. */
export interface EquipmentLabelSnapshot {
  status: LabelStatus;
  printedAt: string | null;
  appliedAt: string | null;
  confirmedBy: string | null;
}

export type LabelTransitionPlan =
  | { ok: true; changed: boolean; next: EquipmentLabelSnapshot }
  | { ok: false; reason: string };

const STATUSES = new Set<string>(LABEL_STATUS_VALUES);
const ACTIONS = new Set<string>(LABEL_ACTION_VALUES);

function timestamp(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Empty/missing label_status on an older card means "not marked". */
export function readEquipmentLabelSnapshot(values: Record<string, unknown>): EquipmentLabelSnapshot {
  const rawStatus = typeof values.label_status === 'string' ? values.label_status.trim() : '';
  const status: LabelStatus = STATUSES.has(rawStatus) ? (rawStatus as LabelStatus) : 'unmarked';
  return {
    status,
    printedAt: timestamp(values.printed_at),
    appliedAt: timestamp(values.applied_at),
    confirmedBy: text(values.label_actor),
  };
}

export function labelStateFromSnapshot(
  snapshot: EquipmentLabelSnapshot,
  updatedAt: string,
  configured: boolean,
): EquipmentLabelState {
  return {
    status: snapshot.status,
    printedAt: snapshot.printedAt,
    appliedAt: snapshot.appliedAt,
    confirmedBy: snapshot.confirmedBy,
    updatedAt,
    configured,
  };
}

/** A client must never write these hidden fields directly through PATCH/POST. */
export function equipmentLabelSystemSlug(values: Record<string, unknown> | undefined): string | null {
  if (!values) return null;
  for (const slug of Object.keys(values)) {
    if ((LABEL_FIELD_SLUGS as readonly string[]).includes(slug)) return slug;
  }
  return null;
}

export function labelFieldConfigured(slugs: readonly string[]): boolean {
  return LABEL_FIELD_SLUGS.every((slug) => slugs.includes(slug));
}

export function isLabelAction(value: string): value is LabelAction {
  return ACTIONS.has(value);
}

/**
 * State machine for explicit label confirmation commands.
 * Same-action repeats are idempotent (no change, no new audit row).
 */
export function planEquipmentLabelTransition(
  current: EquipmentLabelSnapshot,
  action: LabelAction,
  now: string,
  actorName: string,
): LabelTransitionPlan {
  switch (action) {
    case 'confirm_print':
      if (current.status === 'printed') return { ok: true, changed: false, next: current };
      return {
        ok: true,
        changed: true,
        next: {
          status: 'printed',
          printedAt: now,
          appliedAt: null,
          confirmedBy: actorName,
        },
      };
    case 'confirm_applied':
      if (current.status === 'applied') return { ok: true, changed: false, next: current };
      if (current.status !== 'printed') {
        return { ok: false, reason: 'Сначала подтвердите печать наклейки: наклеивание не отмечено.' };
      }
      return {
        ok: true,
        changed: true,
        next: {
          status: 'applied',
          printedAt: current.printedAt,
          appliedAt: now,
          confirmedBy: actorName,
        },
      };
    case 'mark_needs_replacement':
      if (current.status === 'needs_replacement') return { ok: true, changed: false, next: current };
      return {
        ok: true,
        changed: true,
        next: {
          status: 'needs_replacement',
          printedAt: current.printedAt,
          appliedAt: current.appliedAt,
          confirmedBy: actorName,
        },
      };
  }
}
