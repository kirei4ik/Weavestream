import { randomUUID } from 'node:crypto';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { PermissionService } from '../rbac/permission.service.js';
import { ActsService } from '../acts/acts.service.js';
import { AuditLogService } from '../audit/audit.service.js';
import { FieldTypesRegistry } from '../field-types/field-types.registry.js';
import { RelationsService } from '../relations/relations.service.js';
import { SearchIndexService } from '../search/search-index.service.js';
import { SearchService } from '../search/search.service.js';
import { StarsService } from '../stars/stars.service.js';
import { FULL_PASSWORD_ACCESS } from '../passwords/password-access-policy.js';
import { runWithTenantContext } from '@weavestream/shared/server';
import { TenantScopeViolationError } from '../prisma/tenant-scoped-models.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import type { AuditMeta } from './assets.service.js';
import { AssetsService } from './assets.service.js';
import { MovementPostingService } from './movement-posting.service.js';

/**
 * Posting one movement draft on real Postgres (`weavestream_mov`).
 * Opt-in: WEAVESTREAM_RUN_DB_INTEGRATION_TESTS=1 and DATABASE_URL pointed
 * at that database. Does not touch the stand database `weavestream`.
 */
const describeIfDb =
  process.env.WEAVESTREAM_RUN_DB_INTEGRATION_TESTS === '1' ? describe : describe.skip;

const META: AuditMeta = { ip: '127.0.0.1', userAgent: 'movement-posting-spec' };
const COMPANY_SLUG = 'mov-spec-company';
const LAYOUT_NAME = 'mov-spec';
const TYPES = ['computer', 'office', 'peripheral', 'server', 'network', 'nas'] as const;

function stockCode(slug: string): string {
  return slug === 'office' ? 'opt_2' : 'v2';
}
function useCode(slug: string): string {
  return slug === 'office' ? 'opt_1' : 'v1';
}
function statusChoices(slug: string) {
  return slug === 'office'
    ? [
        { slug: 'opt_1', label: 'In use' },
        { slug: 'opt_2', label: 'In stock' },
      ]
    : [
        { slug: 'v1', label: 'In use' },
        { slug: 'v2', label: 'In stock' },
        { slug: 'v3', label: 'In repair' },
      ];
}

function user(id: string, caps: string[], access: 'NONE' | 'READONLY' | 'FULL'): AuthedUser {
  return {
    id,
    email: `${id}@example.com`,
    role: 'OPERATOR',
    globalAccess: access,
    platformCapabilities: caps as AuthedUser['platformCapabilities'],
    sessionId: randomUUID(),
    mfaEnforcementCompletedAt: null,
    mfaPending: false,
    passwordAccess: FULL_PASSWORD_ACCESS,
  };
}

