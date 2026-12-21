import {
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditLogService, type PersistedAuditEntry } from '../audit/audit.service.js';
import { isProgrammatic, type AuthedUser } from '../common/current-user.decorator.js';
import { describeError } from '../common/describe-error.js';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { PermissionService } from '../rbac/permission.service.js';
import type { Action } from '../rbac/permissions.js';
import {
  hasActiveInventoryNoField,
  normalizeEquipmentCode,
  type ConfirmEquipmentIdentityInput,
  type ConfirmEquipmentIdentityResult,
  type EquipmentIdentity,
} from '@weavestream/shared';
import {
  EquipmentRegistryClient,
  type RegistryReceipt,
  type RegistryTarget,
} from './equipment-registry.client.js';

const CONFLICT = 'Этот номер нельзя подтвердить для этого оборудования.';
const UNCERTAIN =
  'Исход подтверждения не определён. Повторите: уже подтверждённый номер не перепривязывается.';
const NOT_APPLICABLE = 'Подтверждение номера доступно только для действующего оборудования.';
const CHANGED = 'Карточка изменилась. Обновите её и сверьте номер ещё раз.';
const NUMBER_MISSING = 'В карточке нет инвентарного номера.';
const NUMBER_INVALID = 'Инвентарный номер не подходит для постоянного кода.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Card {
  id: string;
  companyId: string;
  archivedAt: Date | null;
  updatedAt: Date;
  inventoryNoActive: boolean;
  inventoryNo: string | null;
  model: string | null;
  serial: string | null;
}

function fail(status: number, error: string, message: string): HttpException {
  return new HttpException({ message, error }, status);
}

function fieldText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

@Injectable()
export class EquipmentIdentityService {
  private readonly logger = new Logger(EquipmentIdentityService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditLogService,
    private readonly registry: EquipmentRegistryClient,
  ) {}

  async read(actor: AuthedUser, companyId: string, assetId: string): Promise<EquipmentIdentity> {
    this.assertStaff(actor);
    await this.assertCan(actor, 'asset.read', companyId);
    const card = await this.load(this.prisma, companyId, assetId);
    if (this.notApplicable(card)) throw fail(409, 'equipment_not_applicable', NOT_APPLICABLE);
    const unusable = this.unusableNumber(card);
    if (unusable) return unusable;
    const number = normalizeEquipmentCode(card.inventoryNo)!;
    const published = await this.publishedPrimary(companyId, assetId);
    if (published === 'down') return this.browser(card, number, 'unavailable', false);
    if (published && published !== number) return this.browser(card, number, 'conflict', false);
    const view = await this.registry.status({ code: number, companyId, assetId });
    if (!view.ok) return this.browser(card, number, 'unavailable', false);
    const auditPending = await this.auditPending(this.prisma, view.relation === 'verified' ? view.receipt : null);
    return this.browser(
      card,
      number,
      view.relation,
      view.relation === 'verified' && view.primary,
      null,
      auditPending,
    );
  }

