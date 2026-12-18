import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditLogService, type PersistedAuditEntry } from '../audit/audit.service.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { lockAndSnapshotAsset } from './asset-versions.js';
import type { AuditMeta } from './assets.service.js';
import { AssetsService } from './assets.service.js';
import { actorCanPostMovement } from './movement-access.js';
import {
  MOVEMENT_DEVICE_SLUGS,
  MOVEMENT_LAYOUT_SLUG,
  planActPosting,
  planPosting,
  referenceId,
  type EquipmentChanges,
  type MovementDeviceSlug,
} from './movement-rules.js';

type FieldRow = { value: Prisma.JsonValue; assetField: { slug: string; options: Prisma.JsonValue } };

function valuesBySlug(rows: FieldRow[]): Map<string, Prisma.JsonValue> {
  const out = new Map<string, Prisma.JsonValue>();
  for (const row of rows) out.set(row.assetField.slug, row.value);
  return out;
}

function choiceSlugs(options: Prisma.JsonValue): string[] {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return [];
  const choices = (options as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return [];
  return choices.flatMap((choice) => {
    if (!choice || typeof choice !== 'object') return [];
    const slug = (choice as { slug?: unknown }).slug;
    return typeof slug === 'string' ? [slug] : [];
  });
}

function asText(value: Prisma.JsonValue | undefined): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function eventMillis(value: Prisma.JsonValue | undefined): number | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function changesToFields(changes: EquipmentChanges): Record<string, unknown> {
  const fields: Record<string, unknown> = { employee: changes.employee };
  if (changes.status !== undefined) fields.status = changes.status;
  if (changes.location !== undefined) fields.location = changes.location;
  return fields;
}

/**
 * Post one movement draft inside a single transaction: lock the draft,
 * then the equipment row, re-read versions, and either apply M or leave
 * the draft untouched. A repeat of the same post returns the posted row
 * before the equal-time check. Alerts run only after commit.
 */
@Injectable()
export class MovementPostingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: AssetsService,
    private readonly audit: AuditLogService,
  ) {}

  async post(
    actor: AuthedUser,
    companyId: string,
    movementId: string,
    meta: AuditMeta,
    actItemId?: string,
  ) {
    if (!(await actorCanPostMovement(this.prisma, actor, companyId))) {
      throw new ForbiddenException(
        'Posting a movement requires company.manage and asset.write in this company.',
      );
    }

    const outcome = await this.prisma.$transaction((tx) =>
      this.postDraftInTransaction(tx, actor, companyId, movementId, meta, actItemId),
    );

    for (const entry of outcome.audits) this.audit.dispatch(entry);
    return this.assets.get(actor, companyId, movementId);
  }

  /**
   * Apply one draft inside the caller's transaction. Act posting creates
   * the draft in that same transaction, then calls this so the equipment
   * write, the posted flag, the act-line link and the audit commit together.
   * A repeat of an already posted row returns no new audit.
   */
  async postDraftInTransaction(
    tx: Prisma.TransactionClient,
    actor: AuthedUser,
    companyId: string,
    movementId: string,
    meta: AuditMeta,
    actItemId?: string,
  ): Promise<{ audits: PersistedAuditEntry[] }> {
      if (!(await lockAndSnapshotAsset(tx, companyId, movementId))) {
        throw new NotFoundException();
      }
      const movement = await tx.asset.findFirst({
        where: { id: movementId, companyId },
        include: {
          assetLayout: { include: { fields: true } },
          fieldValues: { include: { assetField: true } },
        },
      });
      if (!movement || movement.assetLayout.slug !== MOVEMENT_LAYOUT_SLUG) {
        throw new NotFoundException();
      }
      if (movement.postingState === 'posted') {
        if (actItemId) await this.assertSamePostedLink(tx, companyId, movementId, actItemId);
        return { audits: [] as PersistedAuditEntry[] };
      }
      if (movement.postingState !== 'draft') {
        throw new ConflictException(
          'Only a draft movement can be posted. The record was not changed.',
        );
      }

      const values = valuesBySlug(movement.fieldValues);
      const linked = MOVEMENT_DEVICE_SLUGS.flatMap((slug) => {
        const id = referenceId(values.get(slug));
        return id ? [{ slug, id }] : [];
      });
      if (linked.length !== 1) {
        throw new BadRequestException(
          'A movement must name exactly one equipment record. The draft was not changed.',
        );
      }
      const deviceRef = linked[0]!;
      const when = eventMillis(values.get('event_at'));
      if (when === null) {
        throw new BadRequestException(
          'The movement has no event time. The draft was not changed.',
        );
      }

      // Equipment id is the only extra lock, so the order is fixed.
      // Several ids would be locked in ascending order.
      const deviceIds = [deviceRef.id].sort();
      for (const deviceId of deviceIds) {
        if (!(await lockAndSnapshotAsset(tx, companyId, deviceId))) {
          throw new NotFoundException();
        }
      }

      const equipment = await tx.asset.findFirst({
        where: { id: deviceRef.id, companyId },
        include: {
          assetLayout: { include: { fields: true } },
          fieldValues: { include: { assetField: true } },
        },
      });
      if (!equipment || equipment.assetLayout.slug !== deviceRef.slug) {
        throw new BadRequestException(
          'The linked record is not the equipment type named on the movement. The draft was not changed.',
        );
      }
      const equipmentValues = valuesBySlug(equipment.fieldValues);
      const statusField = equipment.assetLayout.fields.find((field) => field.slug === 'status');
      // Time conflicts are decided before the version and state rules so a
      // later or simultaneous posted movement is the reason the draft stays.
      await this.assertNoConflictingPost(tx, companyId, movementId, deviceRef, when);

      const version = await tx.assetVersion.aggregate({
        where: { assetId: deviceRef.id, companyId },
        _max: { version: true },
      });
      const currentVersion = version._max.version ?? 0;
      if (movement.expectedAssetVersion === null || movement.expectedAssetVersion !== currentVersion) {
        throw new ConflictException(
          'The equipment changed since this draft was saved. The draft was not changed.',
        );
      }

      const equipmentState = {
        layoutSlug: equipment.assetLayout.slug,
        archived: equipment.archivedAt !== null,
        statusChoices: choiceSlugs(statusField?.options ?? null),
        status: asText(equipmentValues.get('status')),
        employeeId: referenceId(equipmentValues.get('employee')),
        locationId: referenceId(equipmentValues.get('location')),
        usageType: asText(equipmentValues.get('usage_type')),
      };
      const movementFacts = {
        kind: asText(values.get('kind')),
        previousUserId: referenceId(values.get('previous_user')),
        nextUserId: referenceId(values.get('next_user')),
        originId: referenceId(values.get('origin')),
        destinationId: referenceId(values.get('destination')),
      };
      // Act lines use the owner-confirmed rules (ws-2ah.15); standalone
      // movement drafts keep their original M contract.
      const plan = actItemId
        ? planActPosting(equipmentState, movementFacts)
        : planPosting(equipmentState, movementFacts);
      if (!plan.ok) {
        if (plan.status === 400) throw new BadRequestException(plan.reason);
        throw new ConflictException(plan.reason);
      }
      const actLine = actItemId
        ? await this.lockActLine(tx, companyId, movementId, deviceRef.id, actItemId)
        : null;

      const audits: PersistedAuditEntry[] = [];
      const deviceAudit = await this.assets.updateWithin(
        tx,
        actor,
        companyId,
        deviceRef.id,
        { fieldValues: changesToFields(plan.changes) },
        meta,
      );
      audits.push(deviceAudit);
      const marked = await tx.asset.updateMany({
        where: { id: movementId, companyId, postingState: 'draft' },
        data: { postingState: 'posted', updatedBy: actor.id },
      });
      if (marked.count !== 1) {
        throw new ConflictException(
          'The movement changed during posting. Nothing was saved.',
        );
      }
      if (actItemId && actLine) {
        // updateMany, not update: the tenant guard rejects a write whose
        // where has no companyId, and update() only accepts the unique id.
        const linked = await tx.actItem.updateMany({
          where: {
            id: actItemId,
            companyId,
            actId: actLine.actId,
            assetId: deviceRef.id,
          },
          data: { movementId },
        });
        if (linked.count !== 1) {
          throw new ConflictException(
            'The act line changed during posting. Nothing was saved.',
          );
        }
      }
      audits.push(
        await this.audit.logWithClient(tx, {
          actorId: actor.id,
          action: 'movement.post',
          entityType: 'Asset',
          entityId: movementId,
          companyId,
          ip: meta.ip,
          userAgent: meta.userAgent,
          before: { postingState: 'draft', equipmentId: deviceRef.id, version: currentVersion },
          after: {
            postingState: 'posted',
            equipmentId: deviceRef.id,
            changes: plan.changes,
            ...(actItemId ? { actItemId } : {}),
          },
        }),
      );
    return { audits };
  }

  /**
   * A repeat of a posted movement may name the same act line and nothing else.
   * A different line, or a line from another company, does not change the row.
   */
  private async assertSamePostedLink(
    tx: Prisma.TransactionClient,
    companyId: string,
    movementId: string,
    actItemId: string,
  ): Promise<void> {
    const item = await tx.actItem.findFirst({
      where: { id: actItemId, companyId, movementId },
      select: { id: true },
    });
    if (!item) {
      throw new ConflictException(
        'The movement is already posted. The act link was not changed.',
      );
    }
  }

  /**
   * Lock the act line and refuse a second movement, another company, or
   * equipment that is not the device on this draft. The caller writes the
   * link only after the draft is marked posted, in the same transaction.
   */
  private async lockActLine(
    tx: Prisma.TransactionClient,
    companyId: string,
    movementId: string,
    equipmentId: string,
    actItemId: string,
  ): Promise<{ actId: string }> {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        company_id: string;
        act_id: string;
        asset_id: string;
        movement_id: string | null;
      }>
    >`
      SELECT id, company_id, act_id, asset_id, movement_id
      FROM act_items
      WHERE id = CAST(${actItemId} AS uuid)
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row || row.company_id !== companyId) {
      throw new BadRequestException(
        'The act line is not in this company. The draft was not changed.',
      );
    }
    if (row.asset_id !== equipmentId) {
      throw new BadRequestException(
        'The act line names different equipment. The draft was not changed.',
      );
    }
    if (row.movement_id && row.movement_id !== movementId) {
      throw new ConflictException(
        'This act line is already the basis of another movement. The draft was not changed.',
      );
    }
    const other = await tx.actItem.findFirst({
      where: { companyId, movementId, NOT: { id: actItemId } },
      select: { id: true },
    });
    if (other) {
      throw new ConflictException(
        'This movement is already linked to another act line. The draft was not changed.',
      );
    }
    return { actId: row.act_id };
  }

  /**
   * A later posted movement on the same equipment refuses the whole post.
   * The same instant on a different posted movement is also refused.
   * The caller already returned when THIS row is posted, so a repeat does
   * not reach this check.
   */
  private async assertNoConflictingPost(
    tx: Prisma.TransactionClient,
    companyId: string,
    movementId: string,
    deviceRef: { slug: MovementDeviceSlug; id: string },
    when: number,
  ): Promise<void> {
    const others = await tx.asset.findMany({
      where: {
        companyId,
        id: { not: movementId },
        postingState: 'posted',
        assetLayout: { slug: MOVEMENT_LAYOUT_SLUG },
        fieldValues: {
          some: {
            assetField: { slug: deviceRef.slug },
            value: { array_contains: deviceRef.id },
          },
        },
      },
      select: {
        id: true,
        fieldValues: {
          where: { assetField: { slug: 'event_at' } },
          select: { value: true },
        },
      },
    });
    for (const other of others) {
      const otherWhen = eventMillis(other.fieldValues[0]?.value);
      if (otherWhen === null) continue;
      if (otherWhen > when) {
        throw new ConflictException(
          'A later posted movement already exists for this equipment. The draft was not changed.',
        );
      }
      if (otherWhen === when) {
        throw new ConflictException(
          'Another posted movement uses the same time. Set a distinct time. The draft was not changed.',
        );
      }
    }
  }
}