describeIfDb('movement posting (Postgres)', () => {
  const prisma = new PrismaService();
  const registry = new FieldTypesRegistry();
  const audit = new AuditLogService(prisma);
  const relations = new RelationsService(prisma, audit);
  const searchIndex = new SearchIndexService(prisma, registry);
  const assets = new AssetsService(
    prisma,
    audit,
    registry,
    relations,
    {} as never,
    searchIndex,
    {} as never,
    new StarsService(prisma, audit),
    { getMany: async () => new Map() } as never,
  );
  const posting = new MovementPostingService(prisma, assets, audit);
  const search = new SearchService(prisma);
  const acts = new ActsService(prisma, audit, {
    can: async (actor: AuthedUser) => ({ allowed: actor.id === adminId }),
  } as unknown as PermissionService);

  let companyId = '';
  let adminId = '';
  let fullOnlyId = '';
  let manageOnlyId = '';
  let readerId = '';
  let admin: AuthedUser;
  let fullOnly: AuthedUser;
  let manageOnly: AuthedUser;
  let reader: AuthedUser;
  let employeeId = '';
  let otherEmployeeId = '';
  let stockId = '';
  let deskId = '';
  let otherPlaceId = '';
  let ownerId = '';
  const layouts = new Map<string, string>();

  beforeAll(async () => {
    await prisma.$connect();
    await cleanup();
    const company = await prisma.company.create({
      data: { name: 'Mov Spec', slug: COMPANY_SLUG },
    });
    companyId = company.id;
    adminId = await makeUser('mov-spec-admin@example.com', ['COMPANY_MANAGE'], 'NONE', 'FULL');
    fullOnlyId = await makeUser('mov-spec-full@example.com', [], 'NONE', 'FULL');
    manageOnlyId = await makeUser('mov-spec-manage@example.com', ['COMPANY_MANAGE'], 'NONE', 'READONLY');
    readerId = await makeUser('mov-spec-read@example.com', [], 'READONLY', null);
    admin = user(adminId, ['COMPANY_MANAGE'], 'NONE');
    fullOnly = user(fullOnlyId, [], 'NONE');
    manageOnly = user(manageOnlyId, ['COMPANY_MANAGE'], 'NONE');
    reader = user(readerId, [], 'READONLY');

    await ensureLayout('employee', [{ slug: 'title', name: 'Title', fieldType: 'TEXT', isPrimary: true, isRequired: true }]);
    await ensureLayout('location', [{ slug: 'title', name: 'Title', fieldType: 'TEXT', isPrimary: true, isRequired: true }]);
    for (const slug of TYPES) {
      await ensureLayout(slug, [
        { slug: 'title', name: 'Title', fieldType: 'TEXT', isPrimary: true, isRequired: true },
        { slug: 'status', name: 'Status', fieldType: 'DROPDOWN', isRequired: true, options: { choices: statusChoices(slug) } },
        { slug: 'employee', name: 'Employee', fieldType: 'ASSET_REFERENCE' },
        { slug: 'location', name: 'Location', fieldType: 'ASSET_REFERENCE' },
        { slug: 'asset_owner', name: 'Owner', fieldType: 'ASSET_REFERENCE' },
        { slug: 'usage_type', name: 'Use', fieldType: 'DROPDOWN', options: { choices: [{ slug: 'work', label: 'Work' }, { slug: 'personal', label: 'Personal' }] } },
      ]);
    }
    await ensureLayout('movement', [
      { slug: 'title', name: 'Title', fieldType: 'TEXT', isPrimary: true, isRequired: true },
      { slug: 'event_at', name: 'When', fieldType: 'DATETIME', isRequired: true },
      { slug: 'kind', name: 'Kind', fieldType: 'DROPDOWN', isRequired: true, options: { choices: ['v1', 'v2', 'v3', 'v4', 'opt_5', 'v5', 'v6', 'v7'].map((slug) => ({ slug, label: slug })) } },
      ...TYPES.map((slug) => ({ slug, name: slug, fieldType: 'ASSET_REFERENCE' as const })),
      { slug: 'previous_user', name: 'From', fieldType: 'ASSET_REFERENCE' },
      { slug: 'next_user', name: 'To', fieldType: 'ASSET_REFERENCE' },
      { slug: 'origin', name: 'Origin', fieldType: 'ASSET_REFERENCE' },
      { slug: 'destination', name: 'Destination', fieldType: 'ASSET_REFERENCE' },
      { slug: 'act', name: 'Act number', fieldType: 'TEXT' },
      { slug: 'basis', name: 'Basis', fieldType: 'TEXT' },
    ]);

    employeeId = (await makeSimple('employee', 'Emp A')).id;
    otherEmployeeId = (await makeSimple('employee', 'Emp B')).id;
    stockId = (await makeSimple('location', 'Stock')).id;
    deskId = (await makeSimple('location', 'Desk')).id;
    otherPlaceId = (await makeSimple('location', 'Cage')).id;
    ownerId = (await makeSimple('employee', 'Owner Org')).id;
  }, 120_000);

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it('issues equipment, keeps the owner, and a repeat does not write again', async () => {
    const device = await makeDevice('computer');
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2024-01-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
    });
    expect(await postingState(movement.id)).toBe('draft');
    expect(await expectedVersion(movement.id)).toBe(1);

    await posting.post(admin, companyId, movement.id, META);
    expect(await raw(device.id, 'status')).toBe(useCode('computer'));
    expect(await raw(device.id, 'employee')).toEqual([employeeId]);
    expect(await raw(device.id, 'location')).toEqual([deskId]);
    expect(await raw(device.id, 'asset_owner')).toEqual([ownerId]);
    expect(await postingState(movement.id)).toBe('posted');
    const versions = await versionCount(device.id);
    const audits = await prisma.auditLog.count({
      where: { companyId, entityId: movement.id, action: 'movement.post' },
    });
    expect(audits).toBe(1);

    await posting.post(admin, companyId, movement.id, META);
    expect(await versionCount(device.id)).toBe(versions);
    expect(
      await prisma.auditLog.count({ where: { companyId, entityId: movement.id, action: 'movement.post' } }),
    ).toBe(1);
  });

  it('returns equipment to stock and clears the employee', async () => {
    const device = await makeDevice('computer', { status: useCode('computer'), employee: employeeId, location: deskId });
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v3',
      at: '2024-02-02T10:00:00.000Z',
      previous: employeeId,
      origin: deskId,
      destination: stockId,
    });
    await posting.post(admin, companyId, movement.id, META);
    expect(await raw(device.id, 'employee')).toBeNull();
    expect(await raw(device.id, 'status')).toBe(stockCode('computer'));
    expect(await raw(device.id, 'location')).toEqual([stockId]);
    expect(await raw(device.id, 'asset_owner')).toEqual([ownerId]);
  });

  it('transfers to another employee', async () => {
    const device = await makeDevice('computer', { status: useCode('computer'), employee: employeeId, location: deskId });
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v4',
      at: '2024-03-02T10:00:00.000Z',
      previous: employeeId,
      next: otherEmployeeId,
      origin: deskId,
    });
    await posting.post(admin, companyId, movement.id, META);
    expect(await raw(device.id, 'employee')).toEqual([otherEmployeeId]);
    expect(await raw(device.id, 'status')).toBe(useCode('computer'));
    expect(await raw(device.id, 'location')).toEqual([deskId]);
  });

  it('changes only the location', async () => {
    const device = await makeDevice('computer', { status: useCode('computer'), employee: employeeId, location: deskId });
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'opt_5',
      at: '2024-04-02T10:00:00.000Z',
      previous: employeeId,
      origin: deskId,
      destination: otherPlaceId,
    });
    await posting.post(admin, companyId, movement.id, META);
    expect(await raw(device.id, 'location')).toEqual([otherPlaceId]);
    expect(await raw(device.id, 'employee')).toEqual([employeeId]);
    expect(await raw(device.id, 'status')).toBe(useCode('computer'));
  });

  it('posts an issue on all six equipment types', async () => {
    for (const slug of TYPES) {
      const device = await makeDevice(slug);
      const movement = await makeMovement({
        deviceSlug: slug,
        deviceId: device.id,
        kind: 'v2',
        at: `2024-05-0${TYPES.indexOf(slug) + 1}T10:00:00.000Z`,
        next: employeeId,
        origin: stockId,
        destination: deskId,
      });
      await posting.post(admin, companyId, movement.id, META);
      expect(await raw(device.id, 'status')).toBe(useCode(slug));
      expect(await raw(device.id, 'asset_owner')).toEqual([ownerId]);
    }
  });

  it('refuses a stale version and leaves both rows unchanged', async () => {
    const device = await makeDevice('peripheral');
    const movement = await makeMovement({
      deviceSlug: 'peripheral',
      deviceId: device.id,
      kind: 'v2',
      at: '2024-06-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
    });
    await assets.update(admin, companyId, device.id, { fieldValues: { location: otherPlaceId } }, META);
    const error = await expectStatus(posting.post(admin, companyId, movement.id, META), 409);
    expect(error.message).toContain('changed');
    expect(await raw(device.id, 'location')).toEqual([otherPlaceId]);
    expect(await raw(device.id, 'status')).toBe(stockCode('peripheral'));
    expect(await raw(device.id, 'employee')).toBeNull();
    expect(await postingState(movement.id)).toBe('draft');
    expect(await prisma.auditLog.count({ where: { entityId: movement.id, action: 'movement.post' } })).toBe(0);
  });

  it('refuses a later posted movement and an equal time', async () => {
    const device = await makeDevice('server');
    const later = await makeMovement({
      deviceSlug: 'server',
      deviceId: device.id,
      kind: 'v2',
      at: '2024-08-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
    });
    const earlier = await makeMovement({
      deviceSlug: 'server',
      deviceId: device.id,
      kind: 'v2',
      at: '2024-07-02T10:00:00.000Z',
      next: otherEmployeeId,
      origin: stockId,
      destination: otherPlaceId,
    });
    await posting.post(admin, companyId, later.id, META);
    const conflict = await expectStatus(posting.post(admin, companyId, earlier.id, META), 409);
    expect(conflict.message).toContain('later');
    expect(await postingState(earlier.id)).toBe('draft');
    expect(await raw(device.id, 'employee')).toEqual([employeeId]);
    expect(await raw(device.id, 'location')).toEqual([deskId]);

    const same = await makeDevice('nas');
    const first = await makeMovement({
      deviceSlug: 'nas',
      deviceId: same.id,
      kind: 'v2',
      at: '2024-09-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
    });
    const second = await makeMovement({
      deviceSlug: 'nas',
      deviceId: same.id,
      kind: 'v4',
      at: '2024-09-02T10:00:00.000Z',
      previous: employeeId,
      next: otherEmployeeId,
      origin: stockId,
    });
    await posting.post(admin, companyId, first.id, META);
    const tied = await expectStatus(posting.post(admin, companyId, second.id, META), 409);
    expect(tied.message).toContain('same time');
    expect(await postingState(second.id)).toBe('draft');
    expect(await raw(same.id, 'employee')).toEqual([employeeId]);
  });

  it.each(['v1', 'v5', 'v6', 'v7'])('leaves a %s draft unposted', async (kind) => {
    const device = await makeDevice('network');
    const movement = await makeMovement({
      deviceSlug: 'network',
      deviceId: device.id,
      kind,
      at: '2024-10-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
    });
    const error = await expectStatus(posting.post(admin, companyId, movement.id, META), 409);
    expect(error.message).toContain(kind);
    expect(await postingState(movement.id)).toBe('draft');
    expect(await raw(device.id, 'status')).toBe(stockCode('network'));
  });

  it('refuses a personal device', async () => {
    const device = await makeDevice('computer', { usage_type: 'personal' });
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2024-11-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
    });
    const error = await expectStatus(posting.post(admin, companyId, movement.id, META), 409);
    expect(error.message).toContain('personal');
    expect(await raw(device.id, 'status')).toBe(stockCode('computer'));
    expect(await postingState(movement.id)).toBe('draft');
  });

  it('refuses patch and archive of a posted movement', async () => {
    const device = await makeDevice('computer');
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2024-12-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
    });
    await posting.post(admin, companyId, movement.id, META);
    await expectStatus(
      assets.update(admin, companyId, movement.id, { name: 'renamed', fieldValues: {} }, META),
      403,
    );
    await expectStatus(assets.archive(admin, companyId, movement.id, META), 403);
    expect(await postingState(movement.id)).toBe('posted');
    const row = await prisma.asset.findFirst({ where: { id: movement.id } });
    expect(row?.name).not.toBe('renamed');
    expect(row?.archivedAt).toBeNull();
  });

  it('rejects a client write of the posting column', async () => {
    await expectStatus(
      assets.create(
        admin,
        companyId,
        {
          assetLayoutId: layouts.get('movement')!,
          name: 'bad',
          fieldValues: { title: 'bad', posting_state: 'posted' },
        },
        META,
      ),
      400,
    );
  });

  it('requires both company.manage and asset.write', async () => {
    const device = await makeDevice('computer');
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2025-01-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
    });
    await expectStatus(posting.post(fullOnly, companyId, movement.id, META), 403);
    await expectStatus(posting.post(manageOnly, companyId, movement.id, META), 403);
    expect(await postingState(movement.id)).toBe('draft');
    expect(await raw(device.id, 'status')).toBe(stockCode('computer'));
    await posting.post(admin, companyId, movement.id, META);
    expect(await postingState(movement.id)).toBe('posted');
  });

  it('hides movement names from a reader without asset.write', async () => {
    const device = await makeDevice('computer', {}, 'Visible device movspec');
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2025-02-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      name: 'Hidden movement movspec',
    });
    const listed = await assets.list(reader, companyId, { q: 'movspec' });
    expect(listed.items.map((item) => item.id)).toContain(device.id);
    expect(listed.items.map((item) => item.id)).not.toContain(movement.id);
    const counts = await assets.countsByLayout(reader, companyId);
    expect(counts[layouts.get('movement')!]).toBeUndefined();
    await expectStatus(assets.get(reader, companyId, movement.id), 404);
    const visible = await assets.get(admin, companyId, movement.id);
    expect(visible.name).toBe('Hidden movement movspec');

    await prisma.relation.create({
      data: {
        companyId,
        sourceType: 'Asset',
        sourceId: device.id,
        targetType: 'Asset',
        targetId: movement.id,
        relationType: 'manual',
      },
    });
    const hiddenLinks = await relations.listRelated({
      actor: reader,
      companyId,
      entityType: 'asset',
      entityId: device.id,
    });
    expect(hiddenLinks.items.map((item) => item.title)).not.toContain('Hidden movement movspec');
    const shown = await relations.listRelated({
      actor: admin,
      companyId,
      entityType: 'asset',
      entityId: device.id,
    });
    expect(shown.items.map((item) => item.title)).toContain('Hidden movement movspec');

    const ctx = {
      userId: readerId,
      role: 'OPERATOR' as const,
      email: 'mov-spec-read@example.com',
      allowedCompanyIds: [companyId],
      isSuperAdmin: false,
      globalAccess: 'READONLY' as const,
      requestId: 'mov-spec',
      ip: '127.0.0.1',
      userAgent: 'mov-spec',
    };
    const hits = await runWithTenantContext(ctx, () =>
      search.search(reader, { q: 'movspec', companyId, limit: 20 }),
    );
    expect(hits.items.map((hit) => hit.id)).toContain(device.id);
    expect(hits.items.map((hit) => hit.id)).not.toContain(movement.id);
    expect(hits.items.map((hit) => hit.title)).not.toContain('Hidden movement movspec');
  });

  it('serialises two posts of the same equipment', async () => {
    const device = await makeDevice('computer');
    const first = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2025-03-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
    });
    const second = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2025-03-03T10:00:00.000Z',
      next: otherEmployeeId,
      origin: stockId,
      destination: otherPlaceId,
    });
    const results = await Promise.allSettled([
      posting.post(admin, companyId, first.id, META),
      posting.post(admin, companyId, second.id, META),
    ]);
    const ok = results.filter((result) => result.status === 'fulfilled');
    const denied = results.filter((result) => result.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(denied).toHaveLength(1);
    const states = [await postingState(first.id), await postingState(second.id)].sort();
    expect(states).toEqual(['draft', 'posted']);
    const winner = (await postingState(first.id)) === 'posted' ? employeeId : otherEmployeeId;
    const winnerPlace = winner === employeeId ? deskId : otherPlaceId;
    expect(await raw(device.id, 'employee')).toEqual([winner]);
    expect(await raw(device.id, 'location')).toEqual([winnerPlace]);
    expect(await raw(device.id, 'status')).toBe(useCode('computer'));
  });

  it('links one act line when posting and leaves the text fields unchanged', async () => {
    const device = await makeDevice('computer');
    const marker = `HIST-${randomUUID().slice(0, 8)}`;
    const number = `ACT-${randomUUID().slice(0, 8)}`;
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2026-02-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
      act: marker,
      basis: 'paper slip',
    });
    const act = await makeAct(number, device.id);
    const itemId = act.items[0]!.id;

    const posted = await posting.post(admin, companyId, movement.id, META, itemId);
    expect(posted.sourceDocument).toEqual({
      actId: act.id,
      actItemId: itemId,
      number,
      kind: 'v2',
    });
    expect(await raw(movement.id, 'act')).toBe(marker);
    expect(await raw(movement.id, 'basis')).toBe('paper slip');
    expect(posted.fieldValues.act).toBe(marker);
    expect(posted.fieldValues.basis).toBe('paper slip');

    const again = await posting.post(admin, companyId, movement.id, META, itemId);
    expect(again.sourceDocument?.actItemId).toBe(itemId);

    const view = await acts.get(admin, companyId, act.id);
    expect(view.items.map((item) => item.movementId)).toEqual([movement.id]);

    const listed = await assets.list(admin, companyId, { layoutId: layouts.get('movement')! });
    expect(listed.items.find((row) => row.id === movement.id)?.sourceDocument?.number).toBe(number);

    const denied = await expectStatus(assets.get(reader, companyId, movement.id), 404);
    expect(denied.message).not.toContain(number);
    expect(denied.message).not.toContain(marker);
    const related = await relations.listRelated({
      actor: reader,
      companyId,
      entityType: 'asset',
      entityId: device.id,
    });
    expect(JSON.stringify(related)).not.toContain(movement.id);
    expect(JSON.stringify(related)).not.toContain(number);
    await expect(acts.get(reader, companyId, act.id)).rejects.toBeInstanceOf(ForbiddenException);

    const changedLink = await expectStatus(
      posting.post(admin, companyId, movement.id, META, randomUUID()),
      409,
    );
    expect(changedLink.message).toContain('already posted');
    expect(await raw(movement.id, 'act')).toBe(marker);
  });

  it('refuses a second movement, another company, and a different device', async () => {
    const device = await makeDevice('computer');
    const otherDevice = await makeDevice('computer');
    const first = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2026-03-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
      act: 'OLD-NUMBER',
      basis: 'kept',
    });
    const line = await makeAct(`ACT-${randomUUID().slice(0, 8)}`, device.id);
    await posting.post(admin, companyId, first.id, META, line.items[0]!.id);
    expect(await raw(first.id, 'act')).toBe('OLD-NUMBER');

    const second = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v4',
      at: '2026-03-03T10:00:00.000Z',
      previous: employeeId,
      next: otherEmployeeId,
      origin: deskId,
      destination: otherPlaceId,
    });
    const duplicate = await expectStatus(
      posting.post(admin, companyId, second.id, META, line.items[0]!.id),
      409,
    );
    expect(duplicate.message).toContain('already the basis');
    expect(await postingState(second.id)).toBe('draft');
    expect(await raw(device.id, 'employee')).toEqual([employeeId]);

    const mismatch = await makeAct(`ACT-${randomUUID().slice(0, 8)}`, otherDevice.id);
    const mismatchMove = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v4',
      at: '2026-03-04T10:00:00.000Z',
      previous: employeeId,
      next: otherEmployeeId,
      origin: deskId,
      destination: otherPlaceId,
    });
    const wrongDevice = await expectStatus(
      posting.post(admin, companyId, mismatchMove.id, META, mismatch.items[0]!.id),
      400,
    );
    expect(wrongDevice.message).toContain('different equipment');
    expect(await postingState(mismatchMove.id)).toBe('draft');

    const foreignCompany = await prisma.company.create({
      data: { name: 'Mov Spec Other', slug: 'mov-spec-other' },
    });
    const foreignDevice = await assets.create(
      admin,
      foreignCompany.id,
      {
        assetLayoutId: layouts.get('computer')!,
        name: 'foreign computer',
        fieldValues: {
          title: 'foreign computer',
          status: stockCode('computer'),
          usage_type: 'work',
        },
      },
      META,
    );
    const foreign = await makeAct(`ACT-${randomUUID().slice(0, 8)}`, foreignDevice.id, foreignCompany.id);
    const foreignMove = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v4',
      at: '2026-03-05T10:00:00.000Z',
      previous: employeeId,
      next: otherEmployeeId,
      origin: deskId,
      destination: otherPlaceId,
    });
    const foreignResult = await expectStatus(
      posting.post(admin, companyId, foreignMove.id, META, foreign.items[0]!.id),
      400,
    );
    expect(foreignResult.message).toContain('not in this company');
    expect(foreignResult.message).not.toContain(foreign.number);
    expect(await postingState(foreignMove.id)).toBe('draft');
  });

  it('posts two act lines through the tenant-scope guard', async () => {
    const computer = await makeDevice('computer');
    const office = await makeDevice('office');
    const number = `ACT-${randomUUID().slice(0, 8)}`;
    const act = await prisma.act.create({
      data: {
        companyId,
        number,
        eventAt: new Date('2026-05-01T00:00:00.000Z'),
        kind: 'v2',
        authorId: adminId,
        items: {
          create: [
            { companyId, position: 1, assetId: computer.id, expectedVersion: 1 },
            { companyId, position: 2, assetId: office.id, expectedVersion: 1 },
          ],
        },
      },
      include: { items: { orderBy: { position: 'asc' } } },
    });
    const computerLine = act.items[0]!;
    const officeLine = act.items[1]!;
    const moveComputer = await makeMovement({
      deviceSlug: 'computer',
      deviceId: computer.id,
      kind: 'v2',
      at: '2026-05-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
      act: 'TEXT-A',
      basis: 'slip-a',
    });
    const moveOffice = await makeMovement({
      deviceSlug: 'office',
      deviceId: office.id,
      kind: 'v2',
      at: '2026-05-02T11:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
      act: 'TEXT-B',
      basis: 'slip-b',
    });
    const ctx = {
      userId: adminId,
      role: 'OPERATOR' as const,
      email: admin.email,
      allowedCompanyIds: [companyId],
      isSuperAdmin: false,
      globalAccess: 'NONE' as const,
      requestId: 'mov-spec-link',
      ip: '127.0.0.1',
      userAgent: 'movement-posting-spec',
    };
    const postScoped = (movementId: string, actItemId?: string) =>
      runWithTenantContext(ctx, () => posting.post(admin, companyId, movementId, META, actItemId));

    const postedComputer = await postScoped(moveComputer.id, computerLine.id);
    const postedOffice = await postScoped(moveOffice.id, officeLine.id);
    expect(postedComputer.sourceDocument).toMatchObject({
      actId: act.id,
      actItemId: computerLine.id,
      number,
    });
    expect(postedOffice.sourceDocument).toMatchObject({
      actId: act.id,
      actItemId: officeLine.id,
      number,
    });
    expect(await raw(moveComputer.id, 'act')).toBe('TEXT-A');
    expect(await raw(moveComputer.id, 'basis')).toBe('slip-a');
    expect(await raw(moveOffice.id, 'act')).toBe('TEXT-B');
    expect(await raw(moveOffice.id, 'basis')).toBe('slip-b');

    const repeated = await postScoped(moveComputer.id, computerLine.id);
    expect(repeated.sourceDocument?.actItemId).toBe(computerLine.id);

    const second = await makeMovement({
      deviceSlug: 'computer',
      deviceId: computer.id,
      kind: 'v4',
      at: '2026-05-03T10:00:00.000Z',
      previous: employeeId,
      next: otherEmployeeId,
      origin: deskId,
      destination: otherPlaceId,
    });
    const duplicate = await expectStatus(postScoped(second.id, computerLine.id), 409);
    expect(duplicate.message).toContain('already the basis');
    expect(duplicate.message).not.toContain('Tenant scope');
    expect(await postingState(second.id)).toBe('draft');

    const wrongDevice = await expectStatus(postScoped(second.id, officeLine.id), 400);
    expect(wrongDevice.message).toContain('different equipment');
    expect(await postingState(second.id)).toBe('draft');

    const foreignCompany = await prisma.company.create({
      data: { name: 'Mov Spec Other', slug: `mov-spec-other-${randomUUID().slice(0, 8)}` },
    });
    const foreignDevice = await assets.create(
      admin,
      foreignCompany.id,
      {
        assetLayoutId: layouts.get('computer')!,
        name: 'foreign computer',
        fieldValues: { title: 'foreign computer', status: stockCode('computer'), usage_type: 'work' },
      },
      META,
    );
    const foreign = await makeAct(`ACT-${randomUUID().slice(0, 8)}`, foreignDevice.id, foreignCompany.id);
    try {
      const foreignResult = await expectStatus(postScoped(second.id, foreign.items[0]!.id), 400);
      expect(foreignResult.message).toContain('not in this company');
      expect(foreignResult.message).not.toContain(foreign.number);
      expect(await postingState(second.id)).toBe('draft');
    } finally {
      await prisma.searchIndex.deleteMany({ where: { companyId: foreignCompany.id } });
      await prisma.act.deleteMany({ where: { companyId: foreignCompany.id } });
      await prisma.company.delete({ where: { id: foreignCompany.id } });
    }
  });

  it('posts a movement with only the historical act text and no link', async () => {
    const device = await makeDevice('computer');
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2026-04-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
      act: 'LEGACY-42',
      basis: 'notebook',
    });
    const posted = await posting.post(admin, companyId, movement.id, META);
    expect(posted.sourceDocument).toBeNull();
    expect(await raw(movement.id, 'act')).toBe('LEGACY-42');
    expect(await raw(movement.id, 'basis')).toBe('notebook');
    const repeat = await expectStatus(
      posting.post(admin, companyId, movement.id, META, randomUUID()),
      409,
    );
    expect(repeat.message).toContain('already posted');
    expect(await raw(movement.id, 'act')).toBe('LEGACY-42');
  });

  it('shows the latest posted movement and hides it from a reader', async () => {
    const device = await makeDevice('office');
    const empty = await assets.get(admin, companyId, device.id);
    expect(empty.lastPostedMovement).toBeNull();

    const legacy = await makeMovement({
      deviceSlug: 'office',
      deviceId: device.id,
      kind: 'v2',
      at: '2026-12-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      name: 'Legacy office move 1x4',
    });
    await prisma.asset.updateMany({
      where: { id: legacy.id, companyId },
      data: { postingState: 'legacy' },
    });
    const draft = await makeMovement({
      deviceSlug: 'office',
      deviceId: device.id,
      kind: 'v2',
      at: '2026-11-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
      name: 'Draft office move 1x4',
    });
    expect((await assets.get(admin, companyId, device.id)).lastPostedMovement).toBeNull();

    const earlier = await makeMovement({
      deviceSlug: 'office',
      deviceId: device.id,
      kind: 'v2',
      at: '2026-06-01T21:30:00.000Z',
      next: employeeId,
      origin: stockId,
      destination: deskId,
      name: 'Earlier office move 1x4',
    });
    await posting.post(admin, companyId, earlier.id, META);
    expect((await assets.get(admin, companyId, device.id)).lastPostedMovement).toEqual({
      id: earlier.id,
      name: 'Earlier office move 1x4',
      eventAt: '2026-06-01T21:30:00.000Z',
    });

    const later = await makeMovement({
      deviceSlug: 'office',
      deviceId: device.id,
      kind: 'v4',
      at: '2026-08-02T10:00:00.000Z',
      previous: employeeId,
      next: otherEmployeeId,
      origin: deskId,
      destination: otherPlaceId,
      name: 'Later office move 1x4',
    });
    await posting.post(admin, companyId, later.id, META);
    const seen = await assets.get(admin, companyId, device.id);
    expect(seen.lastPostedMovement).toEqual({
      id: later.id,
      name: 'Later office move 1x4',
      eventAt: '2026-08-02T10:00:00.000Z',
    });
    expect(seen.lastPostedMovement?.id).not.toBe(draft.id);
    expect(seen.lastPostedMovement?.id).not.toBe(legacy.id);

    const hidden = await assets.get(reader, companyId, device.id);
    expect(hidden.lastPostedMovement).toBeNull();
    const hiddenJson = JSON.stringify(hidden);
    expect(hiddenJson).not.toContain(later.id);
    expect(hiddenJson).not.toContain(earlier.id);
    expect(hiddenJson).not.toContain('Later office move 1x4');
    expect(hiddenJson).not.toContain('Earlier office move 1x4');
    expect(hiddenJson).not.toContain('Draft office move 1x4');
    expect(hiddenJson).not.toContain('Legacy office move 1x4');

    await prisma.relation.create({
      data: {
        companyId,
        sourceType: 'Asset',
        sourceId: device.id,
        targetType: 'Asset',
        targetId: later.id,
        relationType: 'manual',
      },
    });
    const fromDevice = await relations.listRelated({
      actor: reader,
      companyId,
      entityType: 'asset',
      entityId: device.id,
    });
    expect(fromDevice.items.map((item) => item.id)).not.toContain(later.id);
    expect(fromDevice.items.map((item) => item.id)).not.toContain(earlier.id);
    expect(fromDevice.items.map((item) => item.title).join('\n')).not.toContain('office move 1x4');
    expect(fromDevice.totalCount).toBe(fromDevice.items.length);
    await expect(
      relations.listRelated({
        actor: reader,
        companyId,
        entityType: 'asset',
        entityId: later.id,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    const counts = await assets.countsByLayout(reader, companyId);
    expect(counts[layouts.get('movement')!]).toBeUndefined();
    await expectStatus(assets.get(reader, companyId, later.id), 404);

    const refused = await expectStatus(
      assets.update(
        admin,
        companyId,
        device.id,
        { fieldValues: { last_movement: later.id, last_movement_at: '2026-08-02T10:00:00.000Z' } },
        META,
      ),
      400,
    );
    expect(refused.message).toContain('last_movement');
    expect((await assets.get(admin, companyId, device.id)).lastPostedMovement?.id).toBe(later.id);
  });

  it('does not post a legacy row', async () => {
    const device = await makeDevice('computer');
    const movement = await makeMovement({
      deviceSlug: 'computer',
      deviceId: device.id,
      kind: 'v2',
      at: '2025-04-02T10:00:00.000Z',
      next: employeeId,
      origin: stockId,
    });
    await prisma.asset.update({ where: { id: movement.id }, data: { postingState: 'legacy' } });
    await expectStatus(posting.post(admin, companyId, movement.id, META), 409);
    expect(await raw(device.id, 'status')).toBe(stockCode('computer'));
  });

  async function makeUser(
    email: string,
    caps: string[],
    access: 'NONE' | 'READONLY',
    membership: 'FULL' | 'READONLY' | null,
  ): Promise<string> {
    const data = {
      name: email,
      role: 'OPERATOR' as const,
      globalAccess: access,
      platformCapabilities: caps as never,
    };
    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    const row = existing
      ? await prisma.user.update({ where: { id: existing.id }, data })
      : await prisma.user.create({ data: { email, passwordHash: 'x', ...data } });
    if (membership) {
      await prisma.membership.create({
        data: { userId: row.id, companyId, role: membership },
      });
    }
    return row.id;
  }

  async function ensureLayout(
    slug: string,
    fields: Array<Record<string, unknown>>,
  ): Promise<void> {
    const existing = await prisma.assetLayout.findFirst({ where: { slug, archivedAt: null } });
    if (existing && existing.name !== LAYOUT_NAME) {
      throw new Error(`layout ${slug} already exists and is not a mov-spec fixture`);
    }
    const layout = existing ?? (await prisma.assetLayout.create({
      data: { name: LAYOUT_NAME, slug, icon: 'box', color: '#335577' },
    }));
    layouts.set(slug, layout.id);
    let position = 0;
    for (const field of fields) {
      position += 1;
      const found = await prisma.assetField.findFirst({
        where: { assetLayoutId: layout.id, slug: field.slug as string, archivedAt: null },
      });
      if (found) continue;
      await prisma.assetField.create({
        data: {
          assetLayoutId: layout.id,
          name: field.name as string,
          slug: field.slug as string,
          fieldType: field.fieldType as never,
          position,
          isPrimary: field.isPrimary === true,
          isRequired: field.isRequired === true,
          visibleToClients: false,
          options: (field.options as object) ?? {},
        },
      });
    }
  }

  function makeSimple(layoutSlug: string, name: string) {
    return assets.create(
      admin,
      companyId,
      { assetLayoutId: layouts.get(layoutSlug)!, name, fieldValues: { title: name } },
      META,
    );
  }

  function makeDevice(
    layoutSlug: string,
    extra: Record<string, unknown> = {},
    name = `${layoutSlug} ${randomUUID().slice(0, 8)}`,
  ) {
    return assets.create(
      admin,
      companyId,
      {
        assetLayoutId: layouts.get(layoutSlug)!,
        name,
        fieldValues: {
          title: name,
          status: stockCode(layoutSlug),
          location: stockId,
          asset_owner: ownerId,
          usage_type: 'work',
          ...extra,
        },
      },
      META,
    );
  }

  function makeMovement(input: {
    deviceSlug: string;
    deviceId: string;
    kind: string;
    at: string;
    name?: string;
    previous?: string;
    next?: string;
    origin?: string;
    destination?: string;
    act?: string;
    basis?: string;
  }) {
    const name = input.name ?? `move ${input.kind} ${randomUUID().slice(0, 8)}`;
    return assets.create(
      admin,
      companyId,
      {
        assetLayoutId: layouts.get('movement')!,
        name,
        fieldValues: {
          title: name,
          event_at: input.at,
          kind: input.kind,
          [input.deviceSlug]: input.deviceId,
          ...(input.previous ? { previous_user: input.previous } : {}),
          ...(input.next ? { next_user: input.next } : {}),
          ...(input.origin ? { origin: input.origin } : {}),
          ...(input.destination ? { destination: input.destination } : {}),
          ...(input.act !== undefined ? { act: input.act } : {}),
          ...(input.basis !== undefined ? { basis: input.basis } : {}),
        },
      },
      META,
    );
  }

  async function raw(assetId: string, slug: string): Promise<unknown> {
    const row = await prisma.assetFieldValue.findFirst({
      where: { assetId, companyId, assetField: { slug } },
      select: { value: true },
    });
    return row?.value ?? null;
  }

  function postingState(id: string) {
    return prisma.asset.findFirst({ where: { id }, select: { postingState: true } }).then((row) => row?.postingState);
  }

  function expectedVersion(id: string) {
    return prisma.asset
      .findFirst({ where: { id }, select: { expectedAssetVersion: true } })
      .then((row) => row?.expectedAssetVersion);
  }

  function versionCount(assetId: string) {
    return prisma.assetVersion.count({ where: { assetId, companyId } });
  }

  async function expectStatus(run: Promise<unknown>, status: number): Promise<{ message: string }> {
    try {
      await run;
    } catch (error) {
      if (error instanceof TenantScopeViolationError) {
        throw new Error(`tenant guard rejected the write: ${error.message}`);
      }
      const http = error as { getStatus?: () => number; message?: string };
      expect(http.getStatus?.()).toBe(status);
      return { message: http.message ?? '' };
    }
    throw new Error(`expected HTTP ${status}`);
  }

  function makeAct(number: string, assetId: string, ownerCompany = companyId) {
    return prisma.act.create({
      data: {
        companyId: ownerCompany,
        number,
        eventAt: new Date('2026-01-01T00:00:00.000Z'),
        kind: 'v2',
        authorId: adminId,
        items: {
          create: {
            companyId: ownerCompany,
            position: 1,
            assetId,
            expectedVersion: 1,
          },
        },
      },
      include: { items: true },
    });
  }

  async function cleanup(): Promise<void> {
    const companies = await prisma.company.findMany({
      where: { slug: { in: [COMPANY_SLUG, 'mov-spec-other'] } },
      select: { id: true },
    });
    for (const company of companies) {
      // audit_log is append-only (migration 0032). company_id has no FK, so
      // the company row can go and the audit rows stay.
      await prisma.searchIndex.deleteMany({ where: { companyId: company.id } });
      await prisma.act.deleteMany({ where: { companyId: company.id } });
      await prisma.company.delete({ where: { id: company.id } });
    }
    const layouts = await prisma.assetLayout.findMany({ where: { name: LAYOUT_NAME }, select: { id: true } });
    const ids = layouts.map((layout) => layout.id);
    if (ids.length > 0) {
      await prisma.assetField.deleteMany({ where: { assetLayoutId: { in: ids } } });
      await prisma.assetLayout.deleteMany({ where: { id: { in: ids } } });
    }
    // Users stay. Deleting them would SET NULL on audit_log.actor_id, and
    // that UPDATE is rejected by the append-only trigger. makeUser reuses
    // the same emails.
  }
});
