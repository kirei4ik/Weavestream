import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { MFA_CHALLENGE_REQUIRED_CODE, MFA_ENROLLMENT_REQUIRED_CODE } from '@weavestream/shared';
import {
  EQUIPMENT_REGISTRY_TIMEOUT_MS,
  EQUIPMENT_REGISTRY_TOKEN,
  EQUIPMENT_REGISTRY_URL,
  SESSION_COOKIE_NAME,
} from './api-config';
import { lookupEquipmentCode, normalizeEquipmentCode } from './equipment-registry-client';
import { serverApiFetch } from './server-api/core';

const NO_STORE = { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' };

/** One answer for an invalid, unknown, pending, retired or foreign code. */
function notFoundResponse(): Response {
  return new Response('Not found.', { status: 404, headers: NO_STORE });
}

function busyResponse(): Response {
  return new Response('Weavestream is busy. Try again in a moment.', { status: 503, headers: NO_STORE });
}

function problemCode(problem: unknown): string | null {
  return problem && typeof problem === 'object' && 'code' in problem && typeof problem.code === 'string'
    ? problem.code
    : null;
}

/**
 * The receiver behind `/{code}` -> `/go/equipment/{code}`: turns a permanent
 * equipment code into the current asset card.
 *
 * Order matters. The code is normalized first, so a request that cannot be a
 * sticker is a plain 404 and never reaches anything else. Then the session is
 * required — before the registry is asked — so every syntactically valid code
 * is indistinguishable without a login: a scan cannot be used to probe which
 * numbers exist. The registry answers with the target only for verified
 * codes; the API then decides, with this session's cookie, whether the user
 * may read that asset, which keeps the existing company and permission rules
 * as the single authority. A signed-out user goes to the normal login without
 * any data (carrying the return path is task 10); the registry's own answer is
 * never rendered.
 */
export async function openEquipmentCode(rawCode: string): Promise<Response> {
  const code = normalizeEquipmentCode(rawCode);
  if (!code) return notFoundResponse();

  const cookieStore = await cookies();
  if (!cookieStore.get(SESSION_COOKIE_NAME)) {
    // Task 10: carry the exact sticker path through login and MFA. The path is
    // allow-listed by `safeNextPath`, so only `/go/equipment/{code}` comes back.
    redirect(`/login?next=${encodeURIComponent(`/go/equipment/${code}`)}`);
  }

  const lookup = await lookupEquipmentCode(code, {
    baseUrl: EQUIPMENT_REGISTRY_URL,
    token: EQUIPMENT_REGISTRY_TOKEN,
    timeoutMs: EQUIPMENT_REGISTRY_TIMEOUT_MS,
  });
  if (lookup.kind === 'invalid') return notFoundResponse();
  if (lookup.kind === 'unavailable') return busyResponse();
  if (lookup.kind !== 'target') return notFoundResponse();

  const res = await serverApiFetch<unknown>(`/companies/${lookup.companyId}/assets/${lookup.assetId}`);
  if (res.status === 401) redirect(`/login?next=${encodeURIComponent(`/go/equipment/${code}`)}`);
  if (res.status === 403) {
    const problem = problemCode(res.problem);
    const nextQuery = `?next=${encodeURIComponent(`/go/equipment/${code}`)}`;
    if (problem === MFA_CHALLENGE_REQUIRED_CODE) redirect(`/mfa/challenge${nextQuery}`);
    if (problem === MFA_ENROLLMENT_REQUIRED_CODE) redirect(`/mfa/setup${nextQuery}`);
    // A code the user may not read is indistinguishable from one that does not exist.
    return notFoundResponse();
  }
  if (res.networkError || res.status === 429 || res.status >= 500) return busyResponse();
  if (!res.ok) return notFoundResponse();

  redirect(`/admin/companies/${lookup.companyId}/assets/${lookup.assetId}`);
}
