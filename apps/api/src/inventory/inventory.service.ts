import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { InventoryRound as Row, Prisma } from '@prisma/client';
import {
  inventorySnapshot,
  parseActScanValue,
  type InventoryHome,
  type InventoryRound,
  type InventoryScan,
  type InventorySummary,
} from '@weavestream/shared';
import { referenceId } from '../assets/movement-rules.js';
import { AuditLogService, type PersistedAuditEntry } from '../audit/audit.service.js';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { isProgrammatic, type AuthedUser } from '../common/current-user.decorator.js';
import type { RequestMeta } from '../common/request-meta.js';
import { EquipmentRegistryClient } from '../equipment-registry/equipment-registry.client.js';
import { isUniqueConstraintError } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PermissionService } from '../rbac/permission.service.js';

type Tx = Prisma.TransactionClient;
type Scope = { companyId: string; operatorId: string };
const unavailable = 'Оборудование не найдено в этой компании.';
const incomplete = 'Состав не удалось сверить полностью. Проверьте ссылки и повторите.';
const stale = 'Обход изменился. Обновите страницу для сверки.';
const summaryFields = {
  id: true,
  locationName: true,
  startedAt: true,
  finishedAt: true,
  version: true,
} as const;
function summary(row: Pick<Row, keyof InventorySummary>): InventorySummary {
  return {
    id: row.id,
    locationName: row.locationName,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    version: row.version,
  };
}
function view(row: Row): InventoryRound {
  return { ...summary(row), ...inventorySnapshot.parse(row.snapshot) };
}

function single(value: unknown) {
  if (value == null || (Array.isArray(value) && value.length === 0)) return null;
  const id = referenceId(value);
  if (!id || (Array.isArray(value) && value.length !== 1)) throw new ConflictException(incomplete);
  return id.toLowerCase();
}

