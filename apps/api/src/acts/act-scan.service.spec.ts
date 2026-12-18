import { HttpException, NotFoundException } from '@nestjs/common';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import type { AuditLogService } from '../audit/audit.service.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { PermissionService } from '../rbac/permission.service.js';
import { ActScanService } from './act-scan.service.js';
import type { EquipmentRegistryClient } from '../equipment-registry/equipment-registry.client.js';

/**
 * Unit surface of the scan session service (ws-af2): the contract checks
 * that run before any row is written, the ones that keep a repeated scan
 * idempotent, and the source-gate corrections — authorization before any
 * registry traffic, the tenant filter on every query, eligibility under
 * the row lock, and the line cap. DB-level concurrency lives in
 * `act-scan.db.spec.ts` (not re-run after the incident; awaits an
 * owner-authorized rotation).
 */

const COMPANY = 'cb220000-0000-4000-8000-000000000001';
const FOREIGN = 'cb220000-0000-4000-8000-000000000009';
const ACT = 'cb220000-0000-4000-8000-0000000000a1';
const ASSET = 'cb220000-0000-4000-8000-0000000000a2';
const SESSION = 'cb220000-0000-4000-8000-0000000000a3';
const USER = 'cb220000-0000-4000-8000-0000000000aa';
const OTHER_USER = 'cb220000-0000-4000-8000-0000000000bb';
const META = { ip: '127.0.0.1', userAgent: 'scan-spec' };

const actor = {
  id: USER,
  email: 'scan@example.test',
  role: 'OPERATOR',
  globalAccess: 'NONE',
  platformCapabilities: [],
  sessionId: 'scan-spec',
  mfaEnforcementCompletedAt: new Date(),
  mfaPending: false,
  passwordAccess: { byDefault: false, allowCompanyIds: [], denyCompanyIds: [] },
} as AuthedUser;

type ActRow = { id: string; status: string; version: number };
type SessionRow = {
  id: string;
  companyId: string;
  actId: string;
  createdByUserId: string;
  status: 'active' | 'revoked';
  expiresAt: Date;
};

function sessionRow(over: Partial<SessionRow> = {}): SessionRow {
  return {
    id: SESSION,
    companyId: COMPANY,
    actId: ACT,
    createdByUserId: USER,
    status: 'active',
    expiresAt: new Date(Date.now() + 10 * 60_000),
    ...over,
  };
}

/** The transaction client the service sees: every method is a jest mock. */
function mockTx(act: ActRow) {
  return {
    $queryRaw: jest.fn(async () => [act] as ActRow[]),
    actScanSession: {
      findFirst: jest.fn(async () => sessionRow()),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: SESSION,
        expiresAt: data.expiresAt as Date,
        ...data,
      })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    actItem: {
      findFirst: jest.fn(async () => null),
      aggregate: jest.fn(async () => ({ _max: { position: 1 } })),
      count: jest.fn(async () => 1),
      create: jest.fn(async () => ({})),
    },
    asset: {
      findFirst: jest.fn(async () => ({
        id: ASSET,
        name: 'Scan Spec PC',
        archivedAt: null,
        assetLayout: { slug: 'computer' },
      })),
    },
    assetVersion: {
      aggregate: jest.fn(async () => ({ _max: { version: 4 } })),
    },
    act: {
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
}

function makeService(
  tx: ReturnType<typeof mockTx>,
  options: {
    allowed?: boolean;
    resolve?: { ok: true; kind: 'target'; companyId: string; assetId: string }
      | { ok: true; kind: 'absent' }
      | { ok: false; kind: 'down' };
    /** The advisory gate's scoped reads (no locks, before the registry). */
    actStatus?: string;
    gateSession?: SessionRow | null;
  } = {},
) {
  const prisma = {
    $transaction: jest.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx)),
    act: {
      findFirst: jest.fn(async () =>
        options.actStatus === undefined ? { status: 'draft' } : { status: options.actStatus },
      ),
    },
    actScanSession: {
      // The real query filters on createdByUserId too: a row of another
      // user never matches, exactly like the tenant middleware would.
      findFirst: jest.fn(async ({ where }: { where: { createdByUserId?: string } }) => {
        const row = options.gateSession === undefined ? sessionRow() : options.gateSession;
        if (!row) return null;
        return row.createdByUserId === (where?.createdByUserId ?? row.createdByUserId)
          ? row
          : null;
      }),
    },
  } as unknown as PrismaService;
  const permissions = {
    can: async () => ({ allowed: options.allowed ?? true }),
  } as unknown as PermissionService;
  const registry = {
    resolve: jest.fn(
      async () =>
        options.resolve ?? { ok: true, kind: 'target' as const, companyId: COMPANY, assetId: ASSET },
    ),
  } as unknown as EquipmentRegistryClient;
  const audit = {
    logWithClient: jest.fn(async () => ({ id: 'audit-row' })),
    dispatch: jest.fn(),
  } as unknown as AuditLogService;
  const service = new ActScanService(prisma, audit, permissions, registry);
  return { service, audit, prisma, registry };
}

