import { BadRequestException } from '@nestjs/common';
import { AssetsService } from './assets.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import { FULL_PASSWORD_ACCESS } from '../passwords/password-access-policy.js';

/**
 * Server filters and sort for asset lists (ws-q55). Opt-in, same as
 * `assets.field-filters.db.spec.ts`:
 *   WEAVESTREAM_RUN_DB_INTEGRATION_TESTS=1 pnpm --filter @weavestream/api test assets.list-query.db
 */
const describeIfDb =
  process.env.WEAVESTREAM_RUN_DB_INTEGRATION_TESTS === '1' ? describe : describe.skip;

const id = (suffix: string) => `5fa00000-0000-4000-8000-${suffix.padStart(12, '0')}`;
const deviceId = (n: number) => id(String(n));

const COMPANY = id('c001');
const OTHER = id('c002');
const COMPUTERS = id('d001');
const OFFICE = id('d002');
const PEOPLE = id('d003');

const F = {
  computerStatus: id('f001'),
  officeStatus: id('f002'),
  serial: id('f003'),
  ram: id('f004'),
  managed: id('f005'),
  installed: id('f006'),
  owner: id('f007'),
  notes: id('f008'),
  secret: id('f009'),
};

const ALEX_A = id('e101');
const ALEX_B = id('e102');
const ZOE = id('e103');
const FOREIGN = id('e201');
const OFFICE_IN = id('e001');
const OFFICE_OUT = id('e002');

const SECRET = 'q55-hidden-secret';
const FOREIGN_NAME = 'Pat Foreign Q55';
const DEVICE_COUNT = 210;

const OPERATOR: AuthedUser = {
  id: id('a001'),
  email: 'q55-list@example.com',
  role: 'OPERATOR',
  globalAccess: 'FULL',
  platformCapabilities: [],
  sessionId: id('s001'),
  mfaEnforcementCompletedAt: null,
  mfaPending: false,
  passwordAccess: FULL_PASSWORD_ACCESS,
};

const CLIENT: AuthedUser = { ...OPERATOR, id: id('a002'), role: 'CLIENT_USER' };

function ramOf(n: number): number | null {
  return n % 5 === 0 ? null : n % 3;
}

function ramOrder(direction: 'asc' | 'desc'): string[] {
  const values = direction === 'asc' ? [0, 1, 2] : [2, 1, 0];
  const ranked = values.flatMap((value) =>
    Array.from({ length: DEVICE_COUNT }, (_, i) => i + 1).filter((n) => ramOf(n) === value),
  );
  const empty = Array.from({ length: DEVICE_COUNT }, (_, i) => i + 1).filter((n) => ramOf(n) === null);
  return [...ranked, ...empty].map(deviceId);
}