async function directory(tx: Tx, companyId: string, ids?: string[]) {
  const rows = await tx.asset.findMany({
    where: {
      companyId,
      ...(ids ? { id: { in: ids } } : {}),
      archivedAt: null,
      assetLayout: { slug: { in: ['location', 'employee'] }, archivedAt: null },
    },
    select: { id: true, name: true, assetLayout: { select: { slug: true } } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  const options = (slug: string) =>
    rows.filter((r) => r.assetLayout.slug === slug).map(({ id, name }) => ({ id, name }));
  return { locations: options('location'), employees: options('employee') };
}
function required<T>(value: T | undefined): T {
  if (!value) throw new ConflictException(incomplete);
  return value;
}

function equipment(companyId: string) {
  return {
    companyId,
    archivedAt: null,
    assetLayout: {
      archivedAt: null,
      fields: { some: { slug: 'inventory_no', archivedAt: null } },
    },
  };
}

// No UI page limit. Count and materialize under the same repeatable-read snapshot.
// Filter scalar and legacy array references identically, including UUID case.
async function devices(
  tx: Tx,
  companyId: string,
  refs: Pick<InventoryHome, 'locations' | 'employees'>,
  filter: { locationId: string } | { assetId: string },
) {
  const expected = 'locationId' in filter;
  const where = { ...equipment(companyId), ...(!expected ? { id: filter.assetId } : {}) };
  const count = await tx.asset.count({ where });
  const rows = await tx.asset.findMany({
    where,
    orderBy: { id: 'asc' },
    select: {
      id: true,
      name: true,
      assetLayoutId: true,
      assetLayout: { select: { slug: true } },
      fieldValues: {
        where: {
          companyId,
          assetField: {
            archivedAt: null,
            slug: { in: ['location', 'employee', 'responsible', 'inventory_no'] },
          },
        },
        select: {
          value: true,
          assetField: { select: { slug: true, assetLayoutId: true, fieldType: true } },
        },
      },
    },
  });
  if (rows.length !== count) throw new ConflictException(incomplete);
  const locations = new Map(refs.locations.map((r) => [r.id, r]));
  const employees = new Map(refs.employees.map((r) => [r.id, r]));
  return rows.flatMap((row) => {
    const field = (slug: string) =>
      row.fieldValues.find(
        (f) => f.assetField.slug === slug && f.assetField.assetLayoutId === row.assetLayoutId,
      );
    const ref = (slug: string) => {
      const f = field(slug);
      if (f && f.assetField.fieldType !== 'ASSET_REFERENCE')
        throw new ConflictException(incomplete);
      return single(f?.value);
    };
    const loc = ref('location');
    if (expected && loc !== filter.locationId) return [];
    const emp = ref(row.assetLayout.slug === 'server' ? 'responsible' : 'employee');
    const number = field('inventory_no')?.value;
    return [
      {
        id: row.id,
        name: row.name,
        number: typeof number === 'string' ? number : null,
        expected,
        location: loc ? required(locations.get(loc)) : null,
        employee: emp ? required(employees.get(emp)) : null,
        observed: null,
      },
    ];
  });
}

@Injectable()
export class InventoryService {
  constructor(
    private prisma: PrismaService,
    private permissions: PermissionService,
    private registry: EquipmentRegistryClient,
    private audit: AuditLogService,
  ) {}
  private async scope(actor: AuthedUser, companyId: string) {
    if (
      isProgrammatic(actor) ||
      !['SUPER_ADMIN', 'OPERATOR'].includes(actor.role) ||
      !(await this.permissions.can(actor, 'asset.write', { companyId })).allowed
    )
      throw new ForbiddenException();
    return { companyId, operatorId: actor.id };
  }
  async home(actor: AuthedUser, companyId: string): Promise<InventoryHome> {
    const where = await this.scope(actor, companyId);
    const rounds = await this.prisma.inventoryRound.findMany({
      where,
      select: summaryFields,
      orderBy: { startedAt: 'desc' },
    });
    return { ...(await directory(this.prisma, companyId)), rounds: rounds.map(summary) };
  }
  private async load(tx: Tx, scope: Scope, id: string) {
    const row = await tx.inventoryRound.findFirst({ where: { ...scope, id } });
    if (!row) throw new NotFoundException();
    return row;
  }
  async get(actor: AuthedUser, companyId: string, id: string) {
    return view(await this.load(this.prisma, await this.scope(actor, companyId), id));
  }
  private async write(
    scope: Scope,
    meta: RequestMeta,
    operation: keyof typeof AUDIT_ACTIONS.inventory,
    work: (tx: Tx) => Promise<{ row: Row; duplicate?: boolean; assetId?: string }>,
  ) {
    let audit: PersistedAuditEntry | null = null;
    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          const { row, duplicate = false, assetId } = await work(tx);
          const round = view(row);
          if (!duplicate)
            audit = await this.audit.logWithClient(tx, {
              actorId: scope.operatorId,
              companyId: scope.companyId,
              action: AUDIT_ACTIONS.inventory[operation],
              entityType: 'InventoryRound',
              entityId: row.id,
              ...meta,
              after: { version: row.version, ...(assetId ? { assetId } : {}) },
            });
          return { round, duplicate };
        },
        { isolationLevel: 'RepeatableRead', timeout: 30000 },
      );
      if (audit) this.audit.dispatch(audit);
      return result;
    } catch (error) {
      if (
        isUniqueConstraintError(error) ||
        (error instanceof Error && 'code' in error && error.code === 'P2034')
      )
        throw new ConflictException(stale);
      throw error;
    }
  }
  async start(actor: AuthedUser, companyId: string, locationId: string, meta: RequestMeta) {
    const scope = await this.scope(actor, companyId);
    return this.write(scope, meta, 'start', async (tx) => {
      const refs = await directory(tx, companyId);
      const location = required(refs.locations.find((r) => r.id === locationId));
      const items = await devices(tx, companyId, refs, { locationId });
      const row = await tx.inventoryRound.create({
        data: { ...scope, locationName: location.name, snapshot: { location, items } },
      });
      return { row };
    });
  }
  async scan(
    actor: AuthedUser,
    companyId: string,
    id: string,
    input: InventoryScan,
    meta: RequestMeta,
  ) {
    const scope = await this.scope(actor, companyId);
    const session = await this.prisma.inventoryRound.findFirst({
      where: { ...scope, id },
      select: { finishedAt: true },
    });
    if (!session) throw new NotFoundException();
    if (session.finishedAt) throw new ConflictException(stale);
    const base = process.env.EQUIPMENT_ID_BASE_URL;
    const code = parseActScanValue(
      input.value,
      base && URL.canParse(base) ? new URL(base).origin : null,
    );
    if (!code) throw new BadRequestException(unavailable);
    const target = await this.registry.resolve(code);
    if (!target.ok)
      throw new ServiceUnavailableException('Реестр недоступен. Повторите сканирование.');
    if (target.kind !== 'target' || target.companyId !== companyId)
      throw new BadRequestException(unavailable);
    const assetId = target.assetId;
    return this.write(scope, meta, 'scan', async (tx) => {
      const row = await this.load(tx, scope, id);
      if (row.finishedAt) throw new ConflictException(stale);
      const snapshot = inventorySnapshot.parse(row.snapshot);
      const item = snapshot.items.find((r) => r.id === assetId);
      // Preserve the original baseline even when the device has moved since start.
      if (item) {
        const active = await tx.asset.findFirst({
          where: { ...equipment(companyId), id: assetId },
          select: { id: true },
        });
        if (!active) throw new BadRequestException(unavailable);
        if (item.observed) return { row, duplicate: true };
      }
      const refs = await directory(
        tx,
        companyId,
        item ? [input.locationId, ...(input.employeeId ? [input.employeeId] : [])] : undefined,
      );
      const observed = {
        location: required(refs.locations.find((r) => r.id === input.locationId)),
        employee:
          input.employeeId === null
            ? null
            : required(refs.employees.find((r) => r.id === input.employeeId)),
        at: new Date().toISOString(),
      };
      if (item) item.observed = observed;
      else {
        const [current] = await devices(tx, companyId, refs, { assetId });
        if (!current) throw new BadRequestException(unavailable);
        snapshot.items.push({ ...current, observed });
      }
      const saved = await tx.inventoryRound.updateMany({
        where: { ...scope, id, version: row.version, finishedAt: null },
        data: { snapshot, version: { increment: 1 } },
      });
      if (!saved.count) throw new ConflictException(stale);
      return { row: { ...row, snapshot, version: row.version + 1 }, assetId };
    });
  }
  async finish(
    actor: AuthedUser,
    companyId: string,
    id: string,
    version: number,
    meta: RequestMeta,
  ) {
    const scope = await this.scope(actor, companyId);
    return this.write(scope, meta, 'finish', async (tx) => {
      const finishedAt = new Date();
      const saved = await tx.inventoryRound.updateMany({
        where: { ...scope, id, version, finishedAt: null },
        data: { finishedAt, version: { increment: 1 } },
      });
      if (!saved.count) throw new ConflictException(stale);
      return { row: await this.load(tx, scope, id) };
    });
  }
}
