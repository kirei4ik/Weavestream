import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACT_EQUIPMENT_SLUGS,
  ACT_SCAN_MAX_ITEMS,
  parseActScanValue,
  type ActScanAppendInput,
  type ActScanAppendResult,
  type ActScanSessionView,
} from '@weavestream/shared';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditLogService, type PersistedAuditEntry } from '../audit/audit.service.js';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { PermissionService } from '../rbac/permission.service.js';
import type { AuthedUser } from '../common/current-user.decorator.js';
import type { RequestMeta } from '../common/request-meta.js';
import { EquipmentRegistryClient } from '../equipment-registry/equipment-registry.client.js';
import { loadAssignedEmployeeIds } from './act-assignment.js';

type Tx = Prisma.TransactionClient;

/** Fixed short-lived session (parent-approved contract): 15 minutes. */
const SESSION_TTL_MS = 15 * 60_000;

/** One fixed refusal for every code that does not resolve to this
 * company's active equipment — unknown, foreign, pending or retired are
 * indistinguishable, so a scan cannot probe which numbers exist. */
const NOT_ADDED = 'Оборудование не найдено в этой компании. Код не добавлен.';

const VALUE_INVALID = 'Это не код оборудования и не разрешённая ссылка.';

const SESSION_CLOSED =
  'Сеанс сканирования завершён или истёк. Откройте новый QR-код на компьютере.';

const ACT_NOT_DRAFT = 'Добавление по QR доступно только для черновика.';

/** The line cap refusal — same limit as the normal form payload. */
const ACT_FULL = 'В акте уже максимальное число строк (200). Новые не добавляются.';

const UNCERTAIN =
  'Реестр оборудования не ответил. Исход не определён — повторите скан позже.';

const NOT_FOUND = 'Сеанс сканирования не найден или недоступен.';

function fail(status: number, error: string, message: string): HttpException {
  return new HttpException({ message, error }, status);
}

/**
 * The QR half of a draft act (ws-af2). The sessionId in the QR URL is an
 * opaque row locator, never a credential: every method re-checks the
 * signed-in actor (`asset.write` in this company, and — for the session
 * itself — `createdByUserId === actor.id`), so a copied or guessed id
 * grants nothing. All three writes lock the parent act row first, in the
 * same order as `ActsService.update`, so a scan session can never
 * interleave with a save or a posting.
 */
