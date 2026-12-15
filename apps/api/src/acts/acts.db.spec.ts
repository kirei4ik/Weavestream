import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { AuthedUser } from '../common/current-user.decorator.js';
import { AuditLogService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { PermissionService } from '../rbac/permission.service.js';
import { ActsService } from './acts.service.js';

/**
 * Draft acts on PostgreSQL. Opt-in:
 *   WEAVESTREAM_RUN_DB_INTEGRATION_TESTS=1 pnpm --filter @weavestream/api test acts.db
 * Point DATABASE_URL at weavestream_act, never the stand database.
 */
const describeIfDb =
  process.env.WEAVESTREAM_RUN_DB_INTEGRATION_TESTS === '1' ? describe : describe.skip;

const COMPANY = 'cb220000-0000-4000-8000-000000000001';
const OTHER = 'cb220000-0000-4000-8000-000000000002';
const USER = 'cb220000-0000-4000-8000-0000000000aa';
const META = { ip: '127.0.0.1', userAgent: 'act-spec' };

describeIfDb('act drafts (DB)', () => {
  const prisma = new PrismaService();
  let allow = true;
  const permissions = {
    can: async () => ({ allowed: allow }),
  } as unknown as PermissionService;
  const service = new ActsService(prisma, new AuditLogService(prisma), permissions, {} as never, {} as never);
  const actor = {
    id: USER,
    email: 'act-spec@example.test',
    role: 'OPERATOR',
    globalAccess: 'NONE',
    platformCapabilities: [],
    sessionId: 'act-spec',
    mfaEnforcementCompletedAt: new Date(),
    mfaPending: false,
    passwordAccess: { byDefault: false, allowCompanyIds: [], denyCompanyIds: [] },
  } as AuthedUser;

  const layoutIds: Record<string, string> = {};
  const createdLayouts: string[] = [];
  const assetIds: Record<string, string> = {};

  beforeAll(async () => {
    await prisma.$connect();
    await prisma.act.deleteMany({ where: { companyId: { in: [COMPANY, OTHER] } } });
    await prisma.company.deleteMany({ where: { id: { in: [COMPANY, OTHER] } } });
    // The user stays: audit_log is append-only, so ON DELETE SET NULL cannot run.
    await prisma.user.upsert({
      where: { id: USER },
      update: {},
      create: { id: USER, email: 'act-spec@example.test', name: 'Act Spec' },
    });
    await prisma.company.create({ data: { id: COMPANY, name: 'Act Spec Co', slug: 'act-spec-co' } });
    await prisma.company.create({ data: { id: OTHER, name: 'Act Spec Other', slug: 'act-spec-other' } });
    for (const slug of ['computer', 'office', 'peripheral', 'server', 'network', 'nas', 'employee', 'location', 'entity']) {
      const found = await prisma.assetLayout.findFirst({
        where: { slug, archivedAt: null },
        select: { id: true },
      });
      if (found) {
        layoutIds[slug] = found.id;
        continue;
      }
      const created = await prisma.assetLayout.create({
        data: { name: `Act spec ${slug}`, slug, icon: 'box', color: '#0d7d72' },
      });
      layoutIds[slug] = created.id;
      createdLayouts.push(created.id);
    }
    const make = async (key: string, companyId: string, slug: string, archived = false) => {
      const row = await prisma.asset.create({
        data: {
          companyId,
          assetLayoutId: layoutIds[slug]!,
          name: `Spec ${key}`,
          archivedAt: archived ? new Date('2026-01-01T00:00:00.000Z') : null,
        },
      });
      assetIds[key] = row.id;
      if (!archived) {
        await prisma.assetVersion.create({
          data: { assetId: row.id, companyId, version: 1, name: row.name, fieldValues: {} },
        });
      }
    };
    await make('computer', COMPANY, 'computer');
    await make('office', COMPANY, 'office');
    await make('peripheral', COMPANY, 'peripheral');
    await make('employee', COMPANY, 'employee');
    await make('location', COMPANY, 'location');
    await make('entity', COMPANY, 'entity');
    await make('archived', COMPANY, 'computer', true);
    await make('foreign', OTHER, 'computer');
  });

  afterAll(async () => {
    await prisma.act.deleteMany({ where: { companyId: { in: [COMPANY, OTHER] } } });
    await prisma.company.deleteMany({ where: { id: { in: [COMPANY, OTHER] } } });
    if (createdLayouts.length > 0) {
      await prisma.assetLayout.deleteMany({ where: { id: { in: createdLayouts } } });
    }
    await prisma.$disconnect();
  });

  function draft(number: string, items: Array<{ assetId: string; position: number }>, kind = 'v2') {
    return {
      number,
      eventAt: '2026-12-14T09:00:00.000Z',
      kind: kind as 'v2',
      organizationId: assetIds.entity!,
      previousUserId: null,
      nextUserId: assetIds.employee!,
      originId: null,
      destinationId: assetIds.location!,
      items,
    };
  }

  it('saves an issue draft with three equipment types and does not create movements', async () => {
    allow = true;
    const before = await prisma.asset.count({ where: { companyId: COMPANY } });
    const created = await service.create(
      actor,
      COMPANY,
      draft('A-100', [
        { assetId: assetIds.computer!, position: 1 },
        { assetId: assetIds.office!, position: 2 },
        { assetId: assetIds.peripheral!, position: 3 },
      ]),
      META,
    );
    expect(created.status).toBe('draft');
    expect(created.postedAt).toBeNull();
    expect(created.items.map((item) => item.expectedVersion)).toEqual([1, 1, 1]);
    const opened = await service.get(actor, COMPANY, created.id);
    expect(opened.items.map((item) => item.assetId)).toEqual([
      assetIds.computer,
      assetIds.office,
      assetIds.peripheral,
    ]);
    expect(await prisma.asset.count({ where: { companyId: COMPANY } })).toBe(before);

    const reordered = await service.update(
      actor,
      COMPANY,
      created.id,
      {
        version: opened.version,
        items: [
          { assetId: assetIds.peripheral!, position: 1 },
          { assetId: assetIds.computer!, position: 2 },
          { assetId: assetIds.office!, position: 3 },
        ],
      },
      META,
    );
    expect(reordered.items.map((item) => item.assetId)).toEqual([
      assetIds.peripheral,
      assetIds.computer,
      assetIds.office,
    ]);
    expect(reordered.items.map((item) => item.expectedVersion)).toEqual([1, 1, 1]);
  });

  it('keeps a receipt draft without posting it', async () => {
    const created = await service.create(
      actor,
      COMPANY,
      draft('A-101', [{ assetId: assetIds.computer!, position: 1 }], 'v1'),
      META,
    );
    expect(created.kind).toBe('v1');
    expect(created.status).toBe('draft');
  });

  it('rejects a second editor still holding the old version and leaves the first save', async () => {
    const created = await service.create(
      actor,
      COMPANY,
      draft('A-102', [{ assetId: assetIds.computer!, position: 1 }]),
      META,
    );
    const first = await service.update(
      actor,
      COMPANY,
      created.id,
      { version: created.version, number: 'A-102b' },
      META,
    );
    await expect(
      service.update(actor, COMPANY, created.id, { version: created.version, number: 'A-102c' }, META),
    ).rejects.toBeInstanceOf(ConflictException);
    const again = await service.get(actor, COMPANY, created.id);
    expect(again.number).toBe('A-102b');
    expect(again.version).toBe(first.version);
  });

  it('refuses a stale equipment version and does not refresh it', async () => {
    const created = await service.create(
      actor,
      COMPANY,
      draft('A-103', [{ assetId: assetIds.office!, position: 1 }]),
      META,
    );
    await prisma.assetVersion.create({
      data: {
        assetId: assetIds.office!,
        companyId: COMPANY,
        version: 2,
        name: 'Spec office',
        fieldValues: {},
      },
    });
    await expect(
      service.update(
        actor,
        COMPANY,
        created.id,
        {
          version: created.version,
          items: [{ assetId: assetIds.office!, position: 1 }],
        },
        META,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    const row = await prisma.actItem.findFirst({
      where: { actId: created.id, companyId: COMPANY },
    });
    expect(row?.expectedVersion).toBe(1);
    const act = await prisma.act.findFirst({ where: { id: created.id, companyId: COMPANY } });
    expect(act?.version).toBe(created.version);
  });

  it('rejects a duplicate number, a foreign asset, a wrong type, and an archived asset', async () => {
    await service.create(actor, COMPANY, draft('A-104', []), META);
    await expect(
      service.create(actor, COMPANY, draft('a-104', []), META),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.create(
        actor,
        COMPANY,
        draft('A-105', [{ assetId: assetIds.foreign!, position: 1 }]),
        META,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(
        actor,
        COMPANY,
        { ...draft('A-111', []), organizationId: assetIds.foreign! },
        META,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await prisma.act.findFirst({ where: { companyId: COMPANY, number: 'A-111' } })).toBeNull();
    expect(await prisma.act.findFirst({ where: { companyId: COMPANY, number: 'A-105' } })).toBeNull();
    await expect(
      service.create(
        actor,
        COMPANY,
        draft('A-106', [{ assetId: assetIds.employee!, position: 1 }]),
        META,
      ),
    ).rejects.toMatchObject({ message: 'An act line must be equipment.' });
    await expect(
      service.create(
        actor,
        COMPANY,
        draft('A-107', [{ assetId: assetIds.archived!, position: 1 }]),
        META,
      ),
    ).rejects.toMatchObject({ message: 'Archived equipment cannot be on an act.' });
  });

  it('hides act data from a caller without asset.write', async () => {
    const created = await service.create(actor, COMPANY, draft('A-108', []), META);
    allow = false;
    try {
      await expect(service.get(actor, COMPANY, created.id)).rejects.toBeInstanceOf(ForbiddenException);
      try {
        await service.get(actor, COMPANY, created.id);
      } catch (error) {
        expect(JSON.stringify(error)).not.toContain('A-108');
      }
      await expect(service.list(actor, COMPANY)).rejects.toBeInstanceOf(ForbiddenException);
    } finally {
      allow = true;
    }
  });

  it('refuses to change a posted act', async () => {
    const created = await service.create(actor, COMPANY, draft('A-109', []), META);
    await prisma.$executeRaw`
      UPDATE acts
      SET status = 'posted', posted_by = CAST(${USER} AS uuid), posted_at = now()
      WHERE id = CAST(${created.id} AS uuid)
    `;
    await expect(
      service.update(actor, COMPANY, created.id, { version: created.version, number: 'A-109b' }, META),
    ).rejects.toBeInstanceOf(ConflictException);
    const row = await prisma.act.findFirst({ where: { id: created.id } });
    expect(row?.number).toBe('A-109');
    expect(row?.status).toBe('posted');
  });

  it('blocks deleting equipment that an act still references', async () => {
    await expect(prisma.asset.delete({ where: { id: assetIds.computer! } })).rejects.toThrow();
  });

  it('rejects an item whose asset belongs to another company at the database', async () => {
    const created = await service.create(actor, COMPANY, draft('A-110', []), META);
    await expect(
      prisma.$executeRaw`
        INSERT INTO act_items (company_id, act_id, position, asset_id, expected_version)
        VALUES (
          CAST(${COMPANY} AS uuid),
          CAST(${created.id} AS uuid),
          1,
          CAST(${assetIds.foreign!} AS uuid),
          1
        )
      `,
    ).rejects.toThrow(/outside the act company/);
  });
});
