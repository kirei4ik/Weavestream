import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { formatActNumber } from '@weavestream/shared';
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
// Dedicated series for the numbering regressions: cleaned at the start of
// each test that uses it, so counter state never leaks between tests.
const NUMCO = 'cb220000-0000-4000-8000-000000000003';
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
  const createdFields: string[] = [];
  const fieldIds: Record<string, string> = {};
  const assetIds: Record<string, string> = {};

  beforeAll(async () => {
    await prisma.$connect();
    await prisma.$executeRaw`
      DELETE FROM act_number_counters
      WHERE company_id IN (CAST(${COMPANY} AS uuid), CAST(${OTHER} AS uuid))
    `;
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
    for (const layoutSlug of ['computer', 'office']) {
      for (const fieldSlug of ['employee', 'location']) {
        const created = await prisma.assetField.create({
          data: {
            assetLayoutId: layoutIds[layoutSlug]!,
            name: fieldSlug,
            slug: fieldSlug,
            fieldType: 'ASSET_REFERENCE',
            position: 900 + (fieldSlug === 'location' ? 1 : 0),
            visibleToClients: false,
          },
        });
        fieldIds[`${layoutSlug}.${fieldSlug}`] = created.id;
        createdFields.push(created.id);
      }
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
    await make('employee2', COMPANY, 'employee');
    await make('location', COMPANY, 'location');
    await make('location2', COMPANY, 'location');
    await make('entity', COMPANY, 'entity');
    await make('archived', COMPANY, 'computer', true);
    await make('foreign', OTHER, 'computer');
    await prisma.assetFieldValue.createMany({
      data: [
        {
          companyId: COMPANY,
          assetId: assetIds.computer!,
          assetFieldId: fieldIds['computer.employee']!,
          value: [assetIds.employee!],
        },
        {
          companyId: COMPANY,
          assetId: assetIds.office!,
          assetFieldId: fieldIds['office.employee']!,
          value: [assetIds.employee2!],
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.act.deleteMany({ where: { companyId: { in: [COMPANY, OTHER] } } });
    await prisma.company.deleteMany({ where: { id: { in: [COMPANY, OTHER] } } });
    if (createdFields.length > 0) {
      await prisma.assetField.deleteMany({ where: { id: { in: createdFields } } });
    }
    if (createdLayouts.length > 0) {
      await prisma.assetLayout.deleteMany({ where: { id: { in: createdLayouts } } });
    }
    await prisma.$disconnect();
  });

  function draft(
    number: string,
    items: Array<{ assetId: string; position: number; destinationId?: string | null }>,
    kind: 'v2' | 'v4' | 'v1' | 'v3' | 'opt_5' | 'v7' = 'v2',
  ) {
    return {
      number,
      eventAt: '2026-12-14T09:00:00.000Z',
      kind,
      organizationId: assetIds.entity!,
      previousUserId: null,
      nextUserId: assetIds.employee!,
      originId: null,
      destinationId: assetIds.location!,
      items,
    };
  }

  /** A create from the standard web flow: no number, no legacy header. */
  function autoDraft(
    items: Array<{ assetId: string; position: number }>,
    extra: { clientKey?: string; eventAt?: string; companyId?: string } = {},
  ) {
    return {
      eventAt: extra.eventAt ?? '2026-12-14T09:00:00.000Z',
      kind: 'v2' as const,
      organizationId: extra.companyId === OTHER ? null : assetIds.entity!,
      previousUserId: null,
      nextUserId: null,
      originId: null,
      destinationId: null,
      items,
      ...(extra.clientKey ? { clientKey: extra.clientKey } : {}),
    };
  }

  /** A create against the numbering-only company: no header references. */
  function numcoDraft(number?: string) {
    return {
      ...(number !== undefined ? { number } : {}),
      eventAt: '2026-12-14T09:00:00.000Z',
      kind: 'v2' as const,
      organizationId: null,
      previousUserId: null,
      nextUserId: null,
      originId: null,
      destinationId: null,
      items: [] as Array<{ assetId: string; position: number }>,
    };
  }

  async function resetNumco(): Promise<void> {
    await prisma.$executeRaw`
      DELETE FROM act_number_counters WHERE company_id = CAST(${NUMCO} AS uuid)
    `;
    await prisma.company.deleteMany({ where: { id: NUMCO } });
    await prisma.company.create({
      data: { id: NUMCO, name: 'Act Numbering Co', slug: 'act-numbering-co' },
    });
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

  it('assigns sequential server numbers per company series and marks them auto', async () => {
    const year = new Date().getUTCFullYear();
    const first = await service.create(actor, COMPANY, autoDraft([]), META);
    const second = await service.create(actor, COMPANY, autoDraft([]), META);
    const other = await service.create(actor, OTHER, autoDraft([], { companyId: OTHER }), META);
    expect(first.number).toBe(formatActNumber(year, 1));
    expect(first.numberAuto).toBe(true);
    expect(second.number).toBe(formatActNumber(year, 2));
    expect(other.number).toBe(formatActNumber(year, 1));
    // The company/year series are independent; the number's year is the
    // assignment year, never the act's eventAt.
    const past = await service.create(
      actor,
      COMPANY,
      autoDraft([], { eventAt: '2020-01-01T09:00:00.000Z' }),
      META,
    );
    expect(past.number).toBe(formatActNumber(year, 3));
  });

  it('gives parallel creates in one series distinct numbers', async () => {
    const year = new Date().getUTCFullYear();
    const pair = await Promise.all([
      service.create(actor, COMPANY, autoDraft([{ assetId: assetIds.computer!, position: 1 }]), META),
      service.create(actor, COMPANY, autoDraft([{ assetId: assetIds.office!, position: 1 }]), META),
    ]);
    const numbers = pair.map((view) => view.number).sort();
    const base = await prisma.act.count({ where: { companyId: COMPANY } });
    expect(base).toBeGreaterThanOrEqual(2);
    // Distinct, both in the same year series, no unique violation raised.
    expect(numbers[0]).not.toBe(numbers[1]);
    for (const view of pair) {
      expect(view.number.startsWith(`ACT-${year}-`)).toBe(true);
    }
  });

  it('returns the same act for the same create key and payload, and only once', async () => {
    const clientKey = '99999999-9999-4999-8999-999999999999';
    const before = await prisma.act.count({ where: { companyId: COMPANY } });
    const first = await service.create(actor, COMPANY, autoDraft([], { clientKey }), META);
    // Same key, same payload phrased with a different UTC offset: one
    // canonical instant, one idempotent replay.
    const replay = await service.create(
      actor,
      COMPANY,
      {
        ...autoDraft([], { clientKey }),
        eventAt: '2026-12-14T12:00:00.000+03:00',
      },
      META,
    );
    expect(replay.id).toBe(first.id);
    expect(replay.number).toBe(first.number);
    expect(await prisma.act.count({ where: { companyId: COMPANY } })).toBe(before + 1);
    // The key is scoped per company: another company creates its own act.
    const foreign = await service.create(
      actor,
      OTHER,
      autoDraft([], { clientKey, companyId: OTHER }),
      META,
    );
    expect(foreign.id).not.toBe(first.id);
  });

  it('rejects another payload under the same create key with a 409 naming the act', async () => {
    const clientKey = '99999999-9999-4999-8999-999999999998';
    const first = await service.create(
      actor,
      COMPANY,
      autoDraft([{ assetId: assetIds.computer!, position: 1 }], { clientKey }),
      META,
    );
    let conflict: unknown;
    await service
      .create(
        actor,
        COMPANY,
        autoDraft([{ assetId: assetIds.office!, position: 1 }], { clientKey }),
        META,
      )
      .catch((error) => {
        conflict = error;
      });
    expect(conflict).toBeInstanceOf(ConflictException);
    // The 409 problem body names the existing act; the filter carries
    // this payload to the client (actId as a problem extension).
    const response = (conflict as ConflictException).getResponse() as Record<string, unknown>;
    expect(response.error).toBe('DuplicateCreateKey');
    expect(response.message).toBe('This draft was already created with other data under the same key.');
    expect(response.actId).toBe(first.id);
    // The stored draft keeps its own payload.
    const kept = await service.get(actor, COMPANY, first.id);
    expect(kept.items.map((item) => item.assetId)).toEqual([assetIds.computer]);
  });

  it('refuses to change a server number, treats an echo as a no-op, and keeps legacy numbers editable', async () => {
    const auto = await service.create(actor, COMPANY, autoDraft([]), META);
    await expect(
      service.update(actor, COMPANY, auto.id, { version: auto.version, number: 'X-1' }, META),
    ).rejects.toMatchObject({
      message: 'The act number is assigned by the server and cannot be changed.',
    });
    // Echoing the same number back is a compatible no-op.
    const echoed = await service.update(
      actor,
      COMPANY,
      auto.id,
      { version: auto.version, number: auto.number, kind: 'v3' },
      META,
    );
    expect(echoed.number).toBe(auto.number);
    expect(echoed.kind).toBe('v3');
    // Changing eventAt never renumbers.
    const moved = await service.update(
      actor,
      COMPANY,
      echoed.id,
      { version: echoed.version, eventAt: '2027-01-01T00:00:00.000Z' },
      META,
    );
    expect(moved.number).toBe(auto.number);
    // A legacy manual number (explicit create) stays PATCH-editable.
    const manual = await service.create(actor, COMPANY, draft('A-300', []), META);
    expect(manual.numberAuto).toBe(false);
    const renamed = await service.update(
      actor,
      COMPANY,
      manual.id,
      { version: manual.version, number: 'A-300b' },
      META,
    );
    expect(renamed.number).toBe('A-300b');
  });

  it('refuses to hand out a number when the year series is exhausted', async () => {
    const year = new Date().getUTCFullYear();
    // Earlier tests already allocated in this series — set, don't insert.
    await prisma.$executeRaw`
      INSERT INTO act_number_counters (company_id, year, last_value)
      VALUES (CAST(${OTHER} AS uuid), ${year}, 999999)
      ON CONFLICT (company_id, year)
      DO UPDATE SET last_value = 999999
    `;
    const before = await prisma.act.count({ where: { companyId: OTHER } });
    await expect(
      service.create(actor, OTHER, autoDraft([], { companyId: OTHER }), META),
    ).rejects.toMatchObject({
      message: 'The act number series for this year is exhausted. The draft was not saved.',
    });
    expect(await prisma.act.count({ where: { companyId: OTHER } })).toBe(before);
    // The refusal did not consume a number.
    const counter = await prisma.$queryRaw<Array<{ last_value: number }>>`
      SELECT last_value FROM act_number_counters
      WHERE company_id = CAST(${OTHER} AS uuid) AND year = ${year}
    `;
    expect(counter[0]?.last_value).toBe(999999);
  });

  it('reserves a managed number taken by a legacy create instead of wedging the series', async () => {
    await resetNumco();
    const year = new Date().getUTCFullYear();
    // Squat the very first slot of an empty series through the legacy
    // path: the reservation must raise the counter, not leave the next
    // auto create hitting the unique index forever.
    const legacy = await service.create(
      actor,
      NUMCO,
      numcoDraft(`ACT-${year}-000001`),
      META,
    );
    expect(legacy.numberAuto).toBe(false);
    expect(legacy.number).toBe(`ACT-${year}-000001`);
    const auto = await service.create(actor, NUMCO, numcoDraft(), META);
    expect(auto.number).toBe(formatActNumber(year, 2));
    // A managed number BELOW the counter changes nothing (GREATEST):
    // the series keeps its place.
    await service.create(actor, NUMCO, numcoDraft(`ACT-${year}-000003`), META);
    const autoAfterBackfill = await service.create(actor, NUMCO, numcoDraft(), META);
    expect(autoAfterBackfill.number).toBe(formatActNumber(year, 4));
  });

  it('reserves a managed number a legacy PATCH moves onto, and never rewinds the series', async () => {
    await resetNumco();
    const year = new Date().getUTCFullYear();
    const manual = await service.create(actor, NUMCO, numcoDraft('M-1'), META);
    const moved = await service.update(
      actor,
      NUMCO,
      manual.id,
      { version: manual.version, number: `ACT-${year}-000010` },
      META,
    );
    expect(moved.number).toBe(`ACT-${year}-000010`);
    const auto = await service.create(actor, NUMCO, numcoDraft(), META);
    expect(auto.number).toBe(formatActNumber(year, 11));
  });

  it('takes asset locks before the number counter when a legacy act is renumbered', async () => {
    const manual = await service.create(
      actor, COMPANY, draft('LOCK-ORDER-1', [{ assetId: assetIds.computer!, position: 1 }]), META,
    );
    const internal = service as unknown as {
      lockAssets: (tx: unknown, companyId: string, ids: string[]) => Promise<void>;
      reserveLegacyActNumber: (tx: unknown, companyId: string, number: string) => Promise<void>;
    };
    const lockAssets = internal.lockAssets.bind(service);
    const reserveNumber = internal.reserveLegacyActNumber.bind(service);
    const order: string[] = [];
    const lockSpy = jest.spyOn(internal, 'lockAssets').mockImplementation(async (...args) => {
      order.push('assets');
      return lockAssets(...args);
    });
    const counterSpy = jest.spyOn(internal, 'reserveLegacyActNumber').mockImplementation(async (...args) => {
      order.push('counter');
      return reserveNumber(...args);
    });
    try {
      await service.update(actor, COMPANY, manual.id, {
        version: manual.version, number: formatActNumber(new Date().getUTCFullYear(), 900000),
      }, META);
      expect(order).toEqual(['assets', 'counter']);
    } finally {
      lockSpy.mockRestore();
      counterSpy.mockRestore();
    }
  });

  it('keeps the series live through a concurrent manual+auto pair', async () => {
    await resetNumco();
    const year = new Date().getUTCFullYear();
    // The counter sits one below the number the manual write will take,
    // so the pair genuinely races for the same slot.
    await prisma.$executeRaw`
      INSERT INTO act_number_counters (company_id, year, last_value)
      VALUES (CAST(${NUMCO} AS uuid), ${year}, 99)
      ON CONFLICT (company_id, year) DO UPDATE SET last_value = 99
    `;
    const outcome = await Promise.allSettled([
      service.create(actor, NUMCO, numcoDraft(`ACT-${year}-000100`), META),
      service.create(actor, NUMCO, numcoDraft(), META),
    ]);
    // The auto create always succeeds; the manual one either wins the
    // slot or is refused with 409 — never both numbers alike.
    expect(outcome[1]!.status).toBe('fulfilled');
    if (outcome[0]!.status === 'rejected') {
      expect(outcome[0]!.reason).toBeInstanceOf(ConflictException);
    }
    const rows = await prisma.act.findMany({
      where: { companyId: NUMCO },
      select: { number: true },
    });
    expect(new Set(rows.map((row) => row.number)).size).toBe(rows.length);
    // The decisive regression: the next auto create still moves forward.
    const followup = await service.create(actor, NUMCO, numcoDraft(), META);
    expect(followup.number.startsWith(`ACT-${year}-`)).toBe(true);
    const followupValue = Number(followup.number.slice(9, 15));
    expect(followupValue).toBeGreaterThan(100);
    expect(rows.some((row) => row.number === followup.number)).toBe(false);
  });

  it('treats an echo-only PATCH as a true no-op: no version row, no audit row', async () => {
    await resetNumco();
    const auto = await service.create(actor, NUMCO, numcoDraft(), META);
    const auditsBefore = await prisma.auditLog.count({ where: { entityId: auto.id } });
    const echoed = await service.update(
      actor,
      NUMCO,
      auto.id,
      { version: auto.version, number: auto.number },
      META,
    );
    expect(echoed.number).toBe(auto.number);
    expect(echoed.version).toBe(auto.version);
    expect(await prisma.auditLog.count({ where: { entityId: auto.id } })).toBe(auditsBefore);
    // The next save still works with the same version (nothing moved).
    const after = await service.update(
      actor,
      NUMCO,
      auto.id,
      { version: auto.version, eventAt: '2026-12-15T09:00:00.000Z' },
      META,
    );
    expect(after.version).toBe(auto.version + 1);
  });

  it('stores a per-line destination, preserves it when omitted, and clears it only explicitly', async () => {
    const created = await service.create(
      actor,
      COMPANY,
      {
        ...draft('A-400', [{ assetId: assetIds.computer!, position: 1, destinationId: assetIds.location! }]),
        kind: 'v4',
        previousUserId: assetIds.employee!,
        nextUserId: assetIds.employee2!,
      },
      META,
    );
    expect(created.items[0]?.destinationId).toBe(assetIds.location);
    expect(created.items[0]?.destinationName).toBe('Spec location');

    const omitted = await service.update(
      actor,
      COMPANY,
      created.id,
      {
        version: created.version,
        items: [{ assetId: assetIds.computer!, position: 1 }],
      },
      META,
    );
    expect(omitted.items[0]?.destinationId).toBe(assetIds.location);

    const changed = await service.update(
      actor,
      COMPANY,
      created.id,
      {
        version: omitted.version,
        items: [{ assetId: assetIds.computer!, position: 1, destinationId: assetIds.location2! }],
      },
      META,
    );
    expect(changed.items[0]?.destinationId).toBe(assetIds.location2);
    expect(changed.items[0]?.destinationName).toBe('Spec location2');

    const cleared = await service.update(
      actor,
      COMPANY,
      created.id,
      {
        version: changed.version,
        items: [{ assetId: assetIds.computer!, position: 1, destinationId: null }],
      },
      META,
    );
    expect(cleared.items[0]?.destinationId).toBeNull();
    expect(cleared.items[0]?.destinationName).toBeNull();
  });

  it('rejects a wrong-type, foreign or archived per-line destination', async () => {
    const base = {
      ...draft('A-401', [], 'v4'),
      previousUserId: assetIds.employee!,
    };
    for (const destinationId of [assetIds.entity!, assetIds.foreign!, assetIds.archived!]) {
      await expect(
        service.create(
          actor,
          COMPANY,
          { ...base, items: [{ assetId: assetIds.computer!, position: 1, destinationId }] },
          META,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(await prisma.act.findFirst({ where: { companyId: COMPANY, number: 'A-401' } })).toBeNull();
  });

  it('enforces the transfer sender on save while leaving other kinds unfiltered', async () => {
    await expect(
      service.create(
        actor,
        COMPANY,
        {
          ...draft('A-402', [{ assetId: assetIds.computer!, position: 1 }]),
          kind: 'v4',
          previousUserId: null,
        },
        META,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(
        actor,
        COMPANY,
        {
          ...draft('A-403', [{ assetId: assetIds.office!, position: 1 }]),
          kind: 'v4',
          previousUserId: assetIds.employee!,
        },
        META,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await prisma.act.findFirst({ where: { companyId: COMPANY, number: 'A-402' } })).toBeNull();
    expect(await prisma.act.findFirst({ where: { companyId: COMPANY, number: 'A-403' } })).toBeNull();

    const transfer = await service.create(
      actor,
      COMPANY,
      {
        ...draft('A-404', [{ assetId: assetIds.computer!, position: 1 }]),
        kind: 'v4',
        previousUserId: assetIds.employee!,
      },
      META,
    );
    await expect(
      service.update(
        actor,
        COMPANY,
        transfer.id,
        { version: transfer.version, previousUserId: assetIds.employee2! },
        META,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    const kept = await service.get(actor, COMPANY, transfer.id);
    expect(kept.previousUser?.id).toBe(assetIds.employee);
    expect(kept.items[0]?.assetId).toBe(assetIds.computer);

    const issue = await service.create(
      actor,
      COMPANY,
      {
        ...draft('A-405', [{ assetId: assetIds.office!, position: 1 }]),
        kind: 'v2',
      },
      META,
    );
    expect(issue.items[0]?.assetId).toBe(assetIds.office);
  });

  it('rejects an item whose asset or destination belongs to another company at the database', async () => {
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
    await expect(
      prisma.$executeRaw`
        INSERT INTO act_items (company_id, act_id, position, asset_id, expected_version, destination_id)
        VALUES (
          CAST(${COMPANY} AS uuid),
          CAST(${created.id} AS uuid),
          1,
          CAST(${assetIds.computer!} AS uuid),
          1,
          CAST(${assetIds.foreign!} AS uuid)
        )
      `,
    ).rejects.toThrow(/destination is outside the act company/);
  });
});
