import { ForbiddenException } from '@nestjs/common';
import { LABEL_FIELD_SLUGS, LABEL_STATUS_CHOICES } from '@weavestream/shared';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditLogService } from '../audit/audit.service.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import { FieldTypesRegistry } from '../field-types/field-types.registry.js';
import { FULL_PASSWORD_ACCESS } from '../passwords/password-access-policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { PermissionService } from '../rbac/permission.service.js';
import { RelationsService } from '../relations/relations.service.js';
import { SearchIndexService } from '../search/search-index.service.js';
import { AssetsService } from './assets.service.js';
import { EquipmentLabelService } from './equipment-label.service.js';

/**
 * Label filter and explicit label commands on real PostgreSQL. Opt-in:
 *   WEAVESTREAM_RUN_DB_INTEGRATION_TESTS=1 pnpm --filter @weavestream/api test equipment-label.db
 * Point DATABASE_URL at a disposable database, never the stand one.
 */
const describeIfDb =
  process.env.WEAVESTREAM_RUN_DB_INTEGRATION_TESTS === '1' ? describe : describe.skip;

const id = (suffix: string) => `cb2a0000-0000-4000-8000-${suffix.padStart(12, '0')}`;

const COMPANY = id('c001');
const OTHER_COMPANY = id('c002');
const LAYOUT = id('d001');
const OPERATOR_ID = id('a001');
const ROUND = id('n001');

const F = {
  inventoryNo: id('f001'),
  model: id('f002'),
  checkStatus: id('f003'),
  labelStatus: id('f004'),
  printedAt: id('f005'),
  appliedAt: id('f006'),
  labelActor: id('f007'),
};

const A = {
  old: id('b001'),
  empty: id('b002'),
  spaces: id('b003'),
  explicit: id('b004'),
  printed: id('b005'),
  applied: id('b006'),
  replacement: id('b007'),
  otherUnmarked: id('b008'),
  command: id('b009'),
  denied: id('b010'),
  directTarget: id('b011'),
};

const T0 = '2026-12-16T10:00:00.000Z';
const META = { ip: '127.0.0.1', userAgent: 'equipment-label-db-spec' };

function actor(overrides: Partial<AuthedUser> = {}): AuthedUser {
  return {
    id: OPERATOR_ID,
    email: 'equipment-label-db@example.com',
    role: 'OPERATOR',
    globalAccess: 'FULL',
    platformCapabilities: [],
    sessionId: id('s001'),
    mfaEnforcementCompletedAt: null,
    mfaPending: false,
    passwordAccess: FULL_PASSWORD_ACCESS,
    ...overrides,
  };
}

const OPERATOR = actor();
const CLIENT = actor({ id: id('a002'), role: 'CLIENT_USER', globalAccess: 'NONE' });

function sorted(values: string[]): string[] {
  return [...values].sort();
}

