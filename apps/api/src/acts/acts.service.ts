import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ACT_EQUIPMENT_FIELD_SLUGS,
  ACT_EQUIPMENT_SLUGS,
  ACT_PARTY_SLUG,
  type ActEquipmentHit,
  type ActEquipmentPage,
  type ActEquipmentQuery,
  type ActSummary,
  type ActView,
  type CreateActInput,
  type UpdateActInput,
} from '@weavestream/shared';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditLogService, type PersistedAuditEntry } from '../audit/audit.service.js';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { PermissionService } from '../rbac/permission.service.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import type { RequestMeta } from '../common/request-meta.js';
import { AssetsService } from '../assets/assets.service.js';
import { lockAndSnapshotAsset } from '../assets/asset-versions.js';
import { actorCanPostMovement } from '../assets/movement-access.js';
import { MovementPostingService } from '../assets/movement-posting.service.js';
import { MOVEMENT_LAYOUT_SLUG } from '../assets/movement-rules.js';
import { isUniqueConstraintError } from '../prisma/prisma-errors.js';
import { escapeLikePattern } from '../common/like-pattern.js';

const EQUIPMENT = new Set<string>(ACT_EQUIPMENT_SLUGS);

const HEADER_SLUG = {
  organizationId: ACT_PARTY_SLUG.organization,
  previousUserId: ACT_PARTY_SLUG.previousUser,
  nextUserId: ACT_PARTY_SLUG.nextUser,
  originId: ACT_PARTY_SLUG.origin,
  destinationId: ACT_PARTY_SLUG.destination,
} as const;

type HeaderKey = keyof typeof HEADER_SLUG;

type Tx = Prisma.TransactionClient;

type AssetRow = {
  id: string;
  name: string;
  archivedAt: Date | null;
  slug: string;
  layoutName: string;
};

