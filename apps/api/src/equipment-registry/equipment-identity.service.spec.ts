import { ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import type { AuthedUser } from '../common/current-user.decorator.js';
import { EquipmentIdentityService } from './equipment-identity.service.js';
import type { RegistryReceipt } from './equipment-registry.client.js';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const ASSET = '22222222-2222-4222-8222-222222222222';
const ACTOR_A = '33333333-3333-4333-8333-333333333333';
const ACTOR_B = '44444444-4444-4444-8444-444444444444';
const RECEIPT_ID = '55555555-5555-4555-8555-555555555555';
const UPDATED = '2026-12-16T00:00:00.000Z';

function user(id: string, extra: Partial<AuthedUser> = {}): AuthedUser {
  return {
    id,
    email: 'operator@example.com',
    role: 'OPERATOR',
    globalAccess: 'FULL',
    platformCapabilities: [],
    sessionId: 'session-1',
    mfaEnforcementCompletedAt: new Date(UPDATED),
    mfaPending: false,
    passwordAccess: { byDefault: false, allowCompanyIds: [], denyCompanyIds: [] },
    ...extra,
  };
}

function receipt(actorUserId = ACTOR_A): RegistryReceipt {
  return {
    id: RECEIPT_ID,
    code: 'IT-00042',
    companyId: COMPANY,
    assetId: ASSET,
    actorUserId,
    actorKind: 'user',
    confirmedAt: UPDATED,
  };
}

function setup() {
  const audits = new Map<string, { id: string; actorId: string | null; action: string }>();
  const findFirst = jest.fn() as jest.Mock;
  findFirst.mockResolvedValue({
    id: ASSET,
    companyId: COMPANY,
    archivedAt: null,
    updatedAt: new Date(UPDATED),
    assetLayout: { slug: 'computer', fields: [{ slug: 'inventory_no', archivedAt: null }] },
  });
  const asset = { findFirst };
  const assetFieldValue = {
    findMany: jest.fn(async (_query: { where: { assetField: { archivedAt: null; assetLayoutId: string } } }) => [
      { value: 'it-00042', assetField: { slug: 'inventory_no' } },
      { value: 'Model X', assetField: { slug: 'model' } },
      { value: 'SN-1', assetField: { slug: 'serial' } },
    ]),
  };
  const auditLog = {
    findUnique: jest.fn(async ({ where }: { where: { id: string } }) => audits.get(where.id) ?? null),
  };
  const tx = {
    $queryRaw: jest.fn(),
    asset,
    assetFieldValue,
    auditLog,
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id })),
    },
  };
  let chain = Promise.resolve();
  const prisma = {
    asset,
    assetFieldValue,
    auditLog,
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
    can: jest.fn(async (_user: AuthedUser, _action: string, target: { companyId?: string }) => ({
      allowed: target.companyId === COMPANY,
    })) as jest.Mock,
  };
  let phase: 'missing' | 'pending' | 'verified' | 'conflict' | 'down' = 'missing';
  let primary = true;
  let stored: RegistryReceipt | null = null;
  const registry = {
    status: jest.fn(async () => {
      if (phase === 'down') return { ok: false as const, kind: 'down' as const };
      return {
        ok: true as const,
        relation: phase,
        primary: phase === 'verified' && primary,
        receipt: phase === 'verified' ? stored : null,
      };
    }),
    reserve: jest.fn(async () => {
      if (phase === 'conflict') return { ok: false as const, kind: 'conflict' as const };
      if (phase === 'down') return { ok: false as const, kind: 'down' as const };
      phase = 'pending';
      return { ok: true as const };
    }),
    byTarget: jest.fn(async () => ({ ok: true as const, code: null as string | null })),
    confirm: jest.fn(async (_target: unknown, actorUserId: string) => {
      if (phase === 'conflict') return { ok: false as const, kind: 'conflict' as const };
      if (phase === 'down') return { ok: false as const, kind: 'down' as const };
      const changed = !stored;
      stored = receipt(actorUserId);
      phase = 'verified';
      primary = true;
      return { ok: true as const, changed, primary: true, receipt: stored };
    }),
  };
  const audit = {
    logWithClient: jest.fn(async (_tx: unknown, entry: { id: string; actorId: string | null; action: string }) => {
      if (audits.has(entry.id)) throw new Error('duplicate audit id');
      const row = {
        id: entry.id,
        actorId: entry.actorId,
        action: entry.action,
        entityType: 'Asset',
        entityId: ASSET,
        companyId: COMPANY,
        ip: null,
        userAgent: null,
        createdAt: new Date(UPDATED),
        before: null,
        after: { code: 'IT-00042', state: 'verified' },
      };
      audits.set(entry.id, row);
      return row;
    }),
    dispatch: jest.fn(),
  };
  const service = new EquipmentIdentityService(prisma as never, permissions as never, audit as never, registry as never);
  return { service, prisma, permissions, registry, audit, audits, asset, assetFieldValue, tx, setPhase: (next: typeof phase) => { phase = next; }, setStored: (next: RegistryReceipt | null) => { stored = next; } };
}