describeIfDb('equipment label filter and commands (DB integration)', () => {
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
    { isStarred: async () => false } as never,
    { getMany: async () => new Map() } as never,
  );
  let allow = true;
  const can = jest.fn(async () => ({ allowed: allow }));
  const permissions = { can } as unknown as PermissionService;
  const labels = new EquipmentLabelService(prisma, permissions, assets, audit);

  async function cleanup() {
    await prisma.auditLog.deleteMany({ where: { companyId: { in: [COMPANY, OTHER_COMPANY] } } });
    await prisma.asset.deleteMany({ where: { companyId: { in: [COMPANY, OTHER_COMPANY] } } });
    await prisma.assetField.deleteMany({ where: { assetLayoutId: LAYOUT } });
    await prisma.assetLayout.deleteMany({ where: { id: LAYOUT } });
    await prisma.company.deleteMany({ where: { id: { in: [COMPANY, OTHER_COMPANY] } } });
    await prisma.user.deleteMany({ where: { id: OPERATOR_ID } });
  }

  async function listedIds(
    who: AuthedUser,
    companyId: string,
    options: Parameters<AssetsService['list']>[2] = {},
  ): Promise<string[]> {
    const page = await assets.list(who, companyId, { limit: 50, ...options });
    return sorted(page.items.map((item) => item.id));
  }

  async function fieldValue(assetId: string, assetFieldId: string): Promise<unknown> {
    const row = await prisma.assetFieldValue.findUnique({
      where: { assetId_assetFieldId: { assetId, assetFieldId } },
      select: { value: true },
    });
    return row?.value ?? null;
  }

  async function labelAudits(assetId: string) {
    return prisma.auditLog.findMany({
      where: {
        companyId: COMPANY,
        entityId: assetId,
        action: { in: [AUDIT_ACTIONS.asset.labelPrinted, AUDIT_ACTIONS.asset.labelApplied] },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  beforeAll(async () => {
    await prisma.$connect();
    await cleanup();
    await prisma.company.createMany({
      data: [
        { id: COMPANY, name: 'Equipment Label Spec Co', slug: 'equipment-label-spec' },
        { id: OTHER_COMPANY, name: 'Equipment Label Other Co', slug: 'equipment-label-spec-other' },
      ],
    });
    await prisma.user.create({
      data: { id: OPERATOR_ID, name: 'Label Operator', email: 'equipment-label-db@example.com' },
    });
    await prisma.assetLayout.create({
      data: {
        id: LAYOUT,
        name: 'Equipment Label Spec Devices',
        slug: 'equipment-label-spec-devices',
        icon: 'laptop',
        color: '#0d7d72',
        fields: {
          create: [
            {
              id: F.inventoryNo,
              name: 'Inventory number',
              slug: 'inventory_no',
              fieldType: 'TEXT',
              position: 0,
              isPrimary: true,
              visibleToClients: false,
              showInTable: true,
            },
            {
              id: F.model,
              name: 'Model',
              slug: 'model',
              fieldType: 'TEXT',
              position: 1,
              visibleToClients: false,
              showInTable: true,
            },
            {
              id: F.checkStatus,
              name: 'Check status',
              slug: 'check_status',
              fieldType: 'TEXT',
              position: 2,
            },
            {
              id: F.labelStatus,
              name: 'Label status',
              slug: 'label_status',
              fieldType: 'DROPDOWN',
              position: 3,
              visibleToClients: false,
              options: {
                allowOther: false,
                choices: LABEL_STATUS_CHOICES.map((choice) => ({ ...choice })),
              },
            },
            {
              id: F.printedAt,
              name: 'Printed at',
              slug: 'printed_at',
              fieldType: 'DATETIME',
              position: 4,
              visibleToClients: false,
            },
            {
              id: F.appliedAt,
              name: 'Applied at',
              slug: 'applied_at',
              fieldType: 'DATETIME',
              position: 5,
              visibleToClients: false,
            },
            {
              id: F.labelActor,
              name: 'Confirmed by',
              slug: 'label_actor',
              fieldType: 'TEXT',
              position: 6,
              visibleToClients: false,
            },
          ],
        },
      },
    });
    await prisma.asset.createMany({
      data: [
        { id: A.old, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Old card without values' },
        { id: A.empty, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Empty label' },
        { id: A.spaces, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Whitespace label' },
        { id: A.explicit, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Explicit unmarked' },
        { id: A.printed, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Printed card' },
        { id: A.applied, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Applied card' },
        { id: A.replacement, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Replacement card' },
        { id: A.otherUnmarked, companyId: OTHER_COMPANY, assetLayoutId: LAYOUT, name: 'Other company unmarked' },
        {
          id: A.command,
          companyId: COMPANY,
          assetLayoutId: LAYOUT,
          name: 'Command card',
          createdAt: new Date('2020-01-01T00:00:00.000Z'),
          updatedAt: new Date('2020-01-01T00:00:00.000Z'),
        },
        { id: A.denied, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Denied card' },
        { id: A.directTarget, companyId: COMPANY, assetLayoutId: LAYOUT, name: 'Direct target card' },
      ],
    });
    const v = (assetId: string, assetFieldId: string, value: unknown) => ({
      companyId: assetId === A.otherUnmarked ? OTHER_COMPANY : COMPANY,
      assetId,
      assetFieldId,
      value: value as never,
    });
    await prisma.assetFieldValue.createMany({
      data: [
        v(A.empty, F.labelStatus, ''),
        v(A.spaces, F.labelStatus, '   '),
        v(A.explicit, F.labelStatus, 'unmarked'),
        v(A.explicit, F.labelActor, 'Hidden Actor Marker'),
        v(A.printed, F.labelStatus, 'printed'),
        v(A.printed, F.printedAt, T0),
        v(A.printed, F.labelActor, 'Operator One'),
        v(A.applied, F.labelStatus, 'applied'),
        v(A.applied, F.printedAt, T0),
        v(A.applied, F.appliedAt, T0),
        v(A.replacement, F.labelStatus, 'needs_replacement'),
        v(A.otherUnmarked, F.labelStatus, 'unmarked'),
        v(A.command, F.inventoryNo, 'INV-CMD'),
        v(A.command, F.model, 'ThinkPad'),
        v(A.command, F.checkStatus, 'ready'),
        v(A.denied, F.inventoryNo, 'INV-DENY'),
        v(A.denied, F.checkStatus, 'ready'),
        v(A.directTarget, F.inventoryNo, 'INV-ORIG'),
        v(A.directTarget, F.model, 'Original'),
        v(A.directTarget, F.checkStatus, 'stable'),
        v(A.directTarget, F.labelStatus, 'printed'),
        v(A.directTarget, F.printedAt, T0),
        v(A.directTarget, F.labelActor, 'Old Op'),
      ],
    });
    await prisma.inventoryRound.create({
      data: {
        id: ROUND,
        companyId: COMPANY,
        operatorId: OPERATOR_ID,
        locationName: 'Stock',
        snapshot: {
          location: { id: id('l001'), name: 'Stock' },
          items: [],
        } as never,
        version: 1,
      },
    });
  }, 120_000);

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it('finds old, empty and explicit unmarked cards only in the company', async () => {
    const expected = sorted([A.old, A.empty, A.spaces, A.explicit, A.command, A.denied]);
    expect(await listedIds(OPERATOR, COMPANY, { fieldFilters: { label_status: 'unmarked' } })).toEqual(
      expected,
    );
    expect(
      await listedIds(OPERATOR, COMPANY, { fieldFilters: { label_status: 'Не промаркировано' } }),
    ).toEqual(expected);
    expect(await listedIds(OPERATOR, COMPANY, { fieldFilters: { label_status: 'printed' } })).toEqual(
      sorted([A.printed, A.directTarget]),
    );
    expect(await listedIds(OPERATOR, OTHER_COMPANY, { fieldFilters: { label_status: 'unmarked' } })).toEqual([
      A.otherUnmarked,
    ]);
  });

  it('hides the label fields and their filter from client users', async () => {
    await expect(
      assets.list(CLIENT, COMPANY, { fieldFilters: { label_status: 'unmarked' } }),
    ).rejects.toMatchObject({
      response: { error: 'UnknownFilterField', slug: 'label_status' },
    });
    const page = await assets.list(CLIENT, COMPANY, {
      columnSlugs: ['label_status', 'label_actor'],
      limit: 50,
    });
    const explicit = page.items.find((item) => item.id === A.explicit);
    expect(explicit).toBeDefined();
    expect(explicit?.fieldValues).not.toHaveProperty('label_status');
    expect(explicit?.fieldValues).not.toHaveProperty('label_actor');
    expect(explicit?.fields.map((field) => field.slug)).not.toContain('label_status');
    expect(JSON.stringify(page)).not.toContain('Hidden Actor Marker');
  });

  it('refuses direct label_* writes through create and update', async () => {
    const beforeAssets = await prisma.asset.count({ where: { companyId: COMPANY } });
    const beforeAudits = await prisma.auditLog.count({ where: { companyId: COMPANY } });
    for (const slug of LABEL_FIELD_SLUGS) {
      const value = slug === 'printed_at' || slug === 'applied_at' ? T0 : 'forged';
      await expect(
        assets.create(
          OPERATOR,
          COMPANY,
          {
            assetLayoutId: LAYOUT,
            name: `Direct ${slug}`,
            fieldValues: { inventory_no: `INV-${slug}`, [slug]: value },
          },
          META,
        ),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        assets.update(
          OPERATOR,
          COMPANY,
          A.directTarget,
          { fieldValues: { inventory_no: 'INV-CHANGED', [slug]: value } },
          META,
        ),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(await prisma.asset.count({ where: { companyId: COMPANY } })).toBe(beforeAssets);
    expect(await prisma.auditLog.count({ where: { companyId: COMPANY } })).toBe(beforeAudits);
    expect(await fieldValue(A.directTarget, F.inventoryNo)).toBe('INV-ORIG');
    expect(await fieldValue(A.directTarget, F.labelStatus)).toBe('printed');
    expect(await fieldValue(A.directTarget, F.labelActor)).toBe('Old Op');
  });

  it('refuses non-staff principals and staff without asset.write before writing', async () => {
    const beforeAudits = await prisma.auditLog.count({ where: { companyId: COMPANY } });
    const initial = await prisma.asset.findUniqueOrThrow({ where: { id: A.denied } });
    const expectedUpdatedAt = initial.updatedAt.toISOString();
    can.mockClear();
    for (const denied of [
      actor({ role: 'CLIENT_USER', globalAccess: 'NONE' }),
      actor({ role: 'CONTRACTOR' }),
      actor({ apiKeyId: id('k001') }),
      actor({ mcpConnectionId: id('m001') }),
    ]) {
      await expect(
        labels.update(
          denied,
          COMPANY,
          A.denied,
          { action: 'confirm_print', expectedUpdatedAt },
          META,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(can).not.toHaveBeenCalled();

    allow = false;
    await expect(
      labels.update(
        OPERATOR,
        COMPANY,
        A.denied,
        { action: 'confirm_print', expectedUpdatedAt },
        META,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(can).toHaveBeenCalledTimes(1);
    allow = true;

    expect(await prisma.auditLog.count({ where: { companyId: COMPANY } })).toBe(beforeAudits);
    expect(await fieldValue(A.denied, F.labelStatus)).toBeNull();
  });

  it('confirms print and apply once per change without touching check_status or inventory history', async () => {
    const roundBefore = await prisma.inventoryRound.findUniqueOrThrow({ where: { id: ROUND } });
    const initial = await prisma.asset.findUniqueOrThrow({ where: { id: A.command } });
    const initialUpdatedAt = initial.updatedAt.toISOString();

    await expect(
      labels.update(
        OPERATOR,
        COMPANY,
        A.command,
        { action: 'confirm_applied', expectedUpdatedAt: initialUpdatedAt },
        META,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ error: 'label_transition_invalid' }),
    });
    expect(await labelAudits(A.command)).toHaveLength(0);

    const printed = await labels.update(
      OPERATOR,
      COMPANY,
      A.command,
      { action: 'confirm_print', expectedUpdatedAt: initialUpdatedAt },
      META,
    );
    expect(printed).toMatchObject({
      status: 'printed',
      printedAt: expect.any(String),
      appliedAt: null,
      confirmedBy: 'Label Operator',
      configured: true,
    });
    let audits = await labelAudits(A.command);
    expect(audits.map((row) => row.action)).toEqual([AUDIT_ACTIONS.asset.labelPrinted]);
    expect(audits[0]).toMatchObject({
      actorId: OPERATOR_ID,
      entityType: 'Asset',
      ip: META.ip,
      userAgent: META.userAgent,
      before: expect.objectContaining({ status: 'unmarked' }),
      after: expect.objectContaining({ status: 'printed', confirmedBy: 'Label Operator' }),
    });
    expect(await fieldValue(A.command, F.labelStatus)).toBe('printed');
    expect(await fieldValue(A.command, F.printedAt)).toBe(printed.printedAt);
    expect(await fieldValue(A.command, F.appliedAt)).toBeNull();
    expect(await fieldValue(A.command, F.labelActor)).toBe('Label Operator');

    const versionsAfterPrint = await prisma.assetVersion.count({
      where: { assetId: A.command, companyId: COMPANY },
    });
    const repeatedPrint = await labels.update(
      OPERATOR,
      COMPANY,
      A.command,
      { action: 'confirm_print', expectedUpdatedAt: printed.updatedAt },
      META,
    );
    expect(repeatedPrint).toEqual(printed);
    expect(await labelAudits(A.command)).toHaveLength(1);
    expect(
      await prisma.assetVersion.count({ where: { assetId: A.command, companyId: COMPANY } }),
    ).toBe(versionsAfterPrint);

    await expect(
      labels.update(
        OPERATOR,
        COMPANY,
        A.command,
        { action: 'confirm_applied', expectedUpdatedAt: initialUpdatedAt },
        META,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ error: 'asset_changed' }),
    });
    expect(await labelAudits(A.command)).toHaveLength(1);
    expect(await fieldValue(A.command, F.labelStatus)).toBe('printed');

    const applied = await labels.update(
      OPERATOR,
      COMPANY,
      A.command,
      { action: 'confirm_applied', expectedUpdatedAt: printed.updatedAt },
      META,
    );
    expect(applied).toMatchObject({
      status: 'applied',
      printedAt: printed.printedAt,
      appliedAt: expect.any(String),
      confirmedBy: 'Label Operator',
      configured: true,
    });
    audits = await labelAudits(A.command);
    expect(audits.map((row) => row.action)).toEqual([
      AUDIT_ACTIONS.asset.labelPrinted,
      AUDIT_ACTIONS.asset.labelApplied,
    ]);
    expect(await fieldValue(A.command, F.appliedAt)).toBe(applied.appliedAt);

    const repeatedApply = await labels.update(
      OPERATOR,
      COMPANY,
      A.command,
      { action: 'confirm_applied', expectedUpdatedAt: applied.updatedAt },
      META,
    );
    expect(repeatedApply).toEqual(applied);
    expect(await labelAudits(A.command)).toHaveLength(2);

    expect(await fieldValue(A.command, F.inventoryNo)).toBe('INV-CMD');
    expect(await fieldValue(A.command, F.model)).toBe('ThinkPad');
    expect(await fieldValue(A.command, F.checkStatus)).toBe('ready');
    expect(await prisma.inventoryRound.findUniqueOrThrow({ where: { id: ROUND } })).toEqual(
      roundBefore,
    );
    expect(
      await prisma.auditLog.count({
        where: { companyId: COMPANY, entityId: A.command, action: 'asset.update' },
      }),
    ).toBe(0);
  });
});
