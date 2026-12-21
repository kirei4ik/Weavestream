import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthedUser } from '../common/current-user.decorator.js';
import { EquipmentLabelService } from './equipment-label.service.js';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const ASSET = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const T0 = '2026-12-16T10:00:00.000Z';
const T1 = '2026-12-16T11:00:00.000Z';

function user(extra: Partial<AuthedUser> = {}): AuthedUser {
  return {
    id: ACTOR,
    email: 'operator@example.com',
    role: 'OPERATOR',
    globalAccess: 'FULL',
    platformCapabilities: [],
    sessionId: 'session-1',
    mfaEnforcementCompletedAt: new Date(T0),
    mfaPending: false,
    passwordAccess: { byDefault: false, allowCompanyIds: [], denyCompanyIds: [] },
    ...extra,
  };
}

const META = { ip: '127.0.0.1', userAgent: 'equipment-label-spec' };

function setup(over: {
  layoutSlug?: string;
  archivedAt?: Date | null;
  fieldSlugs?: string[];
  archivedFieldSlugs?: string[];
  values?: Record<string, unknown>;
  allowed?: boolean;
  updatedAt?: Date;
} = {}) {
  const fieldSlugs = over.fieldSlugs ?? [
    'inventory_no',
    'label_status',
    'printed_at',
    'applied_at',
    'label_actor',
  ];
  const state = {
    updatedAt: over.updatedAt ?? new Date(T0),
    values: new Map<string, unknown>(Object.entries(over.values ?? {})),
  };
  const audits: Array<Record<string, unknown>> = [];
  const updates: Array<Record<string, unknown>> = [];
  const fields = fieldSlugs.map((slug, i) => ({
    id: `field-${i}`,
    slug,
    name: slug,
    fieldType: slug === 'label_status' ? 'DROPDOWN' : slug.endsWith('_at') ? 'DATETIME' : 'TEXT',
    options: {},
    archivedAt: over.archivedFieldSlugs?.includes(slug) ? new Date(T0) : null,
  }));
  const assetRow = () => ({
    id: ASSET,
    companyId: COMPANY,
    archivedAt: over.archivedAt ?? null,
    updatedAt: state.updatedAt,
    assetLayout: { slug: over.layoutSlug ?? 'computer', fields },
    fieldValues: [...state.values.entries()].map(([slug, value]) => ({
      value,
      assetField: { slug },
    })),
  });
  const tx = {
    $queryRaw: jest.fn(async () => []),
    asset: {
      findFirst: jest.fn(async (args: { select?: { updatedAt?: boolean } }) =>
        args.select?.updatedAt
          ? { updatedAt: state.updatedAt }
          : assetRow(),
      ),
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: 'Actual Operator',
        email: 'operator@example.com',
      })),
    },
  };
  let chain = Promise.resolve();
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => {
      const run = chain.then(() => fn(tx));
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    }),
  };
  const permissions = {
    can: jest.fn(async () => ({ allowed: over.allowed ?? true })),
  };
  const assets = {
    updateWithinLabel: jest.fn(async (_tx, _actor, _company, _id, input: { fieldValues: Record<string, unknown> }) => {
      updates.push(input.fieldValues);
      for (const [slug, value] of Object.entries(input.fieldValues)) {
        if (value === null) state.values.delete(slug);
        else state.values.set(slug, value);
      }
      state.updatedAt = new Date(T1);
    }),
  };
  const audit = {
    logWithClient: jest.fn(async (_tx, entry: Record<string, unknown>) => {
      audits.push(entry);
      return { id: `audit-${audits.length}`, ...entry };
    }),
    dispatch: jest.fn(),
  };
  const service = new EquipmentLabelService(
    prisma as never,
    permissions as never,
    assets as never,
    audit as never,
  );
  return { service, prisma, tx, permissions, assets, audit, audits, updates, state };
}