@Injectable()
export class ActsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly permissions: PermissionService,
    private readonly assets: AssetsService,
    private readonly movements: MovementPostingService,
  ) {}

  async list(actor: AuthedUser, companyId: string): Promise<ActSummary[]> {
    await this.assertWrite(actor, companyId);
    const rows = await this.prisma.act.findMany({
      where: { companyId },
      orderBy: [{ eventAt: 'desc' }, { number: 'asc' }],
      include: { _count: { select: { items: true } } },
    });
    const names = await this.namesFor(
      this.prisma,
      companyId,
      rows.flatMap((row) => headerIds(row)),
    );
    const posterNames = await this.userNames(
      this.prisma,
      rows.flatMap((row) => (row.postedById ? [row.postedById] : [])),
    );
    return rows.map((row) => ({
      ...this.headerOf(row, names, posterNames),
      itemCount: row._count.items,
    }));
  }

  async get(actor: AuthedUser, companyId: string, id: string): Promise<ActView> {
    await this.assertWrite(actor, companyId);
    const view = await this.load(this.prisma, companyId, id);
    if (!view) throw new NotFoundException();
    return view;
  }

  async create(
    actor: AuthedUser,
    companyId: string,
    dto: CreateActInput,
    meta: RequestMeta,
  ): Promise<ActView> {
    await this.assertWrite(actor, companyId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const assetIds = uniqueIds([
          ...dto.items.map((item) => item.assetId),
          ...headerIds(dto),
        ]);
        await this.lockAssets(tx, companyId, assetIds);
        await this.assertHeader(tx, companyId, dto);
        const versions = await this.snapshotLines(tx, companyId, dto.items, new Map());
        const created = await tx.act.create({
          data: {
            companyId,
            number: dto.number,
            eventAt: new Date(dto.eventAt),
            kind: dto.kind,
            organizationId: dto.organizationId,
            previousUserId: dto.previousUserId,
            nextUserId: dto.nextUserId,
            originId: dto.originId,
            destinationId: dto.destinationId,
            authorId: actor.id,
            version: 1,
            status: 'draft',
          },
        });
        await this.replaceItems(tx, companyId, created.id, versions);
        await this.audit.logWithClient(tx, {
          actorId: actor.id,
          action: AUDIT_ACTIONS.act.create,
          entityType: 'Act',
          entityId: created.id,
          companyId,
          ip: meta.ip,
          userAgent: meta.userAgent,
          after: { kind: dto.kind, itemCount: dto.items.length, status: 'draft' },
        });
        return (await this.load(tx, companyId, created.id))!;
      });
    } catch (error) {
      this.rethrowUnique(error);
    }
  }

  async update(
    actor: AuthedUser,
    companyId: string,
    id: string,
    dto: UpdateActInput,
    meta: RequestMeta,
  ): Promise<ActView> {
    await this.assertWrite(actor, companyId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string; version: number; status: string }>>`
          SELECT id, version, status::text AS status
          FROM acts
          WHERE id = CAST(${id} AS uuid) AND company_id = CAST(${companyId} AS uuid)
          FOR UPDATE
        `;
        const row = locked[0];
        if (!row) throw new NotFoundException();
        if (row.status !== 'draft') {
          throw new ConflictException({
            error: 'ActImmutable',
            message: 'A posted act cannot be changed.',
          });
        }
        if (row.version !== dto.version) {
          throw new ConflictException({
            error: 'VersionConflict',
            message: 'The act was updated by someone else.',
          });
        }

        const existing = await tx.actItem.findMany({
          where: { actId: id, companyId },
          orderBy: { position: 'asc' },
        });
        const kept = new Map(existing.map((item) => [item.assetId, item.expectedVersion]));
        const nextItems =
          dto.items ??
          existing.map((item) => ({ assetId: item.assetId, position: item.position }));
        const header = {
          organizationId: pick(dto, 'organizationId'),
          previousUserId: pick(dto, 'previousUserId'),
          nextUserId: pick(dto, 'nextUserId'),
          originId: pick(dto, 'originId'),
          destinationId: pick(dto, 'destinationId'),
        };
        const current = await tx.act.findFirst({
          where: { id, companyId },
          select: {
            organizationId: true,
            previousUserId: true,
            nextUserId: true,
            originId: true,
            destinationId: true,
          },
        });
        const mergedHeader = {
          organizationId: header.organizationId === undefined ? current?.organizationId ?? null : header.organizationId,
          previousUserId: header.previousUserId === undefined ? current?.previousUserId ?? null : header.previousUserId,
          nextUserId: header.nextUserId === undefined ? current?.nextUserId ?? null : header.nextUserId,
          originId: header.originId === undefined ? current?.originId ?? null : header.originId,
          destinationId: header.destinationId === undefined ? current?.destinationId ?? null : header.destinationId,
        };
        const assetIds = uniqueIds([
          ...nextItems.map((item) => item.assetId),
          ...headerIds(mergedHeader),
        ]);
        await this.lockAssets(tx, companyId, assetIds);
        await this.assertHeader(tx, companyId, mergedHeader);
        const nextAssetIds = new Set(nextItems.map((item) => item.assetId));
        if (existing.some((item) => item.movementId && !nextAssetIds.has(item.assetId))) {
          throw new ConflictException({
            error: 'ActLinkFixed',
            message: 'A line that is the basis of a movement cannot be removed.',
          });
        }
        const versions = await this.snapshotLines(tx, companyId, nextItems, kept);
        await tx.act.updateMany({
          where: { id, companyId },
          data: {
            ...(dto.number !== undefined ? { number: dto.number } : {}),
            ...(dto.eventAt !== undefined ? { eventAt: new Date(dto.eventAt) } : {}),
            ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
            organizationId: mergedHeader.organizationId,
            previousUserId: mergedHeader.previousUserId,
            nextUserId: mergedHeader.nextUserId,
            originId: mergedHeader.originId,
            destinationId: mergedHeader.destinationId,
            version: { increment: 1 },
          },
        });
        await this.replaceItems(
          tx,
          companyId,
          id,
          versions,
          new Map(existing.map((item) => [item.assetId, item.movementId])),
        );
        await this.audit.logWithClient(tx, {
          actorId: actor.id,
          action: AUDIT_ACTIONS.act.update,
          entityType: 'Act',
          entityId: id,
          companyId,
          ip: meta.ip,
          userAgent: meta.userAgent,
          after: { itemCount: nextItems.length, status: 'draft' },
        });
        return (await this.load(tx, companyId, id))!;
      });
    } catch (error) {
      this.rethrowUnique(error);
    }
  }

  /**
   * Post every line in one transaction: lock the act, then the equipment
   * rows in id order, create one already-applied movement per line, and
   * mark the act posted. A repeat returns the same movements and writes
   * nothing new. Any refusal rolls the whole transaction back.
   */
  async post(actor: AuthedUser, companyId: string, id: string, meta: RequestMeta): Promise<ActView> {
    if (!(await actorCanPostMovement(this.prisma, actor, companyId))) {
      throw new ForbiddenException(
        'Posting a movement requires company.manage and asset.write in this company.',
      );
    }

    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status::text AS status
        FROM acts
        WHERE id = CAST(${id} AS uuid) AND company_id = CAST(${companyId} AS uuid)
        FOR UPDATE
      `;
      const row = locked[0];
      if (!row) throw new NotFoundException();
      if (row.status === 'posted') return { audits: [] as PersistedAuditEntry[] };
      if (row.status !== 'draft') {
        throw new ConflictException('A cancelled act cannot be posted. The draft was not changed.');
      }

      const act = await tx.act.findFirst({
        where: { id, companyId },
        include: { items: { orderBy: { position: 'asc' } } },
      });
      if (!act) throw new NotFoundException();
      if (act.items.length === 0) {
        throw new BadRequestException('An act needs at least one line. The draft was not changed.');
      }

      const deviceIds = [...new Set(act.items.map((item) => item.assetId))].sort();
      for (const deviceId of deviceIds) {
        if (!(await lockAndSnapshotAsset(tx, companyId, deviceId))) throw new NotFoundException();
      }

      const layout = await tx.assetLayout.findFirst({
        where: { slug: MOVEMENT_LAYOUT_SLUG, archivedAt: null },
        select: { id: true },
      });
      if (!layout) {
        throw new BadRequestException('The movement journal is not available. The draft was not changed.');
      }

      const audits: PersistedAuditEntry[] = [];
      for (const item of act.items) {
        const equipment = await tx.asset.findFirst({
          where: { id: item.assetId, companyId },
          select: { id: true, assetLayout: { select: { slug: true } } },
        });
        if (!equipment) {
          throw new BadRequestException(
            'A line names equipment that is not in this company. The draft was not changed.',
          );
        }
        const version = await tx.assetVersion.aggregate({
          where: { assetId: item.assetId, companyId },
          _max: { version: true },
        });
        const current = version._max.version ?? 0;
        if (item.expectedVersion !== current) {
          throw new ConflictException(
            'The equipment changed since this draft was saved. The draft was not changed.',
          );
        }

        const title = `Act ${act.number} / ${item.position}`;
        const fieldValues: Record<string, unknown> = {
          title,
          event_at: act.eventAt.toISOString(),
          kind: act.kind,
          [equipment.assetLayout.slug]: item.assetId,
          act: act.number,
          basis: `line ${item.position}`,
        };
        if (act.previousUserId) fieldValues.previous_user = act.previousUserId;
        if (act.nextUserId) fieldValues.next_user = act.nextUserId;
        if (act.originId) fieldValues.origin = act.originId;
        if (act.destinationId) fieldValues.destination = act.destinationId;

        const created = await this.assets.createInTransaction(
          tx,
          actor,
          companyId,
          { assetLayoutId: layout.id, name: title, fieldValues },
          meta,
        );
        audits.push(created.audit);
        const posted = await this.movements.postDraftInTransaction(
          tx,
          actor,
          companyId,
          created.asset.id,
          meta,
          item.id,
        );
        audits.push(...posted.audits);
      }

      const marked = await tx.act.updateMany({
        where: { id, companyId, status: 'draft' },
        data: {
          status: 'posted',
          postedById: actor.id,
          postedAt: new Date(),
          version: { increment: 1 },
        },
      });
      if (marked.count !== 1) {
        throw new ConflictException('The act changed during posting. Nothing was saved.');
      }
      audits.push(
        await this.audit.logWithClient(tx, {
          actorId: actor.id,
          action: AUDIT_ACTIONS.act.post,
          entityType: 'Act',
          entityId: id,
          companyId,
          ip: meta.ip,
          userAgent: meta.userAgent,
          before: { status: 'draft' },
          after: { status: 'posted', itemCount: act.items.length },
        }),
      );
      return { audits };
    });

    for (const entry of outcome.audits) this.audit.dispatch(entry);
    const view = await this.load(this.prisma, companyId, id);
    if (!view) throw new NotFoundException();
    return view;
  }

  /**
   * Active equipment of the six act types in this company. One search matches
   * the name, inventory number, model, or serial. Pages stay on the server:
   * the caller does not drop rows after the first 50.
   */
  async searchEquipment(
    actor: AuthedUser,
    companyId: string,
    query: ActEquipmentQuery,
  ): Promise<ActEquipmentPage> {
    await this.assertWrite(actor, companyId);
    const slugs = query.type ? [query.type] : [...ACT_EQUIPMENT_SLUGS];
    const term = query.q ? query.q : undefined;
    const pattern = term ? `%${escapeLikePattern(term)}%` : null;
    let cursorName: string | null = null;
    if (query.cursor) {
      const cursor = await this.prisma.asset.findFirst({
        where: { id: query.cursor, companyId },
        select: { id: true, name: true },
      });
      if (!cursor) {
        throw new BadRequestException('That page cursor is not in this company.');
      }
      cursorName = cursor.name;
    }

    const textMatch = pattern
      ? Prisma.sql`
          AND (
            a.name ILIKE ${pattern} ESCAPE '\\'
            OR EXISTS (
              SELECT 1
              FROM asset_field_values v
              INNER JOIN asset_fields f ON f.id = v.asset_field_id
              WHERE v.asset_id = a.id
                AND v.company_id = a.company_id
                AND f.archived_at IS NULL
                AND f.slug IN (${Prisma.join([...ACT_EQUIPMENT_FIELD_SLUGS])})
                AND COALESCE(v.value #>> '{}', '') ILIKE ${pattern} ESCAPE '\\'
            )
          )`
      : Prisma.empty;
    const afterCursor = cursorName
      ? Prisma.sql`AND (a.name, a.id) > (${cursorName}, CAST(${query.cursor!} AS uuid))`
      : Prisma.empty;
    const matched = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT a.id
      FROM assets a
      INNER JOIN asset_layouts l ON l.id = a.asset_layout_id
      WHERE a.company_id = CAST(${companyId} AS uuid)
        AND a.archived_at IS NULL
        AND l.archived_at IS NULL
        AND l.slug IN (${Prisma.join(slugs)})
        ${textMatch}
        ${afterCursor}
      ORDER BY a.name ASC, a.id ASC
      LIMIT ${query.limit + 1}
    `);

    const hasMore = matched.length > query.limit;
    const pageIds = (hasMore ? matched.slice(0, query.limit) : matched).map((row) => row.id);
    if (pageIds.length === 0) return { items: [], nextCursor: null };

    const rows = await this.prisma.asset.findMany({
      where: { companyId, id: { in: pageIds } },
      select: {
        id: true,
        name: true,
        assetLayout: { select: { slug: true, name: true } },
        fieldValues: {
          where: {
            assetField: { slug: { in: [...ACT_EQUIPMENT_FIELD_SLUGS] }, archivedAt: null },
          },
          select: { value: true, assetField: { select: { slug: true } } },
        },
      },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items = pageIds.flatMap((id) => {
      const row = byId.get(id);
      if (!row || !isEquipmentSlug(row.assetLayout.slug)) return [];
      const fields = fieldsOf(row.fieldValues);
      return [{
        id: row.id,
        name: row.name,
        layoutSlug: row.assetLayout.slug,
        layoutName: row.assetLayout.name,
        inventoryNo: fields.inventory_no,
        model: fields.model,
        serial: fields.serial,
        matchedOn: matchField(term, row.name, fields),
      } satisfies ActEquipmentHit];
    });
    return {
      items,
      nextCursor: hasMore ? pageIds[pageIds.length - 1]! : null,
    };
  }

  private async assertWrite(actor: AuthedUser, companyId: string): Promise<void> {
    const decision = await this.permissions.can(actor, 'asset.write', { companyId });
    if (!decision.allowed) {
      throw new ForbiddenException('You cannot view acts in this company.');
    }
  }

  private async lockAssets(tx: Tx, companyId: string, ids: string[]): Promise<void> {
    for (const assetId of [...ids].sort()) {
      await tx.$queryRaw`
        SELECT id FROM assets
        WHERE id = CAST(${assetId} AS uuid) AND company_id = CAST(${companyId} AS uuid)
        FOR UPDATE
      `;
    }
  }

  private async assertHeader(
    tx: Tx,
    companyId: string,
    header: Partial<Record<HeaderKey, string | null>>,
  ): Promise<void> {
    const wanted = (Object.keys(HEADER_SLUG) as HeaderKey[])
      .map((key) => ({ key, id: header[key] }))
      .filter((entry): entry is { key: HeaderKey; id: string } => typeof entry.id === 'string');
    if (wanted.length === 0) return;
    const rows = await this.loadAssets(tx, companyId, wanted.map((entry) => entry.id));
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const entry of wanted) {
      const row = byId.get(entry.id);
      if (!row) {
        throw new BadRequestException('A referenced record is outside this company.');
      }
      if (row.archivedAt) {
        throw new BadRequestException('An archived record cannot be used on an act.');
      }
      if (row.slug !== HEADER_SLUG[entry.key]) {
        throw new BadRequestException('A referenced record has the wrong type.');
      }
    }
  }

  /**
   * Lines already on the act keep the version captured when they were added.
   * A newer asset version refuses the save. A newly added line stores the
   * version read under the row lock.
   */
  private async snapshotLines(
    tx: Tx,
    companyId: string,
    items: Array<{ assetId: string; position: number }>,
    kept: Map<string, number>,
  ): Promise<Array<{ assetId: string; position: number; expectedVersion: number }>> {
    const ids = items.map((item) => item.assetId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('The same equipment cannot appear twice in one act.');
    }
    const positions = items.map((item) => item.position).sort((a, b) => a - b);
    for (let i = 0; i < positions.length; i += 1) {
      if (positions[i] !== i + 1) {
        throw new BadRequestException('Positions must be 1 through the number of lines.');
      }
    }
    if (ids.length === 0) return [];
    const rows = await this.loadAssets(tx, companyId, ids);
    if (rows.length !== ids.length) {
      throw new BadRequestException('A referenced record is outside this company.');
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    const current = await this.currentVersions(tx, companyId, ids);
    return items.map((item) => {
      const row = byId.get(item.assetId)!;
      if (row.archivedAt) {
        throw new BadRequestException('Archived equipment cannot be on an act.');
      }
      if (!EQUIPMENT.has(row.slug)) {
        throw new BadRequestException('An act line must be equipment.');
      }
      const live = current.get(item.assetId) ?? 0;
      const expected = kept.has(item.assetId) ? kept.get(item.assetId)! : live;
      if (expected !== live) {
        throw new ConflictException({
          error: 'StaleAssetVersion',
          message: 'The equipment changed after it was added to the act.',
          assetId: item.assetId,
          expectedVersion: expected,
          currentVersion: live,
        });
      }
      return { assetId: item.assetId, position: item.position, expectedVersion: expected };
    });
  }

  private async replaceItems(
    tx: Tx,
    companyId: string,
    actId: string,
    items: Array<{ assetId: string; position: number; expectedVersion: number }>,
    movementIds: Map<string, string | null> = new Map(),
  ): Promise<void> {
    await tx.actItem.deleteMany({ where: { actId, companyId } });
    if (items.length === 0) return;
    await tx.actItem.createMany({
      data: items.map((item) => ({
        companyId,
        actId,
        position: item.position,
        assetId: item.assetId,
        expectedVersion: item.expectedVersion,
        movementId: movementIds.get(item.assetId) ?? null,
      })),
    });
  }

  private async currentVersions(
    tx: Tx,
    companyId: string,
    ids: string[],
  ): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.assetVersion.groupBy({
      by: ['assetId'],
      where: { companyId, assetId: { in: ids } },
      _max: { version: true },
    });
    return new Map(rows.map((row) => [row.assetId, row._max.version ?? 0]));
  }

  private async loadAssets(tx: Tx, companyId: string, ids: string[]): Promise<AssetRow[]> {
    if (ids.length === 0) return [];
    const rows = await tx.asset.findMany({
      where: { companyId, id: { in: ids } },
      select: {
        id: true,
        name: true,
        archivedAt: true,
        assetLayout: { select: { slug: true, name: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      archivedAt: row.archivedAt,
      slug: row.assetLayout.slug,
      layoutName: row.assetLayout.name,
    }));
  }

  private async namesFor(
    tx: Tx | PrismaService,
    companyId: string,
    ids: string[],
  ): Promise<Map<string, { id: string; name: string }>> {
    const unique = uniqueIds(ids);
    if (unique.length === 0) return new Map();
    const rows = await tx.asset.findMany({
      where: { companyId, id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((row) => [row.id, row]));
  }

  private async load(tx: Tx | PrismaService, companyId: string, id: string): Promise<ActView | null> {
    const row = await tx.act.findFirst({ where: { id, companyId } });
    if (!row) return null;
    const items = await tx.actItem.findMany({
      where: { actId: id, companyId },
      orderBy: { position: 'asc' },
    });
    const assets = await this.loadAssets(
      tx,
      companyId,
      uniqueIds([...items.map((item) => item.assetId), ...headerIds(row)]),
    );
    const posterNames = await this.userNames(tx, row.postedById ? [row.postedById] : []);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const ref = (assetId: string | null) => {
      if (!assetId) return null;
      const asset = byId.get(assetId);
      return asset ? { id: asset.id, name: asset.name } : { id: assetId, name: '' };
    };
    return {
      ...this.headerOf(row, new Map(
        [...byId.values()].map((asset) => [asset.id, { id: asset.id, name: asset.name }]),
      ), posterNames),
      organization: ref(row.organizationId),
      previousUser: ref(row.previousUserId),
      nextUser: ref(row.nextUserId),
      origin: ref(row.originId),
      destination: ref(row.destinationId),
      items: items.map((item) => {
        const asset = byId.get(item.assetId);
        return {
          id: item.id,
          position: item.position,
          assetId: item.assetId,
          assetName: asset?.name ?? '',
          layoutSlug: asset?.slug ?? '',
          layoutName: asset?.layoutName ?? '',
          expectedVersion: item.expectedVersion,
          movementId: item.movementId,
        };
      }),
    };
  }

  private async userNames(
    tx: Tx | PrismaService,
    ids: string[],
  ): Promise<Map<string, string>> {
    const unique = uniqueIds(ids);
    if (unique.length === 0) return new Map();
    const rows = await tx.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((user) => [user.id, user.name]));
  }

  private headerOf(
    row: {
      id: string;
      companyId: string;
      number: string;
      eventAt: Date;
      kind: string;
      authorId: string;
      version: number;
      status: 'draft' | 'posted' | 'cancelled';
      postedById: string | null;
      postedAt: Date | null;
      organizationId: string | null;
      previousUserId: string | null;
      nextUserId: string | null;
      originId: string | null;
      destinationId: string | null;
    },
    names: Map<string, { id: string; name: string }>,
    posterNames: Map<string, string> = new Map(),
  ): Omit<ActView, 'items'> {
    const ref = (id: string | null) => (id ? names.get(id) ?? { id, name: '' } : null);
    return {
      id: row.id,
      companyId: row.companyId,
      number: row.number,
      eventAt: row.eventAt.toISOString(),
      kind: row.kind as ActView['kind'],
      organization: ref(row.organizationId),
      previousUser: ref(row.previousUserId),
      nextUser: ref(row.nextUserId),
      origin: ref(row.originId),
      destination: ref(row.destinationId),
      authorId: row.authorId,
      version: row.version,
      status: row.status,
      postedById: row.postedById,
      postedByName: row.postedById ? posterNames.get(row.postedById) ?? null : null,
      postedAt: row.postedAt ? row.postedAt.toISOString() : null,
    };
  }

  private rethrowUnique(error: unknown): never {
    if (isUniqueConstraintError(error)) {
      throw new ConflictException({
        error: 'DuplicateActNumber',
        message: 'That act number is already used in this company.',
      });
    }
    throw error;
  }
}

function headerIds(row: Partial<Record<HeaderKey, string | null>>): string[] {
  return (Object.keys(HEADER_SLUG) as HeaderKey[])
    .map((key) => row[key])
    .filter((id): id is string => typeof id === 'string');
}

function uniqueIds(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
}

function pick<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function isEquipmentSlug(slug: string): slug is ActEquipmentHit['layoutSlug'] {
  return (ACT_EQUIPMENT_SLUGS as readonly string[]).includes(slug);
}

function fieldText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function fieldsOf(
  values: Array<{ value: unknown; assetField: { slug: string } }>,
): Record<(typeof ACT_EQUIPMENT_FIELD_SLUGS)[number], string | null> {
  const out = { inventory_no: null, model: null, serial: null } as Record<
    (typeof ACT_EQUIPMENT_FIELD_SLUGS)[number],
    string | null
  >;
  for (const entry of values) {
    if (entry.assetField.slug === 'inventory_no' || entry.assetField.slug === 'model' || entry.assetField.slug === 'serial') {
      out[entry.assetField.slug] = fieldText(entry.value);
    }
  }
  return out;
}

function matchField(
  q: string | undefined,
  name: string,
  fields: Record<(typeof ACT_EQUIPMENT_FIELD_SLUGS)[number], string | null>,
): ActEquipmentHit['matchedOn'] {
  if (!q) return null;
  const needle = q.toLowerCase();
  const has = (value: string | null) => value?.toLowerCase().includes(needle) ?? false;
  if (has(fields.inventory_no)) return 'inventory_no';
  if (has(fields.model)) return 'model';
  if (has(fields.serial)) return 'serial';
  if (has(name)) return 'name';
  return null;
}