const input = { updatedAt: UPDATED, acknowledged: true as const };

describe('equipment identity confirmation', () => {
  it('does not call the registry for an archived or non-applicable layout', async () => {
    const { service, registry, asset } = setup();
    asset.findFirst.mockResolvedValueOnce({
      id: ASSET,
      companyId: COMPANY,
      archivedAt: new Date(UPDATED),
      updatedAt: new Date(UPDATED),
      assetLayout: { fields: [{ slug: 'inventory_no', archivedAt: null }] },
    });
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).rejects.toBeInstanceOf(HttpException);
    asset.findFirst.mockResolvedValueOnce({
      id: ASSET,
      companyId: COMPANY,
      archivedAt: null,
      updatedAt: new Date(UPDATED),
      assetLayout: { fields: [{ slug: 'model', archivedAt: null }] },
    });
    await expect(service.confirm(user(ACTOR_A), COMPANY, ASSET, input)).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'equipment_not_applicable' }),
    });
    expect(registry.status).not.toHaveBeenCalled();
    expect(registry.reserve).not.toHaveBeenCalled();
    expect(registry.confirm).not.toHaveBeenCalled();
  });

  it('applies to any layout slug with an active inventory_no field', async () => {
    const { service, registry, asset } = setup();
    asset.findFirst.mockResolvedValue({
      id: ASSET,
      companyId: COMPANY,
      archivedAt: null,
      updatedAt: new Date(UPDATED),
      assetLayout: {
        slug: 'custom_devices',
        fields: [
          { slug: 'model', archivedAt: null },
          { slug: 'inventory_no', archivedAt: null },
        ],
      },
    });
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({
      state: 'missing',
      code: 'IT-00042',
    });
    expect(registry.status).toHaveBeenCalledTimes(1);
    await expect(service.confirm(user(ACTOR_A), COMPANY, ASSET, input)).resolves.toMatchObject({
      state: 'verified',
      printReady: true,
    });
    expect(registry.reserve).toHaveBeenCalledTimes(1);
  });

  it('refuses server or nas layouts without an active inventory_no field', async () => {
    for (const slug of ['server', 'nas']) {
      const { service, registry, asset } = setup();
      asset.findFirst.mockResolvedValue({
        id: ASSET,
        companyId: COMPANY,
        archivedAt: null,
        updatedAt: new Date(UPDATED),
        assetLayout: {
          slug,
          fields: [
            { slug: 'inventory_no', archivedAt: new Date(UPDATED) },
            { slug: 'model', archivedAt: null },
          ],
        },
      });
      await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'equipment_not_applicable' }),
      });
      await expect(service.confirm(user(ACTOR_A), COMPANY, ASSET, input)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'equipment_not_applicable' }),
      });
      expect(registry.status).not.toHaveBeenCalled();
      expect(registry.reserve).not.toHaveBeenCalled();
    }
  });

  it('reads missing, pending, verified, conflict and unavailable without reserving', async () => {
    const { service, registry, setPhase } = setup();
    setPhase('missing');
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({
      state: 'missing',
      code: 'IT-00042',
      printReady: false,
      model: 'Model X',
      serial: 'SN-1',
    });
    setPhase('pending');
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({ state: 'pending' });
    setPhase('conflict');
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({ state: 'conflict', printReady: false });
    setPhase('verified');
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({
      state: 'verified',
      printReady: true,
      auditPending: false,
    });
    setPhase('down');
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({ state: 'unavailable', code: 'IT-00042' });
    expect(registry.reserve).not.toHaveBeenCalled();
    expect(registry.confirm).not.toHaveBeenCalled();
    const body = await service.read(user(ACTOR_A), COMPANY, ASSET);
    expect(JSON.stringify(body)).not.toContain(RECEIPT_ID);
  });

  it('refuses another company and a missing asset before any registry call', async () => {
    const { service, registry, permissions, asset } = setup();
    permissions.can.mockResolvedValueOnce({ allowed: false, reason: 'no membership' });
    await expect(service.confirm(user(ACTOR_A), COMPANY, ASSET, input)).rejects.toBeInstanceOf(ForbiddenException);
    asset.findFirst.mockResolvedValueOnce(null);
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).rejects.toBeInstanceOf(NotFoundException);
    expect(registry.status).not.toHaveBeenCalled();
  });

  it('does not reserve when the card changed or the number is empty', async () => {
    const { service, registry, assetFieldValue } = setup();
    await expect(
      service.confirm(user(ACTOR_A), COMPANY, ASSET, { ...input, updatedAt: '2026-12-17T00:00:00.000Z' }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ error: 'asset_changed' }) });
    assetFieldValue.findMany.mockResolvedValue([
      { value: '   ', assetField: { slug: 'inventory_no' } },
      { value: 'Model X', assetField: { slug: 'model' } },
    ]);
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({ codeError: 'empty' });
    expect(registry.reserve).not.toHaveBeenCalled();
    expect(registry.status).not.toHaveBeenCalled();
  });

  it('reserves a free number only after the locked card still matches', async () => {
    const { service, registry, audit, tx } = setup();
    const result = await service.confirm(user(ACTOR_A), COMPANY, ASSET, input);
    expect(result).toMatchObject({ state: 'verified', printReady: true, replayed: false });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(registry.reserve).toHaveBeenCalledTimes(1);
    expect(registry.confirm).toHaveBeenCalledWith(expect.objectContaining({ code: 'IT-00042' }), ACTOR_A);
    expect(audit.logWithClient).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: RECEIPT_ID,
        actorId: ACTOR_A,
        action: 'asset.equipment.confirm',
        after: { code: 'IT-00042', state: 'verified', confirmedAt: UPDATED },
      }),
    );
    expect(audit.dispatch).toHaveBeenCalledTimes(1);
  });

  it('projects a failed audit once for the original actor and ignores the retrying user', async () => {
    const { service, registry, audit, audits } = setup();
    audit.logWithClient.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(service.confirm(user(ACTOR_A), COMPANY, ASSET, input)).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'equipment_uncertain' }),
    });
    expect(registry.confirm).toHaveBeenCalledTimes(1);
    expect(audits.size).toBe(0);

    const viewed = await service.read(user(ACTOR_B), COMPANY, ASSET);
    expect(viewed).toMatchObject({ state: 'verified', printReady: true, auditPending: true });
    expect(audit.logWithClient).toHaveBeenCalledTimes(1);

    const restored = await service.confirm(user(ACTOR_B), COMPANY, ASSET, input);
    expect(restored.replayed).toBe(true);
    expect(registry.confirm).toHaveBeenCalledTimes(1);
    expect(registry.reserve).toHaveBeenCalledTimes(1);
    expect(audit.logWithClient).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: RECEIPT_ID,
        actorId: ACTOR_A,
        after: { code: 'IT-00042', state: 'verified', confirmedAt: UPDATED },
      }),
    );
    expect(audits.get(RECEIPT_ID)?.actorId).toBe(ACTOR_A);

    audit.logWithClient.mockClear();
    audit.dispatch.mockClear();
    const again = await service.confirm(user(ACTOR_B), COMPANY, ASSET, input);
    expect(again.replayed).toBe(true);
    expect(audit.logWithClient).not.toHaveBeenCalled();
    expect(audit.dispatch).not.toHaveBeenCalled();
    expect(audits.size).toBe(1);
    await expect(service.read(user(ACTOR_B), COMPANY, ASSET)).resolves.toMatchObject({
      state: 'verified',
      auditPending: false,
    });
  });

  it('serializes two overlapping confirms into one receipt projection', async () => {
    const { service, registry, audits } = setup();
    const [first, second] = await Promise.all([
      service.confirm(user(ACTOR_A), COMPANY, ASSET, input),
      service.confirm(user(ACTOR_B), COMPANY, ASSET, input),
    ]);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(registry.confirm).toHaveBeenCalledTimes(1);
    expect(audits.size).toBe(1);
    expect(audits.get(RECEIPT_ID)?.actorId).toBe(ACTOR_A);
  });

  it('leaves a legacy verified identity without a new audit row', async () => {
    const { service, registry, audit, setPhase, setStored } = setup();
    setPhase('verified');
    setStored(null);
    const result = await service.confirm(user(ACTOR_B), COMPANY, ASSET, input);
    expect(result).toMatchObject({ state: 'verified', replayed: true });
    expect(registry.confirm).not.toHaveBeenCalled();
    expect(registry.reserve).not.toHaveBeenCalled();
    expect(audit.logWithClient).not.toHaveBeenCalled();
  });

  it('does not rebind a conflicting number', async () => {
    const { service, registry, audit, setPhase } = setup();
    setPhase('conflict');
    await expect(service.confirm(user(ACTOR_A), COMPANY, ASSET, input)).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'equipment_conflict' }),
    });
    expect(registry.reserve).not.toHaveBeenCalled();
    expect(registry.confirm).not.toHaveBeenCalled();
    expect(audit.logWithClient).not.toHaveBeenCalled();
  });

  it('refuses an API key even if it passed the permission check', async () => {
    const { service, registry } = setup();
    const key = user(ACTOR_A, { apiKeyId: '66666666-6666-4666-8666-666666666666' });
    await expect(service.read(key, COMPANY, ASSET)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.confirm(key, COMPANY, ASSET, input)).rejects.toBeInstanceOf(ForbiddenException);
    expect(registry.status).not.toHaveBeenCalled();
    expect(registry.byTarget).not.toHaveBeenCalled();
  });

  it('refuses a client user before hidden fields or the registry are read', async () => {
    const { service, registry, assetFieldValue } = setup();
    assetFieldValue.findMany.mockResolvedValue([
      { value: 'SECRET-INV', assetField: { slug: 'inventory_no' } },
      { value: 'SECRET-MODEL', assetField: { slug: 'model' } },
      { value: 'SECRET-SERIAL', assetField: { slug: 'serial' } },
    ]);
    const client = user(ACTOR_A, { role: 'CLIENT_USER' });
    await expect(service.read(client, COMPANY, ASSET)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.confirm(client, COMPANY, ASSET, input)).rejects.toBeInstanceOf(ForbiddenException);
    expect(assetFieldValue.findMany).not.toHaveBeenCalled();
    expect(registry.status).not.toHaveBeenCalled();
    expect(registry.byTarget).not.toHaveBeenCalled();
    expect(registry.reserve).not.toHaveBeenCalled();
    expect(registry.confirm).not.toHaveBeenCalled();
  });

  it('does not treat an archived layout field as the current number', async () => {
    const { service, asset, assetFieldValue } = setup();
    const layoutId = '99999999-9999-4999-8999-999999999999';
    const otherLayout = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    asset.findFirst.mockResolvedValue({
      id: ASSET,
      companyId: COMPANY,
      archivedAt: null,
      updatedAt: new Date(UPDATED),
      assetLayoutId: layoutId,
      assetLayout: { slug: 'computer', fields: [{ slug: 'inventory_no', archivedAt: null }] },
    });
    const rows = [
      { value: 'OLD-ARCHIVED', slug: 'inventory_no', archivedAt: new Date(UPDATED), assetLayoutId: layoutId },
      { value: 'it-00007', slug: 'inventory_no', archivedAt: null, assetLayoutId: layoutId },
      { value: 'OTHER-LAYOUT', slug: 'inventory_no', archivedAt: null, assetLayoutId: otherLayout },
      { value: 'Live model', slug: 'model', archivedAt: null, assetLayoutId: layoutId },
      { value: 'OLD-MODEL', slug: 'model', archivedAt: new Date(UPDATED), assetLayoutId: layoutId },
      { value: 'SN-LIVE', slug: 'serial', archivedAt: null, assetLayoutId: layoutId },
    ];
    assetFieldValue.findMany.mockImplementation(async (query: { where: { assetField: { archivedAt: null; assetLayoutId: string } } }) => {
      const field = query.where.assetField;
      return rows
        .filter((row) => row.archivedAt === field.archivedAt && row.assetLayoutId === field.assetLayoutId)
        .map((row) => ({ value: row.value, assetField: { slug: row.slug } }));
    });
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({
      code: 'IT-00007',
      model: 'Live model',
      serial: 'SN-LIVE',
    });
  });

  it('does not reserve a free replacement when this asset already has a confirmed number', async () => {
    const { service, registry, audit } = setup();
    registry.byTarget.mockResolvedValue({ ok: true, code: 'IT-00001' });
    await expect(service.read(user(ACTOR_A), COMPANY, ASSET)).resolves.toMatchObject({
      state: 'conflict',
      code: 'IT-00042',
      printReady: false,
    });
    await expect(service.confirm(user(ACTOR_A), COMPANY, ASSET, input)).rejects.toMatchObject({
      response: expect.objectContaining({ error: 'equipment_conflict' }),
    });
    expect(registry.status).not.toHaveBeenCalled();
    expect(registry.reserve).not.toHaveBeenCalled();
    expect(registry.confirm).not.toHaveBeenCalled();
    expect(audit.logWithClient).not.toHaveBeenCalled();
  });
});