describe('act scan sessions (unit)', () => {
  beforeEach(() => {
    process.env.EQUIPMENT_ID_BASE_URL = 'https://it.example.test/l';
  });
  afterEach(() => {
    delete process.env.EQUIPMENT_ID_BASE_URL;
  });

  describe('createSession', () => {
    it('revokes the previous active session and audits the new one', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const { service, audit } = makeService(tx);
      const view = await service.createSession(actor, COMPANY, ACT, META);
      expect(view.sessionId).toBe(SESSION);
      expect(new Date(view.expiresAt).getTime()).toBeGreaterThan(Date.now());
      expect(tx.actScanSession.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { companyId: COMPANY, actId: ACT, status: 'active' },
        }),
      );
      expect(tx.actScanSession.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ companyId: COMPANY, actId: ACT, createdByUserId: USER }),
      });
      expect(audit.logWithClient).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: AUDIT_ACTIONS.act.scanSessionCreate, entityId: SESSION }),
      );
    });

    it('refuses a posted act', async () => {
      const tx = mockTx({ id: ACT, status: 'posted', version: 2 });
      const { service } = makeService(tx);
      await expect(service.createSession(actor, COMPANY, ACT, META)).rejects.toThrow(HttpException);
    });

    it('refuses without asset.write', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const { service } = makeService(tx, { allowed: false });
      await expect(service.createSession(actor, COMPANY, ACT, META)).rejects.toThrow();
    });
  });

  describe('revokeSession', () => {
    it('closes the active session with one audit row', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const { service, audit } = makeService(tx);
      const view = await service.revokeSession(actor, COMPANY, ACT, SESSION, META);
      expect(view.status).toBe('revoked');
      expect(audit.logWithClient).toHaveBeenCalledTimes(1);
      expect(audit.logWithClient).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: AUDIT_ACTIONS.act.scanSessionRevoke, entityId: SESSION }),
      );
    });

    it('answers 404 for another user’s session — existence is not disclosed', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      tx.actScanSession.findFirst.mockResolvedValueOnce(sessionRow({ createdByUserId: OTHER_USER }));
      const { service, audit } = makeService(tx);
      await expect(service.revokeSession(actor, COMPANY, ACT, SESSION, META)).rejects.toThrow(NotFoundException);
      expect(audit.logWithClient).not.toHaveBeenCalled();
    });

    it('writes nothing on a repeat revoke', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      tx.actScanSession.findFirst.mockResolvedValueOnce(sessionRow({ status: 'revoked' }));
      const { service, audit } = makeService(tx);
      const view = await service.revokeSession(actor, COMPANY, ACT, SESSION, META);
      expect(view.status).toBe('revoked');
      expect(tx.actScanSession.updateMany).not.toHaveBeenCalled();
      expect(audit.logWithClient).not.toHaveBeenCalled();
    });
  });

  describe('appendItem', () => {
    const input = { sessionId: SESSION, value: 'IT-00042' };

    it('adds the line: authorize, lock, read under lock, snapshot, bump, audit', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 3 });
      const { service, audit } = makeService(tx);
      const result = await service.appendItem(actor, COMPANY, ACT, input, META);
      expect(result.result).toBe('added');
      expect(result.position).toBe(2);
      expect(result.actVersion).toBe(4);
      // Every tenant-model query pins the company.
      expect(tx.actItem.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({ where: { actId: ACT, companyId: COMPANY } }),
      );
      expect(tx.actItem.count).toHaveBeenCalledWith(
        expect.objectContaining({ where: { actId: ACT, companyId: COMPANY } }),
      );
      // Eligibility is read only under the equipment row lock: the raw
      // lock runs twice (act, then asset) and the read follows the second.
      // The raw lock ran twice (act, then asset) and the eligibility read
      // follows the asset lock.
      const lockOrder = tx.$queryRaw.mock.invocationCallOrder.at(-1)!;
      expect(tx.asset.findFirst.mock.invocationCallOrder[0]).toBeGreaterThan(lockOrder);
      expect(tx.actItem.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          companyId: COMPANY,
          actId: ACT,
          position: 2,
          assetId: ASSET,
          expectedVersion: 4,
        }),
      });
      expect(tx.act.updateMany).toHaveBeenCalledWith({
        where: { id: ACT, companyId: COMPANY, version: 3 },
        data: { version: { increment: 1 } },
      });
      expect(audit.logWithClient).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: AUDIT_ACTIONS.act.scanAppend,
          entityId: ACT,
          after: expect.objectContaining({ sessionId: SESSION, assetId: ASSET }),
        }),
      );
    });

    it('authorizes act/session/owner BEFORE any registry lookup', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const missing = makeService(tx, { gateSession: null });
      await expect(missing.service.appendItem(actor, COMPANY, ACT, input, META)).rejects.toThrow(
        NotFoundException,
      );
      expect(missing.registry.resolve).not.toHaveBeenCalled();

      const other = makeService(tx, { gateSession: sessionRow({ createdByUserId: OTHER_USER }) });
      await expect(other.service.appendItem(actor, COMPANY, ACT, input, META)).rejects.toThrow(
        NotFoundException,
      );
      expect(other.registry.resolve).not.toHaveBeenCalled();

      const expired = makeService(tx, {
        gateSession: sessionRow({ expiresAt: new Date(Date.now() - 1000) }),
      });
      const expiredError = await expired.service
        .appendItem(actor, COMPANY, ACT, input, META)
        .then(() => null, (e) => e as HttpException);
      expect(expiredError!.getStatus()).toBe(410);
      expect(expired.registry.resolve).not.toHaveBeenCalled();

      const revoked = makeService(tx, { gateSession: sessionRow({ status: 'revoked' }) });
      const revokedError = await revoked.service
        .appendItem(actor, COMPANY, ACT, input, META)
        .then(() => null, (e) => e as HttpException);
      expect(revokedError!.getStatus()).toBe(410);
      expect(revoked.registry.resolve).not.toHaveBeenCalled();

      const posted = makeService(tx, { actStatus: 'posted' });
      const postedError = await posted.service
        .appendItem(actor, COMPANY, ACT, input, META)
        .then(() => null, (e) => e as HttpException);
      expect(postedError!.getStatus()).toBe(409);
      expect(posted.registry.resolve).not.toHaveBeenCalled();
    });

    it('re-checks the session under the act lock — a revocation racing the gate is refused', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      // The advisory gate sees a live session; by the time the row lock
      // is held, it is already revoked.
      tx.actScanSession.findFirst.mockResolvedValueOnce(sessionRow({ status: 'revoked' }));
      const { service } = makeService(tx);
      const error = await service
        .appendItem(actor, COMPANY, ACT, input, META)
        .then(() => null, (e) => e as HttpException);
      expect(error!.getStatus()).toBe(410);
      expect(tx.actItem.create).not.toHaveBeenCalled();
    });

    it('accepts the absolute /go/equipment URL of the configured origin', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const { service } = makeService(tx);
      const result = await service.appendItem(
        actor,
        COMPANY,
        ACT,
        { sessionId: SESSION, value: 'https://it.example.test/go/equipment/IT-00042' },
        META,
      );
      expect(result.result).toBe('added');
    });

    it('refuses /l addresses, foreign hosts and arbitrary text with one fixed 400', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const { service, audit } = makeService(tx);
      for (const value of [
        'https://it.example.test/l/IT-00042',
        'https://evil.example/go/equipment/IT-00042',
        'https://it.example.test:8443/go/equipment/IT-00042',
        'just some text!',
      ]) {
        await expect(service.appendItem(actor, COMPANY, ACT, { sessionId: SESSION, value }, META)).rejects.toThrow(
          HttpException,
        );
      }
      expect(tx.actItem.create).not.toHaveBeenCalled();
      expect(audit.logWithClient).not.toHaveBeenCalled();
    });

    it('treats a registry outage as uncertain (503), never as "not found"', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const { service } = makeService(tx, { resolve: { ok: false, kind: 'down' } });
      const error = await service
        .appendItem(actor, COMPANY, ACT, input, META)
        .then(() => null, (e) => e as HttpException);
      expect(error!.getStatus()).toBe(503);
    });

    it('answers the one fixed refusal for absent and foreign-company codes', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const absent = makeService(tx, { resolve: { ok: true, kind: 'absent' } });
      const foreign = makeService(tx, {
        resolve: { ok: true, kind: 'target', companyId: FOREIGN, assetId: ASSET },
      });
      const absentError = await absent.service
        .appendItem(actor, COMPANY, ACT, input, META)
        .then(() => null, (e) => e as HttpException);
      const foreignError = await foreign.service
        .appendItem(actor, COMPANY, ACT, input, META)
        .then(() => null, (e) => e as HttpException);
      // No oracle: unknown and foreign are the same answer.
      expect(absentError).toBeInstanceOf(HttpException);
      expect(foreignError).toBeInstanceOf(HttpException);
      expect(absentError!.getResponse()).toEqual(foreignError!.getResponse());
      expect(absentError!.getStatus()).toBe(foreignError!.getStatus());
    });

    it('refuses archived and non-equipment assets — read only under the row lock', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const { service } = makeService(tx);
      tx.asset.findFirst.mockResolvedValueOnce({ id: ASSET, name: 'x', archivedAt: new Date(), assetLayout: { slug: 'computer' } } as never);
      await expect(service.appendItem(actor, COMPANY, ACT, input, META)).rejects.toThrow(HttpException);
      const tx2 = mockTx({ id: ACT, status: 'draft', version: 1 });
      const other = makeService(tx2);
      tx2.asset.findFirst.mockResolvedValueOnce({ id: ASSET, name: 'x', archivedAt: null, assetLayout: { slug: 'employee' } } as never);
      await expect(other.service.appendItem(actor, COMPANY, ACT, input, META)).rejects.toThrow(HttpException);
      expect(tx.actItem.create).not.toHaveBeenCalled();
      // The refusal only happened after the lock was taken.
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('refuses a full act (200 lines) before any write — no rows, no audit', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      tx.actItem.count.mockResolvedValueOnce(200);
      const { service, audit } = makeService(tx);
      const error = await service
        .appendItem(actor, COMPANY, ACT, input, META)
        .then(() => null, (e) => e as HttpException);
      expect(error!.getStatus()).toBe(400);
      expect(String((error!.getResponse() as { error: string }).error)).toBe('scan_act_full');
      expect(tx.actItem.create).not.toHaveBeenCalled();
      expect(tx.act.updateMany).not.toHaveBeenCalled();
      expect(audit.logWithClient).not.toHaveBeenCalled();
    });

    it('is idempotent for a repeat scan on a full act: no refusal, no writes', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 3 });
      tx.actItem.findFirst.mockResolvedValueOnce({
        id: 'item-row',
        actId: ACT,
        assetId: ASSET,
        position: 200,
        expectedVersion: 2,
      } as never);
      tx.actItem.count.mockResolvedValueOnce(200);
      tx.asset.findFirst.mockResolvedValueOnce({ id: ASSET, name: 'Scan Spec PC' } as never);
      const { service, audit } = makeService(tx);
      const result = await service.appendItem(actor, COMPANY, ACT, input, META);
      expect(result.result).toBe('duplicate');
      expect(result.position).toBe(200);
      // Only the answer's itemCount read ran — no limit refusal, no writes.
      expect(tx.actItem.count).toHaveBeenCalledTimes(1);
      expect(tx.actItem.create).not.toHaveBeenCalled();
      expect(tx.actItem.create).not.toHaveBeenCalled();
      expect(tx.act.updateMany).not.toHaveBeenCalled();
      expect(audit.logWithClient).not.toHaveBeenCalled();
    });

    it('is idempotent for a repeat scan: no row, no version bump, no audit', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 3 });
      tx.actItem.findFirst.mockResolvedValueOnce({
        id: 'item-row',
        actId: ACT,
        assetId: ASSET,
        position: 1,
        expectedVersion: 2,
      } as never);
      tx.asset.findFirst.mockResolvedValueOnce({ id: ASSET, name: 'Scan Spec PC' } as never);
      const { service, audit } = makeService(tx);
      const result = await service.appendItem(actor, COMPANY, ACT, input, META);
      expect(result.result).toBe('duplicate');
      expect(result.position).toBe(1);
      expect(tx.actItem.create).not.toHaveBeenCalled();
      expect(tx.act.updateMany).not.toHaveBeenCalled();
      expect(audit.logWithClient).not.toHaveBeenCalled();
    });

    it('re-derives the permission on every append', async () => {
      const tx = mockTx({ id: ACT, status: 'draft', version: 1 });
      const { service } = makeService(tx, { allowed: false });
      await expect(service.appendItem(actor, COMPANY, ACT, input, META)).rejects.toThrow();
    });
  });
});