@Injectable()
export class ActScanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly permissions: PermissionService,
    private readonly registry: EquipmentRegistryClient,
  ) {}

  /**
   * Open a fresh scan session for a draft. Under the act row lock, any
   * still-`active` session of this act (expired or not) is flipped to
   * `revoked` first — the partial unique index allows only one `active`
   * row per act, and a TTL that ran out must never wedge the act with a
   * ghost row. The QR carries the session's opaque id; nothing in it is
   * a secret.
   */
  async createSession(
    actor: AuthedUser,
    companyId: string,
    actId: string,
    meta: RequestMeta,
  ): Promise<ActScanSessionView> {
    await this.assertWrite(actor, companyId);
    let persisted: PersistedAuditEntry | null = null;
    const view = await this.prisma.$transaction(async (tx) => {
      await this.lockAct(tx, companyId, actId, ACT_NOT_DRAFT);
      await tx.actScanSession.updateMany({
        where: { companyId, actId, status: 'active' },
        data: { status: 'revoked', revokedAt: new Date() },
      });
      const session = await tx.actScanSession.create({
        data: {
          companyId,
          actId,
          createdByUserId: actor.id,
          status: 'active',
          expiresAt: new Date(Date.now() + SESSION_TTL_MS),
        },
      });
      persisted = await this.audit.logWithClient(tx, {
        actorId: actor.id,
        action: AUDIT_ACTIONS.act.scanSessionCreate,
        entityType: 'ActScanSession',
        entityId: session.id,
        companyId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        after: { actId, expiresAt: session.expiresAt.toISOString() },
      });
      return { sessionId: session.id, expiresAt: session.expiresAt.toISOString() };
    });
    if (persisted) this.audit.dispatch(persisted);
    return view;
  }

  /**
   * Close the session. Only the creator may revoke it; anyone else —
   * including a same-company colleague — gets the same 404 as for an
   * unknown id, so existence is never disclosed. A repeat on an already
   * closed session writes nothing: no row, no audit.
   */
  async revokeSession(
    actor: AuthedUser,
    companyId: string,
    actId: string,
    sessionId: string,
    meta: RequestMeta,
  ): Promise<{ sessionId: string; status: 'active' | 'revoked' }> {
    await this.assertWrite(actor, companyId);
    let persisted: PersistedAuditEntry | null = null;
    const view = await this.prisma.$transaction(async (tx) => {
      // Parent act first, matching every other scan write.
      await this.lockAct(tx, companyId, actId);
      const session = await tx.actScanSession.findFirst({
        where: { id: sessionId, companyId, actId },
      });
      if (!session || session.createdByUserId !== actor.id) {
        throw new NotFoundException(NOT_FOUND);
      }
      if (session.status !== 'active') return { sessionId, status: session.status };
      const flipped = await tx.actScanSession.updateMany({
        where: { id: session.id, companyId, status: 'active' },
        data: { status: 'revoked', revokedAt: new Date() },
      });
      if (flipped.count === 1) {
        persisted = await this.audit.logWithClient(tx, {
          actorId: actor.id,
          action: AUDIT_ACTIONS.act.scanSessionRevoke,
          entityType: 'ActScanSession',
          entityId: session.id,
          companyId,
          ip: meta.ip,
          userAgent: meta.userAgent,
          after: { actId },
        });
      }
      return { sessionId, status: 'revoked' as const };
    });
    if (persisted) this.audit.dispatch(persisted);
    return view;
  }

  /**
   * Append one equipment line, scanned or typed on the phone.
   *
   * Authorization always precedes the network: a short scoped read
   * (act draft + session owner/status/expiry, no locks) gates the call
   * before the registry is ever asked, so a forged session id can never
   * learn anything from registry latency or answers. Every gated check
   * is re-derived under the act row lock inside the transaction — the
   * pre-read is advisory only. The registry resolve itself stays outside
   * the transaction: it is a read-only network call, and holding row
   * locks through it would couple the act to registry latency.
   *
   * Inside the transaction the lock order matches every other act write:
   * the act row first, then the session, then the one equipment row —
   * and the equipment eligibility (tenant, active, layout) is read only
   * under that row lock, never before it. A repeat of the same scan is
   * an idempotent no-op: the duplicate line is reported without new
   * rows, a version bump or an audit row — including on a full act.
   */
  async appendItem(
    actor: AuthedUser,
    companyId: string,
    actId: string,
    input: ActScanAppendInput,
    meta: RequestMeta,
  ): Promise<ActScanAppendResult> {
    // Permission is re-derived on every append, never taken from the
    // session row.
    await this.assertWrite(actor, companyId);
    // Advisory gate, scoped and unlocked: the act must be a draft of this
    // company and the session must already look valid for this exact
    // user. A refusal here never reaches the registry — and every check
    // repeats under the act lock below.
    await this.assertAppendable(actor, companyId, actId, input.sessionId);
    const code = parseActScanValue(input.value, this.publicOrigin());
    if (!code) throw fail(400, 'scan_value_invalid', VALUE_INVALID);
    // A failed or uncertain lookup is never "not found": the registry
    // being down is a 503, and everything else is the one fixed refusal.
    const resolved = await this.registry.resolve(code);
    if (!resolved.ok) throw fail(503, 'scan_uncertain', UNCERTAIN);
    if (resolved.kind !== 'target' || resolved.companyId !== companyId) {
      throw fail(400, 'scan_not_added', NOT_ADDED);
    }

    let persisted: PersistedAuditEntry | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      const act = await this.lockAct(tx, companyId, actId, ACT_NOT_DRAFT);
      // Owner-only: the locator alone never reaches the append. Another
      // user's session is indistinguishable from a missing one.
      const session = await tx.actScanSession.findFirst({
        where: { id: input.sessionId, companyId, actId },
      });
      if (!session || session.createdByUserId !== actor.id) {
        throw new NotFoundException(NOT_FOUND);
      }
      if (session.status !== 'active' || session.expiresAt.getTime() <= Date.now()) {
        throw fail(410, 'scan_session_closed', SESSION_CLOSED);
      }

      const duplicate = await tx.actItem.findFirst({
        where: { actId, companyId, assetId: resolved.assetId },
      });
      if (duplicate) {
        // Idempotent replay: nothing is written, nothing is audited —
        // also on an act already at the line cap.
        return this.answer(
          tx,
          companyId,
          actId,
          'duplicate',
          resolved.assetId,
          duplicate.position,
          act.version,
        );
      }
      if (act.kind === 'v4' && !act.previous_user_id) {
        throw fail(
          400,
          'scan_not_sender',
          'Оборудование не закреплено за выбранным «Сдал». Код не добавлен.',
        );
      }
      // The line cap of the normal form payload: a scan must never push
      // the draft past what `actItemsSchema` can still save. Refused
      // before any write — the draft stays exactly as it was.
      const filled = await tx.actItem.count({ where: { actId, companyId } });
      if (filled >= ACT_SCAN_MAX_ITEMS) {
        throw fail(400, 'scan_act_full', ACT_FULL);
      }
      // Same lock order as every act write: the act is already held, the
      // one equipment row comes next (a sorted list of one). Eligibility
      // is read only under this lock, so an archive or layout change that
      // commits between the pre-read and here cannot smuggle an unfit
      // asset into the draft.
      await tx.$queryRaw`
        SELECT id FROM assets
        WHERE id = CAST(${resolved.assetId} AS uuid) AND company_id = CAST(${companyId} AS uuid)
        FOR UPDATE
      `;
      const asset = await tx.asset.findFirst({
        where: { id: resolved.assetId, companyId },
        select: { id: true, name: true, archivedAt: true, assetLayout: { select: { slug: true } } },
      });
      if (
        !asset ||
        asset.archivedAt !== null ||
        !(ACT_EQUIPMENT_SLUGS as readonly string[]).includes(asset.assetLayout.slug)
      ) {
        throw fail(400, 'scan_not_added', NOT_ADDED);
      }
      if (act.kind === 'v4') {
        const assigned = await loadAssignedEmployeeIds(tx, companyId, [asset.id]);
        if (assigned.get(asset.id) !== act.previous_user_id) {
          throw fail(
            400,
            'scan_not_sender',
            'Оборудование не закреплено за выбранным «Сдал». Код не добавлен.',
          );
        }
      }
      const versionRow = await tx.assetVersion.aggregate({
        where: { companyId, assetId: resolved.assetId },
        _max: { version: true },
      });
      const expectedVersion = versionRow._max.version ?? 0;
      const positionRow = await tx.actItem.aggregate({
        where: { actId, companyId },
        _max: { position: true },
      });
      const position = (positionRow._max.position ?? 0) + 1;
      await tx.actItem.create({
        data: { companyId, actId, position, assetId: resolved.assetId, expectedVersion },
      });
      // Conditional on what the lock read, per the read-then-write rule.
      const bumped = await tx.act.updateMany({
        where: { id: actId, companyId, version: act.version },
        data: { version: { increment: 1 } },
      });
      if (bumped.count !== 1) {
        throw new ConflictException('Акт изменился во время добавления. Повторите скан.');
      }
      persisted = await this.audit.logWithClient(tx, {
        actorId: actor.id,
        action: AUDIT_ACTIONS.act.scanAppend,
        entityType: 'Act',
        entityId: actId,
        companyId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        after: { sessionId: input.sessionId, assetId: resolved.assetId, position },
      });
      return this.answer(
        tx,
        companyId,
        actId,
        'added',
        resolved.assetId,
        position,
        act.version + 1,
        asset.name,
      );
    });
    if (persisted) this.audit.dispatch(persisted);
    return result;
  }

  /**
   * Advisory authorization gate, scoped and unlocked, run BEFORE any
   * registry traffic: the act must be a draft of this company and the
   * session must belong to this exact user and look active. A refusal
   * here answers without a network lookup; every check repeats under the
   * act row lock inside the append transaction, so this read can never
   * be the only line of defense.
   */
  private async assertAppendable(
    actor: AuthedUser,
    companyId: string,
    actId: string,
    sessionId: string,
  ): Promise<void> {
    const act = await this.prisma.act.findFirst({
      where: { id: actId, companyId },
      select: { status: true },
    });
    if (!act) throw new NotFoundException();
    if (act.status !== 'draft') {
      throw new ConflictException({ error: 'ActNotDraft', message: ACT_NOT_DRAFT });
    }
    const session = await this.prisma.actScanSession.findFirst({
      where: { id: sessionId, companyId, actId, createdByUserId: actor.id },
      select: { status: true, expiresAt: true },
    });
    // Another user's session is indistinguishable from a missing one —
    // here too, never only inside the transaction.
    if (!session) throw new NotFoundException(NOT_FOUND);
    if (session.status !== 'active' || session.expiresAt.getTime() <= Date.now()) {
      throw fail(410, 'scan_session_closed', SESSION_CLOSED);
    }
  }

  /** Resolve the one accepted line answer, shared by both outcomes. */
  private async answer(
    tx: Tx,
    companyId: string,
    actId: string,
    result: 'added' | 'duplicate',
    assetId: string,
    position: number,
    actVersion: number,
    assetName?: string,
  ): Promise<ActScanAppendResult> {
    let name = assetName;
    if (name === undefined) {
      const asset = await tx.asset.findFirst({
        where: { id: assetId, companyId },
        select: { name: true },
      });
      name = asset?.name ?? '';
    }
    const itemCount = await tx.actItem.count({ where: { actId, companyId } });
    return { result, assetId, assetName: name, position, itemCount, actVersion };
  }

  /**
   * The public origin absolute QR values are compared against, taken
   * from the same configured base the printed labels use — never a
   * hardcoded domain. `null` disables the absolute form: only raw codes
   * and the exact relative path remain.
   */
  private publicOrigin(): string | null {
    const base = process.env.EQUIPMENT_ID_BASE_URL;
    if (!base) return null;
    try {
      return new URL(base).origin;
    } catch {
      return null;
    }
  }

  private async assertWrite(actor: AuthedUser, companyId: string): Promise<void> {
    const decision = await this.permissions.can(actor, 'asset.write', { companyId });
    if (!decision.allowed) {
      throw new ForbiddenException('You cannot work with acts in this company.');
    }
  }

  /** Lock the parent act row first, and require a draft for writes that append. */
  private async lockAct(
    tx: Tx,
    companyId: string,
    actId: string,
    notDraftMessage?: string,
  ): Promise<{
    id: string;
    status: string;
    version: number;
    kind: string;
    previous_user_id: string | null;
  }> {
    const locked = await tx.$queryRaw<
      Array<{
        id: string;
        status: string;
        version: number;
        kind: string;
        previous_user_id: string | null;
      }>
    >`
      SELECT id, status::text AS status, version, kind, previous_user_id
      FROM acts
      WHERE id = CAST(${actId} AS uuid) AND company_id = CAST(${companyId} AS uuid)
      FOR UPDATE
    `;
    const row = locked[0];
    if (!row) throw new NotFoundException();
    if (notDraftMessage && row.status !== 'draft') {
      throw new ConflictException({ error: 'ActNotDraft', message: notDraftMessage });
    }
    return row;
  }
}
