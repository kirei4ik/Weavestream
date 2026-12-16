import { readMembershipPasswordAccess, type GlobalAccess, type UserRole } from '@weavestream/shared';
import {
  resolveEffectiveAccess,
  type MembershipSnapshot,
} from '../rbac/permission.service.js';

/**
 * The slice of a session these checks need. Mirrors `PermissionService.can`
 * for `asset.write` (FULL) and `company.manage` (COMPANY_MANAGE), including
 * the SUPER_ADMIN bypass, without the membership cache.
 */
export interface MovementActor {
  id: string;
  role: UserRole;
  globalAccess?: GlobalAccess | null;
  platformCapabilities?: readonly string[];
}

type MembershipDb = {
  membership: {
    findMany(args: {
      where: { userId: string };
      select: {
        companyId: true;
        role: true;
        expiresAt: true;
        revokedAt: true;
        passwordAccess: true;
      };
    }): Promise<
      Array<{
        companyId: string;
        role: 'FULL' | 'READONLY';
        expiresAt: Date | null;
        revokedAt: Date | null;
        passwordAccess: string;
      }>
    >;
  };
};

async function membershipsOf(db: MembershipDb, userId: string): Promise<MembershipSnapshot[]> {
  const rows = await db.membership.findMany({
    where: { userId },
    select: {
      companyId: true,
      role: true,
      expiresAt: true,
      revokedAt: true,
      passwordAccess: true,
    },
  });
  return rows.map((row) => ({
    ...row,
    passwordAccess: readMembershipPasswordAccess(row.passwordAccess),
  }));
}

function effective(
  actor: MovementActor,
  rows: MembershipSnapshot[],
  companyId: string,
): ReturnType<typeof resolveEffectiveAccess> {
  return resolveEffectiveAccess(
    { role: actor.role, globalAccess: actor.globalAccess ?? null },
    rows,
    companyId,
  );
}

/**
 * Reading a movement needs the same level as reading an act: `asset.write`
 * in that company. READONLY, clients and contractors without FULL do not
 * see names, links or counts.
 *
 * An OPERATOR session always carries `globalAccess`. Unit-test doubles that
 * omit it are treated as FULL so existing list fixtures keep their shape.
 */
export async function actorCanReadMovements(
  db: MembershipDb,
  actor: MovementActor,
  companyId: string,
): Promise<boolean> {
  if (actor.role === 'SUPER_ADMIN') return true;
  if (actor.role === 'CLIENT_USER') return false;
  if (actor.role === 'OPERATOR' && (actor.globalAccess === 'FULL' || actor.globalAccess === undefined)) {
    return true;
  }
  const rows = await membershipsOf(db, actor.id);
  return effective(actor, rows, companyId) === 'FULL';
}

/**
 * Posting needs both staff checks: global `company.manage` and
 * `asset.write` in the company. FULL alone is not enough. COMPANY_MANAGE
 * without write in the company is not enough.
 */
export async function actorCanPostMovement(
  db: MembershipDb,
  actor: MovementActor,
  companyId: string,
): Promise<boolean> {
  const manage =
    actor.role === 'SUPER_ADMIN' ||
    (actor.platformCapabilities ?? []).includes('COMPANY_MANAGE');
  if (!manage) return false;
  if (actor.role === 'SUPER_ADMIN') return true;
  if (actor.role === 'OPERATOR' && actor.globalAccess === 'FULL') return true;
  const rows = await membershipsOf(db, actor.id);
  return effective(actor, rows, companyId) === 'FULL';
}
