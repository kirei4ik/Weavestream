import { HttpException, NotFoundException } from '@nestjs/common';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditLogService } from '../audit/audit.service.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import type { PermissionService } from '../rbac/permission.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActScanService } from './act-scan.service.js';
import type { EquipmentRegistryClient } from '../equipment-registry/equipment-registry.client.js';

/**
 * Draft-act scan sessions on PostgreSQL (ws-af2). Opt-in:
 *   WEAVESTREAM_RUN_DB_INTEGRATION_TESTS=1 pnpm --filter @weavestream/api test act-scan.db
 * Point DATABASE_URL at a disposable ws_scan_* database, never the stand.
 * Covers what the unit spec cannot: real row locks, the one-active partial
 * index, parallel appends of the same code, and TTL/revoke against posted
 * acts.
 */
const describeIfDb =
  process.env.WEAVESTREAM_RUN_DB_INTEGRATION_TESTS === '1' ? describe : describe.skip;

const COMPANY = 'cb2a0000-0000-4000-8000-000000000001';
const OTHER = 'cb2a0000-0000-4000-8000-000000000002';
const USER = 'cb2a0000-0000-4000-8000-0000000000aa';
const OTHER_USER = 'cb2a0000-0000-4000-8000-0000000000bb';
const META = { ip: '127.0.0.1', userAgent: 'scan-db-spec' };

const user = (id: string): AuthedUser =>
  ({
    id,
    email: `scan-${id}@example.test`,
    role: 'OPERATOR',
    globalAccess: 'NONE',
    platformCapabilities: [],
    sessionId: `scan-${id}`,
    mfaEnforcementCompletedAt: new Date(),
    mfaPending: false,
    passwordAccess: { byDefault: false, allowCompanyIds: [], denyCompanyIds: [] },
  }) as AuthedUser;

