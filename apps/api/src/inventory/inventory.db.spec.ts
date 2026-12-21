import { randomUUID } from 'node:crypto';
import { ACT_EQUIPMENT_SLUGS, scanInventory } from '@weavestream/shared';
import { AuditLogService } from '../audit/audit.service.js';
import type { MembershipCacheService } from '../cache/membership-cache.service.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import type { EquipmentRegistryClient } from '../equipment-registry/equipment-registry.client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PermissionService } from '../rbac/permission.service.js';
import { InventoryService } from './inventory.service.js';

const db = process.env.WEAVESTREAM_RUN_DB_INTEGRATION_TESTS === '1' ? describe : describe.skip;
db('Inventory rounds on disposable PostgreSQL', () => {
  const prisma = new PrismaService();
  const companyId = randomUUID(),
    other = randomUUID(),
    locationId = randomUUID(),
    elsewhere = randomUUID(),
    first = randomUUID(),
    second = randomUUID(),
    unexpected = randomUUID(),
    customIds: string[] = [randomUUID(), randomUUID()],
    withoutInventoryAsset: string = randomUUID(),
    archivedInventoryAsset: string = randomUUID();
  const ids = Array.from({ length: 207 }, () => randomUUID());
  const actor = {
    id: randomUUID(),
    role: 'OPERATOR',
    globalAccess: 'FULL',
    platformCapabilities: [],
  } as unknown as AuthedUser;
  const meta = { ip: '127.0.0.1', userAgent: 'inventory-spec' };
  const permissions = new PermissionService(prisma, {
    readThrough: async (_id: string, _key: string, read: () => Promise<unknown>) => read(),
  } as unknown as MembershipCacheService);
  const audit = new AuditLogService(prisma);
  const resolve = jest.fn(async (code: string) => {
    if (code === 'IT-00000') return { ok: false };
    if (code === 'IT-00009') return { ok: true, kind: 'absent' };
    return {
      ok: true,
      kind: 'target',
      companyId: code === 'IT-00003' ? other : companyId,
      assetId: code === 'IT-00002' ? unexpected : ids[0],
    };
  });
  const service = new InventoryService(
    prisma,
    permissions,
    { resolve } as unknown as EquipmentRegistryClient,
    audit,
  );
  const scan = { locationId, employeeId: second, value: '/go/equipment/IT-00001' };
  const ensureLayout = async (slug: string) =>
    (await prisma.assetLayout.findFirst({ where: { slug, archivedAt: null } })) ??
    prisma.assetLayout.create({
      data: { slug, name: slug, icon: 'box', color: '#abcdef' },
    });
  const ensureField = async (
    assetLayoutId: string,
    slug: string,
    fieldType: 'TEXT' | 'ASSET_REFERENCE',
    archivedAt: Date | null = null,
  ) =>
    (await prisma.assetField.findFirst({
      where: { assetLayoutId, slug, archivedAt },
    })) ??
    prisma.assetField.create({
      data: {
        assetLayoutId,
        slug,
        name: slug,
        position: 1,
        fieldType,
        visibleToClients: false,
        archivedAt,
      },
    });
  const assign = async (
    assetLayoutId: string,
    assetIds: string[],
    fields: Array<[slug: string, value: string]>,
  ) => {
    for (const [slug, value] of fields) {
      const f = await ensureField(assetLayoutId, slug, 'ASSET_REFERENCE');
      await prisma.assetFieldValue.createMany({
        data: assetIds.map((assetId) => ({
          assetId,
          assetFieldId: f.id,
          companyId,
          value: [value],
        })),
      });
    }
  };
  beforeAll(async () => {
    await prisma.$connect();
    await prisma.company.createMany({
      data: [companyId, other].map((id) => ({ id, name: 'Inventory', slug: id })),
    });
    await prisma.user.create({
      data: { id: actor.id, name: 'Inventory', email: actor.id + '@example.test' },
    });
    for (const slug of ['location', 'employee', ...ACT_EQUIPMENT_SLUGS]) {
      const layout = await ensureLayout(slug);
      const assetLayoutId = layout.id;
      const add = (id: string) => ({ id, assetLayoutId, companyId, name: id });
      if (slug === 'location' || slug === 'employee') {
        await prisma.asset.createMany({
          data: (slug === 'location' ? [locationId, elsewhere] : [first, second]).map(add),
        });
        continue;
      }
      const selected = ids.filter((_, idx) => ACT_EQUIPMENT_SLUGS[idx % 6] === slug);
      if (slug === 'office') selected.push(unexpected);
      const archived = randomUUID();
      await ensureField(assetLayoutId, 'inventory_no', 'TEXT');
      await prisma.asset.createMany({
        data: [...selected.map(add), { ...add(archived), archivedAt: new Date() }],
      });
      for (const field of ['location', slug === 'server' ? 'responsible' : 'employee']) {
        const f =
          (await prisma.assetField.findFirst({
            where: { assetLayoutId, slug: field, archivedAt: null },
          })) ??
          (await prisma.assetField.create({
            data: {
              assetLayoutId,
              slug: field,
              name: field,
              position: 1,
              fieldType: 'ASSET_REFERENCE',
              visibleToClients: false,
            },
          }));
        await prisma.assetFieldValue.createMany({
          data: [...selected, archived].map((assetId) => ({
            assetId,
            assetFieldId: f.id,
            companyId,
            value:
              field === 'location' ? (assetId === unexpected ? elsewhere : [locationId]) : [first],
          })),
        });
      }
    }

    const customLayout = await ensureLayout('custom_devices');
    await ensureField(customLayout.id, 'inventory_no', 'TEXT');
    await prisma.asset.createMany({
      data: customIds.map((id) => ({
        id,
        assetLayoutId: customLayout.id,
        companyId,
        name: id,
      })),
    });
    await assign(customLayout.id, customIds, [
      ['location', locationId],
      ['employee', first],
    ]);

    const withoutLayout = await ensureLayout('without_inventory_field');
    await prisma.asset.create({
      data: {
        id: withoutInventoryAsset,
        assetLayoutId: withoutLayout.id,
        companyId,
        name: withoutInventoryAsset,
      },
    });
    await assign(
      withoutLayout.id,
      [withoutInventoryAsset],
      [
        ['location', locationId],
        ['employee', first],
      ],
    );

    const archivedLayout = await ensureLayout('archived_inventory_field');
    await ensureField(
      archivedLayout.id,
      'inventory_no',
      'TEXT',
      new Date('2024-01-01T00:00:00.000Z'),
    );
    await prisma.asset.create({
      data: {
        id: archivedInventoryAsset,
        assetLayoutId: archivedLayout.id,
        companyId,
        name: archivedInventoryAsset,
      },
    });
    await assign(
      archivedLayout.id,
      [archivedInventoryAsset],
      [
        ['location', locationId],
        ['employee', first],
      ],
    );
  }, 30000);
  afterAll(async () => {
    await prisma.$disconnect();
  });
  it('requires interactive operator write access on every operation', async () => {
    expect(scanInventory.safeParse({ ...scan, companyId }).success).toBe(false);
    for (const override of [
      { role: 'CLIENT_USER' },
      { role: 'CONTRACTOR' },
      { globalAccess: 'READONLY' },
      { apiKeyId: randomUUID() },
    ]) {
      const denied = { ...actor, ...override } as AuthedUser;
      await expect(service.start(denied, companyId, locationId, meta)).rejects.toMatchObject({
        status: 403,
      });
      await expect(service.home(denied, companyId)).rejects.toMatchObject({ status: 403 });
      await expect(service.get(denied, companyId, first)).rejects.toMatchObject({ status: 403 });
      await expect(service.scan(denied, companyId, first, scan, meta)).rejects.toMatchObject({
        status: 403,
      });
      await expect(service.finish(denied, companyId, first, 1, meta)).rejects.toMatchObject({
        status: 403,
      });
    }
    expect(resolve).not.toHaveBeenCalled();
  });
  it('aborts on a truncated read without creating a resumable partial round', async () => {
    let truncate = true;
    prisma.$use(async (params, next) => {
      const data = await next(params);
      if (
        truncate &&
        params.model === 'Asset' &&
        params.action === 'findMany' &&
        data.length > 200
      ) {
        truncate = false;
        return data.slice(0, 200);
      }
      return data;
    });
    await expect(service.start(actor, companyId, locationId, meta)).rejects.toMatchObject({
      status: 409,
    });
    expect((await service.home(actor, companyId)).rounds).toHaveLength(0);
  });
  it('freezes all six layouts, resumes, rejects cross-scope and stale writes and never edits assets', async () => {
    const state = async () => [
      await prisma.asset.findMany({ where: { companyId }, orderBy: { id: 'asc' } }),
      await prisma.assetFieldValue.findMany({ where: { companyId }, orderBy: { id: 'asc' } }),
    ];
    const before = await state();
    const { round } = await service.start(actor, companyId, locationId, meta);
    expect(round.items).toHaveLength(209);
    expect(round.items.filter((i) => customIds.includes(i.id))).toHaveLength(2);
    expect(
      round.items.some((i) => [withoutInventoryAsset, archivedInventoryAsset].includes(i.id)),
    ).toBe(false);
    expect(round.items.every((i) => i.employee?.id === first)).toBe(true);
    const { id } = round;
    await expect(service.get(actor, other, id)).rejects.toMatchObject({ status: 404 });
    await expect(
      service.get({ ...actor, id: randomUUID(), role: 'SUPER_ADMIN' }, companyId, id),
    ).rejects.toMatchObject({ status: 404 });
    for (const [value, status] of [
      ['IT-00003', 400],
      ['IT-00009', 400],
      ['IT-00000', 503],
    ] as const) {
      await expect(
        service.scan(actor, companyId, id, { ...scan, value }, meta),
      ).rejects.toMatchObject({ status });
    }
    await expect(
      service.scan(actor, companyId, id, { ...scan, employeeId: locationId }, meta),
    ).rejects.toMatchObject({ status: 409 });
    const attempts = await Promise.allSettled(
      [1, 2].map(() => service.scan(actor, companyId, id, scan, meta)),
    );
    expect(attempts.some((r) => r.status === 'fulfilled' && !r.value.duplicate)).toBe(true);
    const replay = await service.scan(actor, companyId, id, { ...scan, employeeId: null }, meta);
    expect(replay.duplicate).toBe(true);
    expect(replay.round.version).toBe(2);
    expect((await service.home(actor, companyId)).rounds[0]?.id).toBe(id);
    const resumed = await service.get(actor, companyId, id);
    expect(resumed.items.find((i) => i.id === ids[0])?.observed?.employee?.id).toBe(second);
    await service.scan(actor, companyId, id, { ...scan, value: 'IT-00002' }, meta);
    await expect(service.finish(actor, companyId, id, 2, meta)).rejects.toMatchObject({
      status: 409,
    });
    const end = await service.finish(actor, companyId, id, 3, meta);
    expect(end.round.items.filter((i) => !i.observed)).toHaveLength(208);
    expect(end.round.items.filter((i) => !i.expected)).toMatchObject([
      { location: { id: elsewhere }, observed: { location: { id: locationId } } },
    ]);
    await expect(service.scan(actor, companyId, id, scan, meta)).rejects.toMatchObject({
      status: 409,
    });
    expect(await state()).toEqual(before);
    expect(
      await prisma.auditLog.count({ where: { companyId, entityId: id, action: 'inventory.scan' } }),
    ).toBe(2);
    expect(await service.get(actor, companyId, id)).toEqual(end.round);
  }, 30000);
  it('compares against the frozen assignment even if the device changes during the round', async () => {
    const { round } = await service.start(actor, companyId, locationId, meta);
    await prisma.assetFieldValue.updateMany({
      where: {
        companyId,
        assetId: ids[0]!,
        assetField: { slug: 'employee' },
        value: { equals: [first] },
      },
      data: { value: [second] },
    });
    const result = await service.scan(actor, companyId, round.id, scan, meta);
    expect(result.round.items.find((i) => i.id === ids[0])).toMatchObject({
      employee: { id: first },
      observed: { employee: { id: second } },
    });
  });
});