describeIfDb('asset list filters and sort (DB integration)', () => {
  const prisma = new PrismaService();
  const service = new AssetsService(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { isStarred: async () => false } as never,
    { getMany: async () => new Map() } as never,
  );

  async function wipe() {
    await prisma.asset.deleteMany({ where: { companyId: { in: [COMPANY, OTHER] } } });
    await prisma.assetField.deleteMany({
      where: { assetLayoutId: { in: [COMPUTERS, OFFICE, PEOPLE] } },
    });
    await prisma.assetLayout.deleteMany({ where: { id: { in: [COMPUTERS, OFFICE, PEOPLE] } } });
    await prisma.company.deleteMany({ where: { id: { in: [COMPANY, OTHER] } } });
  }

  beforeAll(async () => {
    await prisma.$connect();
    await wipe();
    await prisma.company.createMany({
      data: [
        { id: COMPANY, name: 'Q55 List Co', slug: 'q55-list-spec' },
        { id: OTHER, name: 'Q55 List Other', slug: 'q55-list-spec-other' },
      ],
    });
    await prisma.assetLayout.create({
      data: {
        id: PEOPLE,
        name: 'Q55 People',
        slug: 'q55-list-people',
        icon: 'person',
        color: '#0d7d72',
      },
    });
    await prisma.assetLayout.create({
      data: {
        id: COMPUTERS,
        name: 'Q55 Computers',
        slug: 'q55-list-computers',
        icon: 'laptop',
        color: '#0d7d72',
        fields: {
          create: [
            {
              id: F.computerStatus,
              name: 'Status',
              slug: 'status',
              fieldType: 'DROPDOWN',
              position: 0,
              options: {
                choices: [
                  { slug: 'v1', label: 'In office' },
                  { slug: 'v2', label: 'Retired' },
                ],
              },
            },
            { id: F.serial, name: 'Serial', slug: 'serial', fieldType: 'TEXT', position: 1 },
            { id: F.ram, name: 'RAM', slug: 'ram', fieldType: 'NUMBER', position: 2 },
            { id: F.managed, name: 'Managed', slug: 'managed', fieldType: 'BOOLEAN', position: 3 },
            { id: F.installed, name: 'Installed', slug: 'installed', fieldType: 'DATE', position: 4 },
            {
              id: F.owner,
              name: 'Owner',
              slug: 'owner',
              fieldType: 'ASSET_REFERENCE',
              position: 5,
              options: { targetLayoutId: PEOPLE, multiple: false },
            },
            { id: F.notes, name: 'Notes', slug: 'notes', fieldType: 'RICH_TEXT', position: 6 },
            {
              id: F.secret,
              name: 'Secret',
              slug: 'secret',
              fieldType: 'TEXT',
              position: 7,
              visibleToClients: false,
              showInTable: true,
            },
          ],
        },
      },
    });
    await prisma.assetLayout.create({
      data: {
        id: OFFICE,
        name: 'Q55 Office',
        slug: 'q55-list-office',
        icon: 'desk',
        color: '#0d7d72',
        fields: {
          create: [
            {
              id: F.officeStatus,
              name: 'Status',
              slug: 'status',
              fieldType: 'DROPDOWN',
              position: 0,
              options: {
                choices: [
                  { slug: 'opt_1', label: 'In office' },
                  { slug: 'opt_2', label: 'Remote' },
                ],
              },
            },
          ],
        },
      },
    });

    await prisma.asset.createMany({
      data: [
        { id: ALEX_A, companyId: COMPANY, assetLayoutId: PEOPLE, name: 'Alex Kim' },
        { id: ALEX_B, companyId: COMPANY, assetLayoutId: PEOPLE, name: 'Alex Kim' },
        { id: ZOE, companyId: COMPANY, assetLayoutId: PEOPLE, name: 'Zoe Q55' },
        { id: FOREIGN, companyId: OTHER, assetLayoutId: PEOPLE, name: FOREIGN_NAME },
        { id: OFFICE_IN, companyId: COMPANY, assetLayoutId: OFFICE, name: 'Desk in' },
        { id: OFFICE_OUT, companyId: COMPANY, assetLayoutId: OFFICE, name: 'Desk out' },
        ...Array.from({ length: DEVICE_COUNT }, (_, i) => ({
          id: deviceId(i + 1),
          companyId: COMPANY,
          assetLayoutId: COMPUTERS,
          name: `Q55 ${String(i + 1).padStart(3, '0')}`,
        })),
      ],
    });

    const value = (assetId: string, assetFieldId: string, stored: unknown, companyId = COMPANY) => ({
      companyId,
      assetId,
      assetFieldId,
      value: stored as never,
    });
    const rows = [
      value(deviceId(1), F.computerStatus, 'v1'),
      value(deviceId(8), F.computerStatus, 'v2'),
      value(OFFICE_IN, F.officeStatus, 'opt_1'),
      value(OFFICE_OUT, F.officeStatus, 'opt_2'),
      value(deviceId(201), F.serial, 'SN-PAST-PAGE'),
      value(deviceId(6), F.managed, true),
      value(deviceId(4), F.installed, '2024-05-01'),
      value(deviceId(2), F.owner, [ALEX_B]),
      value(deviceId(10), F.owner, [ALEX_A]),
      value(deviceId(5), F.owner, [ZOE]),
      value(deviceId(3), F.owner, [FOREIGN]),
      value(deviceId(7), F.owner, []),
      value(deviceId(1), F.notes, { type: 'doc', text: 'not sortable' }),
      value(deviceId(1), F.secret, SECRET),
    ];
    for (let n = 1; n <= DEVICE_COUNT; n += 1) {
      const ram = ramOf(n);
      if (ram !== null) rows.push(value(deviceId(n), F.ram, ram));
    }
    await prisma.assetFieldValue.createMany({ data: rows });
  }, 120_000);

  afterAll(async () => {
    await wipe();
    await prisma.$disconnect();
  });

  async function ids(options: Parameters<AssetsService['list']>[2], actor = OPERATOR) {
    const page = await service.list(actor, COMPANY, { limit: 50, ...options });
    return page.items.map((item) => item.id);
  }

  it('filters text, number, boolean, date, and both status code sets', async () => {
    expect(await ids({ layoutId: COMPUTERS, fieldFilters: { serial: 'sn-past-page' } })).toEqual([
      deviceId(201),
    ]);
    expect(await ids({ layoutId: COMPUTERS, fieldFilters: { ram: '0' }, limit: 200 })).toEqual(
      Array.from({ length: DEVICE_COUNT }, (_, i) => i + 1)
        .filter((n) => ramOf(n) === 0)
        .map(deviceId),
    );
    expect(await ids({ fieldFilters: { managed: 'true' } })).toEqual([deviceId(6)]);
    expect(await ids({ fieldFilters: { installed: '2024-05-01' } })).toEqual([deviceId(4)]);
    expect(await ids({ fieldFilters: { status: 'opt_1' } })).toEqual([OFFICE_IN]);
    expect(await ids({ fieldFilters: { status: 'v1' } })).toEqual([deviceId(1)]);
    expect(await ids({ fieldFilters: { status: 'In office' } }).then((rows) => rows.sort())).toEqual(
      [deviceId(1), OFFICE_IN].sort(),
    );
    expect(await ids({ fieldFilters: { serial: 'missing' } })).toEqual([]);
  });

  it('matches a linked card by id, including same display names, and hides a foreign target', async () => {
    expect(await ids({ layoutId: COMPUTERS, fieldFilters: { owner: ALEX_A } })).toEqual([deviceId(10)]);
    expect(await ids({ layoutId: COMPUTERS, fieldFilters: { owner: ALEX_B } })).toEqual([deviceId(2)]);
    const foreign = await service.list(OPERATOR, COMPANY, {
      layoutId: COMPUTERS,
      limit: 50,
      fieldFilters: { owner: FOREIGN },
    });
    expect(foreign.items).toEqual([]);
    expect(JSON.stringify(foreign)).not.toContain(FOREIGN_NAME);
  });

  it('treats a missing link and an empty array as empty, and a stored id as filled', async () => {
    const filled = await ids({ layoutId: COMPUTERS, presenceFilters: { owner: 'filled' }, limit: 20 });
    expect(filled.sort()).toEqual([deviceId(2), deviceId(3), deviceId(5), deviceId(10)].sort());
    const empty = await ids({ layoutId: COMPUTERS, presenceFilters: { owner: 'empty' }, limit: 200 });
    expect(empty).not.toEqual(expect.arrayContaining([deviceId(2), deviceId(3), deviceId(5), deviceId(10)]));
    expect(empty).toEqual(expect.arrayContaining([deviceId(1), deviceId(7)]));
  });

  it('rejects a client filter on a hidden field and omits the value from the list', async () => {
    await expect(
      service.list(CLIENT, COMPANY, { layoutId: COMPUTERS, fieldFilters: { secret: SECRET } }),
    ).rejects.toMatchObject({ response: { error: 'UnknownFilterField' } });
    try {
      await service.list(CLIENT, COMPANY, { layoutId: COMPUTERS, fieldFilters: { secret: SECRET } });
    } catch (err) {
      expect(JSON.stringify((err as BadRequestException).getResponse())).not.toContain(SECRET);
    }
    const page = await service.list(CLIENT, COMPANY, {
      layoutId: COMPUTERS,
      columnSlugs: ['secret'],
      limit: 5,
    });
    expect(JSON.stringify(page)).not.toContain(SECRET);
  });

  it('sorts numbers with ties and gaps, walks every page, and refuses a bad cursor', async () => {
    for (const direction of ['asc', 'desc'] as const) {
      const got: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 8; page += 1) {
        const result = await service.list(OPERATOR, COMPANY, {
          layoutId: COMPUTERS,
          limit: 50,
          sort: { field: 'ram', direction },
          cursor,
        });
        const pageIds = result.items.map((item) => item.id);
        expect(new Set(pageIds).size).toBe(pageIds.length);
        got.push(...pageIds);
        cursor = result.nextCursor ?? undefined;
        if (!cursor) break;
      }
      expect(got).toEqual(ramOrder(direction));
    }
    await expect(
      service.list(OPERATOR, COMPANY, {
        layoutId: COMPUTERS,
        sort: { field: 'ram', direction: 'asc' },
        cursor: id('ffff'),
      }),
    ).rejects.toMatchObject({ response: { error: 'InvalidCursor' } });
  });

  it('sorts a single reference by name and rejects rich text', async () => {
    expect(
      await ids({ layoutId: COMPUTERS, sort: { field: 'owner', direction: 'asc' }, limit: 4 }),
    ).toEqual([deviceId(2), deviceId(10), deviceId(5), deviceId(1)]);
    expect(
      await ids({ layoutId: COMPUTERS, sort: { field: 'owner', direction: 'desc' }, limit: 3 }),
    ).toEqual([deviceId(5), deviceId(2), deviceId(10)]);
    await expect(
      service.list(OPERATOR, COMPANY, {
        layoutId: COMPUTERS,
        sort: { field: 'notes', direction: 'asc' },
      }),
    ).rejects.toMatchObject({ response: { error: 'UnsortableField' } });
  });
});