  async confirm(
    actor: AuthedUser,
    companyId: string,
    assetId: string,
    input: ConfirmEquipmentIdentityInput,
  ): Promise<ConfirmEquipmentIdentityResult> {
    this.assertStaff(actor);
    if (!UUID.test(actor.id)) throw new ForbiddenException();
    await this.assertCan(actor, 'asset.write', companyId);
    if (input.acknowledged !== true) {
      throw fail(400, 'equipment_not_acknowledged', 'Сверьте номер, модель и серийный номер с устройством.');
    }
    let persisted: PersistedAuditEntry | null = null;
    let result: ConfirmEquipmentIdentityResult;
    try {
      const outcome = await this.prisma.$transaction(
        async (tx) => {
          // The parent asset row is locked for the checks, the bounded
          // registry calls and the audit projection. Interactive asset
          // edits take the same lock; this does not add it to writers
          // that never touch the parent row.
          await tx.$queryRaw`SELECT id FROM assets WHERE id = ${assetId}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
          const card = await this.load(tx, companyId, assetId);
          if (this.notApplicable(card)) throw fail(409, 'equipment_not_applicable', NOT_APPLICABLE);
          const unusable = this.unusableNumber(card);
          if (unusable) {
            throw fail(
              400,
              unusable.codeError === 'empty' ? 'equipment_number_missing' : 'equipment_number_invalid',
              unusable.codeError === 'empty' ? NUMBER_MISSING : NUMBER_INVALID,
            );
          }
          const requestedAt = new Date(input.updatedAt);
          if (requestedAt.getTime() !== card.updatedAt.getTime()) {
            throw fail(409, 'asset_changed', CHANGED);
          }
          const number = this.requireCode(card);
          const target: RegistryTarget = { code: number, companyId, assetId };
          // A later edit of inventory_no must not reserve a second primary.
          // The published code stays where it was confirmed.
          const published = await this.publishedPrimary(companyId, assetId);
          if (published === 'down') throw fail(503, 'equipment_uncertain', UNCERTAIN);
          if (published && published !== number) throw fail(409, 'equipment_conflict', CONFLICT);
          const view = await this.registry.status(target);
          if (!view.ok) throw fail(503, 'equipment_uncertain', UNCERTAIN);
          if (view.relation === 'conflict') throw fail(409, 'equipment_conflict', CONFLICT);
          if (view.relation === 'verified') {
            return {
              persisted: await this.project(tx, view.receipt, companyId, assetId),
              result: {
                state: 'verified' as const,
                printReady: view.primary,
                updatedAt: card.updatedAt.toISOString(),
                replayed: true,
              },
            };
          }
          if (view.relation === 'missing') {
            const reserved = await this.registry.reserve(target);
            if (!reserved.ok && reserved.kind === 'invalid') {
              throw fail(400, 'equipment_number_invalid', NUMBER_INVALID);
            }
            if (!reserved.ok && reserved.kind !== 'conflict') {
              throw fail(503, 'equipment_uncertain', UNCERTAIN);
            }
          }
          const confirmed = await this.registry.confirm(target, actor.id);
          if (!confirmed.ok) {
            if (confirmed.kind === 'conflict') throw fail(409, 'equipment_conflict', CONFLICT);
            throw fail(503, 'equipment_uncertain', UNCERTAIN);
          }
          return {
            persisted: await this.project(tx, confirmed.receipt, companyId, assetId),
            result: {
              state: 'verified' as const,
              printReady: confirmed.primary,
              updatedAt: card.updatedAt.toISOString(),
              replayed: !confirmed.changed,
            },
          };
        },
        { maxWait: 2_000, timeout: 12_000 },
      );
      persisted = outcome.persisted;
      result = outcome.result;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.warn(describeError(error));
      throw fail(503, 'equipment_uncertain', UNCERTAIN);
    }
    if (persisted) this.audit.dispatch(persisted);
    return result;
  }

  /** Staff session only. A client user has asset.read and must not see these fields here. */
  private assertStaff(actor: AuthedUser): void {
    if (isProgrammatic(actor) || actor.role === 'CLIENT_USER') throw new ForbiddenException();
  }

  /**
   * Primary code the registry already publishes for this asset.
   * `null` means there is no verified primary. `down` means the lookup failed.
   */
  private async publishedPrimary(companyId: string, assetId: string): Promise<string | null | 'down'> {
    const found = await this.registry.byTarget(companyId, assetId);
    if (!found.ok) return 'down';
    return found.code;
  }

  private async assertCan(actor: AuthedUser, action: Action, companyId: string): Promise<void> {
    const decision = await this.permissions.can(actor, action, { companyId });
    if (!decision.allowed) {
      throw new ForbiddenException('You cannot perform this action for this company.');
    }
  }

  private notApplicable(card: Card): boolean {
    return card.archivedAt !== null || !card.inventoryNoActive;
  }

  /** Empty or illegal numbers are a card problem. The registry is not asked. */
  private unusableNumber(card: Card): EquipmentIdentity | null {
    if (!card.inventoryNo) return this.browser(card, null, 'missing', false, 'empty');
    if (!normalizeEquipmentCode(card.inventoryNo)) return this.browser(card, null, 'missing', false, 'invalid');
    return null;
  }

  private requireCode(card: Card): string {
    if (!card.inventoryNo) throw fail(400, 'equipment_number_missing', NUMBER_MISSING);
    const number = normalizeEquipmentCode(card.inventoryNo);
    if (!number) throw fail(400, 'equipment_number_invalid', NUMBER_INVALID);
    return number;
  }

  private browser(
    card: Card,
    code: string | null,
    state: EquipmentIdentity['state'],
    printReady: boolean,
    codeError: EquipmentIdentity['codeError'] = null,
    auditPending = false,
  ): EquipmentIdentity {
    return {
      state,
      code,
      codeError,
      printReady,
      auditPending,
      updatedAt: card.updatedAt.toISOString(),
      model: card.model,
      serial: card.serial,
    };
  }

  /**
   * True only when this verified pair has a receipt and AuditLog has no row
   * for that event yet. Reading the flag does not insert the row.
   */
  private async auditPending(
    db: PrismaService | Prisma.TransactionClient,
    receipt: RegistryReceipt | null,
  ): Promise<boolean> {
    if (!receipt) return false;
    const existing = await db.auditLog.findUnique({ where: { id: receipt.id }, select: { id: true } });
    return !existing;
  }

  private async load(db: PrismaService | Prisma.TransactionClient, companyId: string, assetId: string): Promise<Card> {
    const asset = await db.asset.findFirst({
      where: { id: assetId, companyId },
      select: {
        id: true,
        companyId: true,
        archivedAt: true,
        updatedAt: true,
        assetLayoutId: true,
        assetLayout: {
          select: { fields: { select: { slug: true, archivedAt: true } } },
        },
      },
    });
    if (!asset || asset.companyId !== companyId) throw new NotFoundException();
    const values = await db.assetFieldValue.findMany({
      where: {
        assetId,
        companyId,
        assetField: { archivedAt: null, assetLayoutId: asset.assetLayoutId },
      },
      select: { value: true, assetField: { select: { slug: true } } },
    });
    const text = (slug: string) =>
      fieldText(values.find((entry) => entry.assetField.slug === slug)?.value);
    return {
      id: asset.id,
      companyId: asset.companyId,
      archivedAt: asset.archivedAt,
      updatedAt: asset.updatedAt,
      inventoryNoActive: hasActiveInventoryNoField(asset.assetLayout.fields),
      inventoryNo: text('inventory_no'),
      model: text('model'),
      serial: text('serial'),
    };
  }

  /**
   * Insert the registry receipt into AuditLog once, under the caller's
   * transaction. The actor is the user stored on the receipt, never the
   * user who happens to retry. A legacy verified identity has no receipt
   * and writes nothing.
   */
  private async project(
    tx: Prisma.TransactionClient,
    receipt: RegistryReceipt | null,
    companyId: string,
    assetId: string,
  ): Promise<PersistedAuditEntry | null> {
    if (!receipt) return null;
    if (receipt.companyId !== companyId || receipt.assetId !== assetId) {
      throw fail(409, 'equipment_conflict', CONFLICT);
    }
    const existing = await tx.auditLog.findUnique({ where: { id: receipt.id }, select: { id: true } });
    if (existing) return null;
    let actorId = receipt.actorKind === 'user' ? receipt.actorUserId : null;
    if (actorId) {
      const user = await tx.user.findUnique({ where: { id: actorId }, select: { id: true } });
      if (!user) actorId = null;
    }
    return this.audit.logWithClient(tx, {
      id: receipt.id,
      actorId,
      action: AUDIT_ACTIONS.asset.equipmentConfirm,
      entityType: 'Asset',
      entityId: assetId,
      companyId,
      ip: null,
      userAgent: null,
      after: {
        code: receipt.code,
        state: 'verified',
        confirmedAt: receipt.confirmedAt,
        ...(actorId || !receipt.actorUserId ? {} : { receiptActorId: receipt.actorUserId }),
      },
    });
  }
}