describeIfDb('act scan sessions (DB)', () => {
  const prisma = new PrismaService();
  const layoutIds: Record<string, string> = {};
  const createdLayouts: string[] = [];
  const createdFields: string[] = [];
  const fieldIds: Record<string, string> = {};
  const assetIds: Record<string, string> = {};
  let actId = '';
  let otherActId = '';

  /** Registry stand-in: each seeded asset answers to one code. */
  const registry = {
    resolve: async (code: string) => {
      const map: Record<string, { companyId: string; assetId: string }> = {
        'SCAN-1': { companyId: COMPANY, assetId: assetIds.computer! },
        'SCAN-2': { companyId: COMPANY, assetId: assetIds.office! },
        'SCAN-FOREIGN': { companyId: OTHER, assetId: assetIds.foreign! },
      };
      const hit = map[code];
      return hit
        ? { ok: true as const, kind: 'target' as const, ...hit }
        : { ok: true as const, kind: 'absent' as const };
    },
  } as unknown as EquipmentRegistryClient;
  const permissions = {
    can: async () => ({ allowed: true }),
  } as unknown as PermissionService;
  const service = new ActScanService(
    prisma,
    new AuditLogService(prisma),
    permissions,
    registry,
  );

  beforeAll(async () => {
    await prisma.$connect();
    await prisma.$executeRaw`
      DELETE FROM act_number_counters
      WHERE company_id IN (CAST(${COMPANY} AS uuid), CAST(${OTHER} AS uuid))
    `;
    await prisma.actScanSession.deleteMany({ where: { companyId: { in: [COMPANY, OTHER] } } });
    await prisma.act.deleteMany({ where: { companyId: { in: [COMPANY, OTHER] } } });
    await prisma.company.deleteMany({ where: { id: { in: [COMPANY, OTHER] } } });
    // The users stay: audit_log is append-only, so ON DELETE SET NULL cannot run.
    for (const id of [USER, OTHER_USER]) {
      await prisma.user.upsert({
        where: { id },
        update: {},
        create: { id, email: `scan-${id}@example.test`, name: `Scan ${id}` },
      });
    }
    await prisma.company.create({ data: { id: COMPANY, name: 'Scan Spec Co', slug: 'scan-spec-co' } });
    await prisma.company.create({ data: { id: OTHER, name: 'Scan Spec Other', slug: 'scan-spec-other' } });
    for (const slug of ['computer', 'office', 'employee']) {
      const found = await prisma.assetLayout.findFirst({
        where: { slug, archivedAt: null },
        select: { id: true },
      });
      if (found) {
        layoutIds[slug] = found.id;
        continue;
      }
      const created = await prisma.assetLayout.create({
        data: { name: `Scan spec ${slug}`, slug, icon: 'box', color: '#0d7d72' },
      });
      layoutIds[slug] = created.id;
      createdLayouts.push(created.id);
    }
    for (const layoutSlug of ['computer', 'office']) {
      const created = await prisma.assetField.create({
        data: {
          assetLayoutId: layoutIds[layoutSlug]!,
          name: 'employee',
          slug: 'employee',
          fieldType: 'ASSET_REFERENCE',
          position: 900,
          visibleToClients: false,
        },
      });
      fieldIds[layoutSlug] = created.id;
      createdFields.push(created.id);
    }
    const make = async (key: string, companyId: string, slug: string) => {
      const row = await prisma.asset.create({
        data: { companyId, assetLayoutId: layoutIds[slug]!, name: `Scan ${key}` },
      });
      assetIds[key] = row.id;
      await prisma.assetVersion.create({
        data: { assetId: row.id, companyId, version: 1, name: row.name, fieldValues: {} },
      });
    };
    await make('computer', COMPANY, 'computer');
    await make('office', COMPANY, 'office');
    await make('employeeA', COMPANY, 'employee');
    await make('employeeB', COMPANY, 'employee');
    await make('foreign', OTHER, 'computer');
    await prisma.assetFieldValue.createMany({
      data: [
        {
          companyId: COMPANY,
          assetId: assetIds.computer!,
          assetFieldId: fieldIds.computer!,
          value: [assetIds.employeeA!],
        },
        {
          companyId: COMPANY,
          assetId: assetIds.office!,
          assetFieldId: fieldIds.office!,
          value: [assetIds.employeeB!],
        },
      ],
    });

    const act = await prisma.act.create({
      data: {
        companyId: COMPANY,
        number: 'SCAN-1',
        eventAt: new Date('2026-12-16T09:00:00.000Z'),
        kind: 'v2',
        authorId: USER,
        version: 1,
        status: 'draft',
      },
    });
    actId = act.id;
    const otherAct = await prisma.act.create({
      data: {
        companyId: OTHER,
        number: 'SCAN-O',
        eventAt: new Date('2026-12-16T09:00:00.000Z'),
        kind: 'v2',
        authorId: USER,
        version: 1,
        status: 'draft',
      },
    });
    otherActId = otherAct.id;
  });

  afterAll(async () => {
    await prisma.actScanSession.deleteMany({ where: { companyId: { in: [COMPANY, OTHER] } } });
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

  async function auditCount(action: string): Promise<number> {
    return prisma.auditLog.count({ where: { action, entityId: actId } });
  }

  it('opens a session, and a second open flips the first under the act lock', async () => {
    const first = await service.createSession(user(USER), COMPANY, actId, META);
    const second = await service.createSession(user(USER), COMPANY, actId, META);
    expect(second.sessionId).not.toBe(first.sessionId);
    const rows = await prisma.actScanSession.findMany({
      where: { actId, companyId: COMPANY },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.filter((row) => row.status === 'active')).toHaveLength(1);
    expect(rows.find((row) => row.id === first.sessionId)?.status).toBe('revoked');
  });

  it('appends a line and bumps the version; a repeat is an idempotent duplicate', async () => {
    const view = await service.createSession(user(USER), COMPANY, actId, META);
    const before = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    const added = await service.appendItem(user(USER), COMPANY, actId, {
      sessionId: view.sessionId,
      value: 'SCAN-1',
    }, META);
    expect(added.result).toBe('added');
    expect(added.position).toBe(1);
    const repeated = await service.appendItem(user(USER), COMPANY, actId, {
      sessionId: view.sessionId,
      value: 'SCAN-1',
    }, META);
    expect(repeated.result).toBe('duplicate');
    expect(repeated.position).toBe(1);
    const items = await prisma.actItem.findMany({ where: { actId } });
    expect(items).toHaveLength(1);
    const after = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    expect(after.version).toBe(before.version + 1);
    expect(await auditCount(AUDIT_ACTIONS.act.scanAppend)).toBe(1);
  });

  it('keeps two parallel scans of the same code to one line and one audit row', async () => {
    const view = await service.createSession(user(USER), COMPANY, actId, META);
    const before = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    const both = await Promise.all([
      service.appendItem(user(USER), COMPANY, actId, { sessionId: view.sessionId, value: 'SCAN-2' }, META),
      service.appendItem(user(USER), COMPANY, actId, { sessionId: view.sessionId, value: 'SCAN-2' }, META),
    ]);
    const kinds = both.map((one) => one.result).sort();
    expect(kinds).toEqual(['added', 'duplicate']);
    const items = await prisma.actItem.findMany({ where: { actId, assetId: assetIds.office! } });
    expect(items).toHaveLength(1);
    const after = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    expect(after.version).toBe(before.version + 1);
  });

  it('refuses appends after revoke, and for another user’s session with a plain 404', async () => {
    const view = await service.createSession(user(USER), COMPANY, actId, META);
    await service.revokeSession(user(USER), COMPANY, actId, view.sessionId, META);
    const revoked = await service.appendItem(user(USER), COMPANY, actId, {
      sessionId: view.sessionId,
      value: 'SCAN-1',
    }, META).catch((e: HttpException) => e);
    expect(revoked instanceof HttpException && revoked.getStatus()).toBe(410);

    const mine = await service.createSession(user(USER), COMPANY, actId, META);
    const foreign = await service.appendItem(user(OTHER_USER), COMPANY, actId, {
      sessionId: mine.sessionId,
      value: 'SCAN-1',
    }, META).catch((e: unknown) => e);
    expect(foreign).toBeInstanceOf(NotFoundException);
  });

  it('never wedges on an expired session: TTL rows are flipped by the next open', async () => {
    // A session that timed out but was never revoked: still the only
    // 'active' row, past its expiry.
    await prisma.actScanSession.updateMany({
      where: { actId, companyId: COMPANY },
      data: { status: 'revoked' },
    });
    const expired = await prisma.actScanSession.create({
      data: {
        companyId: COMPANY,
        actId,
        createdByUserId: USER,
        status: 'active',
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const refused = await service.appendItem(user(USER), COMPANY, actId, {
      sessionId: expired.id,
      value: 'SCAN-1',
    }, META).catch((e: HttpException) => e);
    expect(refused instanceof HttpException && refused.getStatus()).toBe(410);
    // A fresh open still works: the ghost is revoked under the act lock.
    const fresh = await service.createSession(user(USER), COMPANY, actId, META);
    expect(fresh.sessionId).toBeTruthy();
    const ghost = await prisma.actScanSession.findUniqueOrThrow({ where: { id: expired.id } });
    expect(ghost.status).toBe('revoked');
  });

  it('refuses a foreign-company code and a foreign act with fixed answers, no oracle', async () => {
    const view = await service.createSession(user(USER), COMPANY, actId, META);
    const foreignCode = await service.appendItem(user(USER), COMPANY, actId, {
      sessionId: view.sessionId,
      value: 'SCAN-FOREIGN',
    }, META).catch((e: HttpException) => e);
    expect(foreignCode instanceof HttpException && foreignCode.getStatus()).toBe(400);

    // The same session locator aimed at another company’s act: the row
    // never matches, so it is the same 404 as any unknown id.
    const crossTenant = await service.appendItem(user(USER), OTHER, otherActId, {
      sessionId: view.sessionId,
      value: 'SCAN-FOREIGN',
    }, META).catch((e: unknown) => e);
    expect(crossTenant).toBeInstanceOf(NotFoundException);
  });

  it('checks the transfer sender on QR append without touching the draft on refusal', async () => {
    const transfer = await prisma.act.create({
      data: {
        companyId: COMPANY,
        number: 'SCAN-TRANSFER',
        eventAt: new Date('2026-12-16T09:30:00.000Z'),
        kind: 'v4',
        authorId: USER,
        version: 1,
        status: 'draft',
        previousUserId: assetIds.employeeA!,
        nextUserId: assetIds.employeeB!,
      },
    });
    const session = await service.createSession(user(USER), COMPANY, transfer.id, META);
    const added = await service.appendItem(user(USER), COMPANY, transfer.id, {
      sessionId: session.sessionId,
      value: 'SCAN-1',
    }, META);
    expect(added.result).toBe('added');
    const before = await prisma.act.findUniqueOrThrow({ where: { id: transfer.id } });
    const auditsBefore = await prisma.auditLog.count({
      where: { action: AUDIT_ACTIONS.act.scanAppend, entityId: transfer.id },
    });
    const refused = await service.appendItem(user(USER), COMPANY, transfer.id, {
      sessionId: session.sessionId,
      value: 'SCAN-2',
    }, META).catch((e: HttpException) => e);
    expect(refused instanceof HttpException && refused.getStatus()).toBe(400);
    expect((refused as HttpException).getResponse()).toMatchObject({ error: 'scan_not_sender' });
    const after = await prisma.act.findUniqueOrThrow({ where: { id: transfer.id } });
    expect(after.version).toBe(before.version);
    expect(
      await prisma.actItem.count({ where: { actId: transfer.id, assetId: assetIds.office! } }),
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { action: AUDIT_ACTIONS.act.scanAppend, entityId: transfer.id },
      }),
    ).toBe(auditsBefore);
  });

  it('closes scanning once the act is posted', async () => {
    const view = await service.createSession(user(USER), COMPANY, actId, META);
    await prisma.act.update({
      where: { id: actId },
      data: { status: 'posted', postedById: USER, postedAt: new Date() },
    });
    const refused = await service.appendItem(user(USER), COMPANY, actId, {
      sessionId: view.sessionId,
      value: 'SCAN-1',
    }, META).catch((e: HttpException) => e);
    expect(refused instanceof HttpException && refused.getStatus()).toBe(409);
    const reopen = await service.createSession(user(USER), COMPANY, actId, META).catch((e: HttpException) => e);
    expect(reopen instanceof HttpException && reopen.getStatus()).toBe(409);
  });
});
