import {
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  EquipmentLabelState,
  LabelAction,
  UpdateEquipmentLabelInput,
} from '@weavestream/shared';
import { hasActiveInventoryNoField, LABEL_FIELD_SLUGS } from '@weavestream/shared';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditLogService, type PersistedAuditEntry } from '../audit/audit.service.js';
import { isProgrammatic, type AuthedUser } from '../common/current-user.decorator.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PermissionService } from '../rbac/permission.service.js';
import type { AuditMeta } from './assets.service.js';
import { AssetsService } from './assets.service.js';
import {
  labelFieldConfigured,
  labelStateFromSnapshot,
  planEquipmentLabelTransition,
  readEquipmentLabelSnapshot,
} from './equipment-label-rules.js';

const AUDIT_BY_ACTION: Record<LabelAction, string> = {
  confirm_print: AUDIT_ACTIONS.asset.labelPrinted,
  confirm_applied: AUDIT_ACTIONS.asset.labelApplied,
  mark_needs_replacement: AUDIT_ACTIONS.asset.labelReplacement,
};

function fail(status: number, error: string, message: string): HttpException {
  return new HttpException({ message, error }, status);
}

const CHANGED = 'Карточка изменилась. Обновите её и повторите действие.';
const NOT_CONFIGURED = 'Поля статуса маркировки ещё не добавлены в тип оборудования.';
const NOT_APPLICABLE = 'Маркировка доступна только для действующего оборудования.';

@Injectable()
export class EquipmentLabelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly assets: AssetsService,
    private readonly audit: AuditLogService,
  ) {}

  async update(
    actor: AuthedUser,
    companyId: string,
    assetId: string,
    input: UpdateEquipmentLabelInput,
    meta: AuditMeta,
  ): Promise<EquipmentLabelState> {
    this.assertStaff(actor);
    const decision = await this.permissions.can(actor, 'asset.write', { companyId });
    if (!decision.allowed) {
      throw new ForbiddenException('You cannot perform this action for this company.');
    }

    type Outcome = { state: EquipmentLabelState; persisted: PersistedAuditEntry | null };
    const outcome = await this.prisma.$transaction<Outcome>(async (tx) => {
      await tx.$queryRaw`SELECT id FROM assets WHERE id = ${assetId}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
      const asset = await tx.asset.findFirst({
        where: { id: assetId, companyId },
        include: {
          assetLayout: { include: { fields: true } },
          fieldValues: { include: { assetField: true } },
        },
      });
      if (!asset) throw new NotFoundException();
      if (
        asset.archivedAt !== null ||
        !hasActiveInventoryNoField(asset.assetLayout.fields)
      ) {
        throw fail(409, 'label_not_applicable', NOT_APPLICABLE);
      }
      const liveSlugs = asset.assetLayout.fields
        .filter((field) => field.archivedAt === null)
        .map((field) => field.slug);
      if (!labelFieldConfigured(liveSlugs)) {
        throw fail(409, 'label_fields_missing', NOT_CONFIGURED);
      }
      const expected = new Date(input.expectedUpdatedAt);
      if (!Number.isFinite(expected.getTime()) || expected.getTime() !== asset.updatedAt.getTime()) {
        throw fail(409, 'asset_changed', CHANGED);
      }

      const values: Record<string, unknown> = {};
      for (const row of asset.fieldValues) {
        if ((LABEL_FIELD_SLUGS as readonly string[]).includes(row.assetField.slug)) {
          values[row.assetField.slug] = row.value;
        }
      }
      const current = readEquipmentLabelSnapshot(values);
      const now = new Date().toISOString();
      const actorName = await this.actorName(actor, tx);
      const plan = planEquipmentLabelTransition(current, input.action, now, actorName);
      if (!plan.ok) {
        throw fail(409, 'label_transition_invalid', plan.reason);
      }

      if (!plan.changed) {
        return {
          state: labelStateFromSnapshot(current, asset.updatedAt.toISOString(), true),
          persisted: null,
        };
      }

      await this.assets.updateWithinLabel(
        tx,
        actor,
        companyId,
        assetId,
        {
          fieldValues: {
            label_status: plan.next.status,
            printed_at: plan.next.printedAt,
            applied_at: plan.next.appliedAt,
            label_actor: plan.next.confirmedBy,
          },
        },
        meta,
      );
      const fresh = await tx.asset.findFirst({
        where: { id: assetId, companyId },
        select: { updatedAt: true },
      });
      const persisted = await this.audit.logWithClient(tx, {
        actorId: actor.id,
        action: AUDIT_BY_ACTION[input.action],
        entityType: 'Asset',
        entityId: assetId,
        companyId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        before: current,
        after: plan.next,
      });
      return {
        state: labelStateFromSnapshot(
          plan.next,
          (fresh?.updatedAt ?? new Date(now)).toISOString(),
          true,
        ),
        persisted,
      };
    });

    if (outcome.persisted) this.audit.dispatch(outcome.persisted);
    return outcome.state;
  }

  /** Staff browser session only; API keys, MCP, clients and contractors are refused. */
  private assertStaff(actor: AuthedUser): void {
    if (isProgrammatic(actor) || actor.role === 'CLIENT_USER' || actor.role === 'CONTRACTOR') {
      throw new ForbiddenException();
    }
  }

  private async actorName(actor: AuthedUser, tx: Prisma.TransactionClient): Promise<string> {
    const user = await tx.user.findUnique({
      where: { id: actor.id },
      select: { name: true, email: true },
    });
    const label = [user?.name, user?.email].find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0,
    );
    return (label ?? actor.email).trim();
  }
}
