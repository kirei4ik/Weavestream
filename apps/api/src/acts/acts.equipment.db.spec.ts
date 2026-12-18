import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  actEquipmentPageSchema,
  type ActEquipmentQuery,
} from '@weavestream/shared';
import type { AuthedUser } from '../common/current-user.decorator.js';
import { AuditLogService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { PermissionService } from '../rbac/permission.service.js';
import { ActsService } from './acts.service.js';

/**
 * Equipment picker pages on PostgreSQL. Opt-in:
 *   WEAVESTREAM_RUN_DB_INTEGRATION_TESTS=1 pnpm --filter @weavestream/api test acts.equipment
 * Point DATABASE_URL at weavestream_act, never the stand database.
 */
const describeIfDb =
  process.env.WEAVESTREAM_RUN_DB_INTEGRATION_TESTS === '1' ? describe : describe.skip;

const COMPANY = 'cb150000-0000-4000-8000-000000000001';
const OTHER = 'cb150000-0000-4000-8000-000000000002';
const USER = 'cb150000-0000-4000-8000-0000000000aa';
const META = { ip: '127.0.0.1', userAgent: 'act-equipment-spec' };
const COMPUTERS = 210;

function uuid(n: number): string {
  return `cb150000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function pad(n: number): string {
  return String(n).padStart(4, '0');
}

describeIfDb('act equipment picker (DB)', () => {
  jest.setTimeout(60_000);
  const prisma = new PrismaService();
  let allow = true;
  const permissions = {
    can: async () => ({ allowed: allow }),
  } as unknown as PermissionService;
  const service = new ActsService(prisma, new AuditLogService(prisma), permissions, {} as never, {} as never);
  const actor = {
    id: USER,
    email: 'act-equipment-spec@example.test',
    role: 'OPERATOR',
    globalAccess: 'NONE',
    platformCapabilities: [],
    sessionId: 'act-equipment-spec',
    mfaEnforcementCompletedAt: new Date(),
    mfaPending: false,
    passwordAccess: { byDefault: false, allowCompanyIds: [], denyCompanyIds: [] },
  } as AuthedUser;

  const layoutIds: Record<string, string> = {};
  const createdLayouts: string[] = [];
  const createdFields: string[] = [];
  const fieldIds: Record<string, Record<string, string>> = {};

  beforeAll(async () => {
    await prisma.$connect();
    await prisma.company.deleteMany({ where: { id: { in: [COMPANY, OTHER] } } });
    await prisma.user.upsert({
      where: { id: USER },
      update: {},
      create: { id: USER, email: 'act-equipment-spec@example.test', name: 'Act Equipment Spec' },
    });
    await prisma.company.create({ data: { id: COMPANY, name: 'Act Equipment Co', slug: 'act-equipment-co' } });
    await prisma.company.create({ data: { id: OTHER, name: 'Act Equipment Other', slug: 'act-equipment-other' } });

    for (const slug of ['computer', 'office', 'peripheral', 'server', 'network', 'nas', 'location', 'employee', 'movement']) {
      const found = await prisma.assetLayout.findFirst({
        where: { slug, archivedAt: null },
        select: { id: true },
      });
      if (found) {
        layoutIds[slug] = found.id;
        continue;
      }
      const created = await prisma.assetLayout.create({
        data: { name: `Act pick ${slug}`, slug, icon: 'box', color: '#0d7d72' },
      });
      layoutIds[slug] = created.id;
      createdLayouts.push(created.id);
    }

    for (const slug of ['computer', 'office', 'peripheral', 'location']) {
      fieldIds[slug] = {};
      const fieldSlugs =
        slug === 'location'
          ? ['inventory_no', 'model', 'serial']
          : ['inventory_no', 'model', 'serial', 'employee'];
      for (const field of fieldSlugs) {
        const existing = await prisma.assetField.findFirst({
          where: { assetLayoutId: layoutIds[slug]!, slug: field, archivedAt: null },
          select: { id: true },
        });
        if (existing) {
          fieldIds[slug]![field] = existing.id;
          continue;
        }
        const created = await prisma.assetField.create({
          data: {
            assetLayoutId: layoutIds[slug]!,
            name: field,
            slug: field,
            fieldType: field === 'employee' ? 'ASSET_REFERENCE' : 'TEXT',
            position: 880,
            visibleToClients: false,
          },
        });
        fieldIds[slug]![field] = created.id;
        createdFields.push(created.id);
      }
    }

    await prisma.asset.createMany({
      data: [
        ...Array.from({ length: COMPUTERS }, (_, index) => ({
          id: uuid(index + 1),
          companyId: COMPANY,
          assetLayoutId: layoutIds.computer!,
          name: `Picker ${pad(index + 1)}`,
        })),
        {
          id: uuid(301),
          companyId: COMPANY,
          assetLayoutId: layoutIds.office!,
          name: 'Picker office',
        },
        {
          id: uuid(302),
          companyId: COMPANY,
          assetLayoutId: layoutIds.peripheral!,
          name: 'Picker peripheral',
        },
        {
          id: uuid(303),
          companyId: COMPANY,
          assetLayoutId: layoutIds.computer!,
          name: 'Picker archived',
          archivedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
        {
          id: uuid(304),
          companyId: OTHER,
          assetLayoutId: layoutIds.computer!,
          name: 'Foreign picker',
        },
        {
          id: uuid(305),
          companyId: COMPANY,
          assetLayoutId: layoutIds.location!,
          name: 'Picker location',
        },
        {
          id: uuid(401),
          companyId: COMPANY,
          assetLayoutId: layoutIds.employee!,
          name: 'Picker sender A',
        },
        {
          id: uuid(402),
          companyId: COMPANY,
          assetLayoutId: layoutIds.employee!,
          name: 'Picker sender B',
        },
        {
          id: uuid(403),
          companyId: OTHER,
          assetLayoutId: layoutIds.employee!,
          name: 'Foreign picker sender',
        },
      ],
    });

    const values: Array<{
      companyId: string;
      assetId: string;
      assetFieldId: string;
      value: string | string[];
    }> = [];
    const put = (
      assetId: string,
      slug: string,
      layout: string,
      value: string | string[],
      companyId = COMPANY,
    ) => {
      values.push({ companyId, assetId, assetFieldId: fieldIds[layout]![slug]!, value });
    };
    const putEmployee = (assetId: string, employeeId: string, companyId = COMPANY) => {
      const layout =
        assetId === uuid(301) ? 'office' : assetId === uuid(302) ? 'peripheral' : 'computer';
      values.push({
        companyId,
        assetId,
        assetFieldId: fieldIds[layout]!.employee!,
        value: [employeeId],
      });
    };
    for (let n = 1; n <= COMPUTERS; n += 1) {
      put(uuid(n), 'inventory_no', 'computer', `INV15-${pad(n)}`);
      put(uuid(n), 'model', 'computer', `MDL15-${pad(n)}`);
      put(uuid(n), 'serial', 'computer', `SER15-${pad(n)}`);
    }
    put(uuid(301), 'inventory_no', 'office', 'OFF-1');
    put(uuid(301), 'model', 'office', 'OFF-MODEL');
    put(uuid(301), 'serial', 'office', 'OFF-SER');
    put(uuid(302), 'inventory_no', 'peripheral', 'PER-1');
    put(uuid(302), 'model', 'peripheral', 'PER-MODEL');
    put(uuid(302), 'serial', 'peripheral', 'SN_100%');
    put(uuid(303), 'inventory_no', 'computer', 'INV15-0051');
    put(uuid(303), 'model', 'computer', 'MDL15-0051');
    put(uuid(303), 'serial', 'computer', 'SER15-0051');
    put(uuid(304), 'inventory_no', 'computer', 'INV15-0051', OTHER);
    put(uuid(304), 'serial', 'computer', 'SER15-0051', OTHER);
    put(uuid(305), 'inventory_no', 'location', 'INV15-0051');
    for (let n = 1; n <= 60; n += 1) putEmployee(uuid(n), uuid(401));
    for (let n = 61; n <= 70; n += 1) putEmployee(uuid(n), uuid(402));
    putEmployee(uuid(301), uuid(401));
    putEmployee(uuid(302), uuid(402));
    putEmployee(uuid(303), uuid(401));
    for (let offset = 0; offset < values.length; offset += 200) {
      await prisma.assetFieldValue.createMany({ data: values.slice(offset, offset + 200) });
    }
    await prisma.assetVersion.createMany({
      data: [uuid(1), uuid(301), uuid(302)].map((assetId) => ({
        assetId,
        companyId: COMPANY,
        version: 1,
        name: 'picker',
        fieldValues: {},
      })),
    });
  });

  afterAll(async () => {
    await prisma.company.deleteMany({ where: { id: { in: [COMPANY, OTHER] } } });
    if (createdFields.length > 0) {
      await prisma.assetField.deleteMany({ where: { id: { in: createdFields } } });
    }
    if (createdLayouts.length > 0) {
      await prisma.assetLayout.deleteMany({ where: { id: { in: createdLayouts } } });
    }
    await prisma.$disconnect();
  });

  async function pages(query: Omit<ActEquipmentQuery, 'limit' | 'cursor'> & { limit?: number } = {}) {
    const limit = query.limit ?? 50;
    const items = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 20; guard += 1) {
      const page = actEquipmentPageSchema.parse(
        await service.searchEquipment(actor, COMPANY, { ...query, limit, cursor }),
      );
      items.push(...page.items);
      if (!page.nextCursor) return items;
      cursor = page.nextCursor;
    }
    throw new Error('equipment pages did not end');
  }

  it('reaches the 51st and 201st row by inventory, model, and serial', async () => {
    for (const q of [undefined, 'INV15-', 'MDL15-', 'SER15-'] as const) {
      const rows = await pages(q ? { q } : {});
      expect(rows.length).toBeGreaterThanOrEqual(201);
      expect(rows[50]?.id).toBe(uuid(51));
      expect(rows[200]?.id).toBe(uuid(201));
      expect(rows.some((row) => row.id === uuid(303))).toBe(false);
      expect(rows.some((row) => row.id === uuid(304))).toBe(false);
      expect(rows.some((row) => row.id === uuid(305))).toBe(false);
    }
    const byLimit = await service.searchEquipment(actor, COMPANY, { q: 'INV15-', limit: 200 });
    expect(byLimit.items).toHaveLength(200);
    expect(byLimit.items[0]?.id).toBe(uuid(1));
    expect(byLimit.nextCursor).toBe(uuid(200));
    const rest = await service.searchEquipment(actor, COMPANY, {
      q: 'INV15-',
      limit: 200,
      cursor: byLimit.nextCursor!,
    });
    expect(rest.items[0]?.id).toBe(uuid(201));
  });

  it('names the field that matched and keeps a literal percent', async () => {
    const inventory = await service.searchEquipment(actor, COMPANY, { q: 'INV15-0051', limit: 50 });
    expect(inventory.items.map((item) => item.id)).toEqual([uuid(51)]);
    expect(inventory.items[0]?.matchedOn).toBe('inventory_no');
    const serial = await service.searchEquipment(actor, COMPANY, { q: 'SN_100%', limit: 50 });
    expect(serial.items.map((item) => item.id)).toEqual([uuid(302)]);
    expect(serial.items[0]?.matchedOn).toBe('serial');
    const named = await service.searchEquipment(actor, COMPANY, { q: 'Picker 0201', limit: 50 });
    expect(named.items.map((item) => item.id)).toEqual([uuid(201)]);
    expect(named.items[0]?.matchedOn).toBe('name');
  });

  it('filters one type and still pages past 50', async () => {
    const computers = await pages({ type: 'computer' });
    expect(computers).toHaveLength(COMPUTERS);
    expect(computers[50]?.id).toBe(uuid(51));
    expect(computers.some((row) => row.layoutSlug === 'office')).toBe(false);
    const office = await service.searchEquipment(actor, COMPANY, { type: 'office', limit: 50 });
    expect(office.items.map((item) => item.id)).toEqual([uuid(301)]);
    const nas = await service.searchEquipment(actor, COMPANY, { type: 'nas', q: 'INV15-', limit: 50 });
    expect(nas.items).toEqual([]);
  });

  it('adds three types to one draft and rejects a foreign, archived, location, or duplicate line', async () => {
    const movementsBefore = await prisma.asset.count({
      where: { companyId: COMPANY, assetLayoutId: layoutIds.movement! },
    });
    const created = await service.create(
      actor,
      COMPANY,
      {
        number: 'A-15-1',
        eventAt: '2026-12-14T09:00:00.000Z',
        kind: 'v2',
        organizationId: null,
        previousUserId: null,
        nextUserId: null,
        originId: null,
        destinationId: null,
        items: [
          { assetId: uuid(1), position: 1 },
          { assetId: uuid(301), position: 2 },
          { assetId: uuid(302), position: 3 },
        ],
      },
      META,
    );
    expect(created.items.map((item) => item.layoutSlug)).toEqual(['computer', 'office', 'peripheral']);
    expect(created.items.map((item) => item.expectedVersion)).toEqual([1, 1, 1]);
    expect(created.status).toBe('draft');
    expect(
      await prisma.asset.count({ where: { companyId: COMPANY, assetLayoutId: layoutIds.movement! } }),
    ).toBe(movementsBefore);

    await expect(
      service.create(actor, COMPANY, {
        ...created,
        number: 'A-15-2',
        eventAt: created.eventAt,
        organizationId: null,
        previousUserId: null,
        nextUserId: null,
        originId: null,
        destinationId: null,
        items: [
          { assetId: uuid(1), position: 1 },
          { assetId: uuid(1), position: 2 },
        ],
      }, META),
    ).rejects.toMatchObject({ message: 'The same equipment cannot appear twice in one act.' });
    await expect(
      service.create(actor, COMPANY, {
        number: 'A-15-3',
        eventAt: '2026-12-14T09:00:00.000Z',
        kind: 'v2',
        organizationId: null,
        previousUserId: null,
        nextUserId: null,
        originId: null,
        destinationId: null,
        items: [{ assetId: uuid(304), position: 1 }],
      }, META),
    ).rejects.toMatchObject({ message: 'A referenced record is outside this company.' });
    await expect(
      service.create(actor, COMPANY, {
        number: 'A-15-4',
        eventAt: '2026-12-14T09:00:00.000Z',
        kind: 'v2',
        organizationId: null,
        previousUserId: null,
        nextUserId: null,
        originId: null,
        destinationId: null,
        items: [{ assetId: uuid(303), position: 1 }],
      }, META),
    ).rejects.toMatchObject({ message: 'Archived equipment cannot be on an act.' });
    await expect(
      service.create(actor, COMPANY, {
        number: 'A-15-5',
        eventAt: '2026-12-14T09:00:00.000Z',
        kind: 'v2',
        organizationId: null,
        previousUserId: null,
        nextUserId: null,
        originId: null,
        destinationId: null,
        items: [{ assetId: uuid(305), position: 1 }],
      }, META),
    ).rejects.toMatchObject({ message: 'An act line must be equipment.' });
    expect(await prisma.act.findFirst({ where: { companyId: COMPANY, number: 'A-15-3' } })).toBeNull();
  });

  it('filters equipment by the selected transfer sender across pages and searches', async () => {
    const first = await service.searchEquipment(actor, COMPANY, { senderId: uuid(401), limit: 50 });
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toBe(uuid(50));
    const allA = await pages({ senderId: uuid(401), limit: 50 });
    expect(allA).toHaveLength(61);
    expect(allA.some((row) => row.id === uuid(60))).toBe(true);
    expect(allA.some((row) => row.id === uuid(61))).toBe(false);
    expect(allA.some((row) => row.id === uuid(301))).toBe(true);
    expect(allA.some((row) => row.id === uuid(302))).toBe(false);
    expect(allA.some((row) => row.id === uuid(303))).toBe(false);

    const typed = await pages({ senderId: uuid(402), type: 'computer', q: 'INV15-' });
    expect(typed.map((row) => row.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => uuid(61 + index)),
    );
    const peripheral = await pages({ senderId: uuid(402), type: 'peripheral' });
    expect(peripheral.map((row) => row.id)).toEqual([uuid(302)]);

    const miss = await service.searchEquipment(actor, COMPANY, {
      senderId: uuid(401),
      q: 'INV15-0061',
      limit: 50,
    });
    expect(miss.items).toEqual([]);
  });

  it('refuses a sender that is not an active employee of this company', async () => {
    for (const senderId of [uuid(305), uuid(403), uuid(999)]) {
      await expect(
        service.searchEquipment(actor, COMPANY, { senderId, limit: 50 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('does not reveal another company through a page cursor or a denied search', async () => {
    await expect(
      service.searchEquipment(actor, COMPANY, { limit: 50, cursor: uuid(304) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    try {
      await service.searchEquipment(actor, COMPANY, { limit: 50, cursor: uuid(304) });
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain('Foreign picker');
    }
    allow = false;
    try {
      await expect(service.searchEquipment(actor, COMPANY, { q: 'INV15-', limit: 50 })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      try {
        await service.searchEquipment(actor, COMPANY, { q: 'INV15-0051', limit: 50 });
      } catch (error) {
        expect(JSON.stringify(error)).not.toContain('INV15-0051');
      }
    } finally {
      allow = true;
    }
  });
});