describe('EquipmentLabelService', () => {
  it('refuses readonly, client, contractor and programmatic principals before any write', async () => {
    const denied = setup({ allowed: false });
    await expect(
      denied.service.update(user(), COMPANY, ASSET, { action: 'confirm_print', expectedUpdatedAt: T0 }, META),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(denied.prisma.$transaction).not.toHaveBeenCalled();

    for (const actor of [
      user({ role: 'CLIENT_USER' }),
      user({ role: 'CONTRACTOR' }),
      user({ apiKeyId: 'key-1' }),
      user({ mcpConnectionId: 'mcp-1' }),
    ]) {
      const s = setup();
      await expect(
        s.service.update(actor, COMPANY, ASSET, { action: 'confirm_print', expectedUpdatedAt: T0 }, META),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(s.permissions.can).not.toHaveBeenCalled();
      expect(s.assets.updateWithinLabel).not.toHaveBeenCalled();
    }
  });

  it('refuses a stale card version and leaves the state and audit untouched', async () => {
    const s = setup({ updatedAt: new Date(T1) });
    await expect(
      s.service.update(user(), COMPANY, ASSET, { action: 'confirm_print', expectedUpdatedAt: T0 }, META),
    ).rejects.toMatchObject({ response: expect.objectContaining({ error: 'asset_changed' }), status: 409 });
    expect(s.assets.updateWithinLabel).not.toHaveBeenCalled();
    expect(s.audits).toHaveLength(0);
    expect(s.state.values.size).toBe(0);
  });

  it('confirms printing with server date and actual session user, one audit row', async () => {
    const s = setup();
    const out = await s.service.update(
      user(),
      COMPANY,
      ASSET,
      { action: 'confirm_print', expectedUpdatedAt: T0 },
      META,
    );
    expect(out).toMatchObject({
      status: 'printed',
      printedAt: expect.any(String),
      appliedAt: null,
      confirmedBy: 'Actual Operator',
      updatedAt: T1,
      configured: true,
    });
    expect(s.assets.updateWithinLabel).toHaveBeenCalledTimes(1);
    expect(s.assets.updateWithinLabel.mock.calls[0]![4]).toEqual({
      fieldValues: {
        label_status: 'printed',
        printed_at: expect.any(String),
        applied_at: null,
        label_actor: 'Actual Operator',
      },
    });
    expect(s.audits).toHaveLength(1);
    expect(s.audits[0]).toMatchObject({
      action: 'asset.label.printed',
      entityId: ASSET,
      companyId: COMPANY,
      actorId: ACTOR,
      after: expect.objectContaining({ status: 'printed', confirmedBy: 'Actual Operator' }),
    });
    expect(s.audit.dispatch).toHaveBeenCalledTimes(1);
  });

  it('requires print before apply and handles repeated apply without a second audit row', async () => {
    const s = setup();
    await expect(
      s.service.update(user(), COMPANY, ASSET, { action: 'confirm_applied', expectedUpdatedAt: T0 }, META),
    ).rejects.toMatchObject({ response: expect.objectContaining({ error: 'label_transition_invalid' }), status: 409 });
    expect(s.audits).toHaveLength(0);

    const printed = await s.service.update(
      user(),
      COMPANY,
      ASSET,
      { action: 'confirm_print', expectedUpdatedAt: T0 },
      META,
    );
    const applied = await s.service.update(
      user(),
      COMPANY,
      ASSET,
      { action: 'confirm_applied', expectedUpdatedAt: printed.updatedAt },
      META,
    );
    expect(applied).toMatchObject({
      status: 'applied',
      appliedAt: expect.any(String),
      confirmedBy: 'Actual Operator',
    });
    expect(s.audits.map((row) => row.action)).toEqual(['asset.label.printed', 'asset.label.applied']);
    expect(s.assets.updateWithinLabel).toHaveBeenCalledTimes(2);

    const repeated = await s.service.update(
      user(),
      COMPANY,
      ASSET,
      { action: 'confirm_applied', expectedUpdatedAt: applied.updatedAt },
      META,
    );
    expect(repeated.status).toBe('applied');
    expect(repeated.appliedAt).toBe(applied.appliedAt);
    expect(s.assets.updateWithinLabel).toHaveBeenCalledTimes(2);
    expect(s.audits).toHaveLength(2);
  });

  it('propagates replacement and reprint through the label state', async () => {
    const s = setup({
      values: { label_status: 'applied', printed_at: T0, applied_at: T0, label_actor: 'Old Op' },
    });
    const replacement = await s.service.update(
      user(),
      COMPANY,
      ASSET,
      { action: 'mark_needs_replacement', expectedUpdatedAt: T0 },
      META,
    );
    expect(replacement).toMatchObject({
      status: 'needs_replacement',
      printedAt: T0,
      appliedAt: T0,
      confirmedBy: 'Actual Operator',
    });
    expect(s.audits.map((row) => row.action)).toEqual(['asset.label.replacement']);

    const reprinted = await s.service.update(
      user(),
      COMPANY,
      ASSET,
      { action: 'confirm_print', expectedUpdatedAt: replacement.updatedAt },
      META,
    );
    expect(reprinted).toMatchObject({ status: 'printed', appliedAt: null });
    expect(s.audits.map((row) => row.action)).toEqual([
      'asset.label.replacement',
      'asset.label.printed',
    ]);
  });

  it('accepts an arbitrary layout slug when it has an active inventory_no field', async () => {
    const s = setup({ layoutSlug: 'custom_devices' });
    const out = await s.service.update(
      user(),
      COMPANY,
      ASSET,
      { action: 'confirm_print', expectedUpdatedAt: T0 },
      META,
    );
    expect(out).toMatchObject({ status: 'printed', configured: true });
    expect(s.assets.updateWithinLabel).toHaveBeenCalledTimes(1);
  });

  it('refuses archived, missing or archived inventory_no, and unconfigured cards', async () => {
    const cases: Array<[Parameters<typeof setup>[0], string]> = [
      [{ archivedAt: new Date(T0) }, 'label_not_applicable'],
      [
        {
          layoutSlug: 'server',
          fieldSlugs: ['label_status', 'printed_at', 'applied_at', 'label_actor'],
        },
        'label_not_applicable',
      ],
      [
        {
          layoutSlug: 'nas',
          fieldSlugs: ['inventory_no', 'label_status', 'printed_at', 'applied_at', 'label_actor'],
          archivedFieldSlugs: ['inventory_no'],
        },
        'label_not_applicable',
      ],
      [
        {
          layoutSlug: 'custom_devices',
          fieldSlugs: ['inventory_no', 'label_status', 'printed_at'],
        },
        'label_fields_missing',
      ],
    ];
    for (const [args, error] of cases) {
      const s = setup(args);
      await expect(
        s.service.update(user(), COMPANY, ASSET, { action: 'confirm_print', expectedUpdatedAt: T0 }, META),
      ).rejects.toMatchObject({ response: expect.objectContaining({ error }), status: 409 });
      expect(s.assets.updateWithinLabel).not.toHaveBeenCalled();
      expect(s.audits).toHaveLength(0);
    }
  });

  it('returns not found for an asset outside the company scope', async () => {
    const s = setup();
    s.tx.asset.findFirst.mockResolvedValueOnce(null as never);
    await expect(
      s.service.update(user(), COMPANY, ASSET, { action: 'confirm_print', expectedUpdatedAt: T0 }, META),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
