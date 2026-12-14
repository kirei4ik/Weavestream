// Client of the portable equipment registry (`tools/equipment-registry/`),
// used by the `/go/equipment/[code]` receiver on the server only.
//
// This module is deliberately dependency-free (no `next/*`, no Zod) so its
// behaviour can be exercised by `node --test` together with the registry.
// The code normalization below mirrors `tools/equipment-registry/src/normalize.mjs`;
// the two must change together.
export const EQUIPMENT_CODE_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,62}$/u;

export type EquipmentLookup =
  | { kind: 'target'; companyId: string; assetId: string }
  | { kind: 'absent' }
  | { kind: 'unavailable' }
  | { kind: 'invalid' };

export type EquipmentRegistryOptions = {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

/** NFKC, trim, upper case, then the shared code pattern. `null` = not a code. */
export function normalizeEquipmentCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.normalize('NFKC').trim().toUpperCase();
  return EQUIPMENT_CODE_PATTERN.test(value) ? value : null;
}

/** Verified codes of one asset: the only codes a label may print. */
export type EquipmentAssetCodes =
  | { kind: 'codes'; primary: string | null; codes: string[] }
  | { kind: 'unavailable' };

/**
 * Asks the registry which codes are published for this asset. The printer
 * uses the primary code as the permanent address; an empty answer means the
 * number is not confirmed yet and nothing may be printed.
 */
export async function lookupAssetCodes(
  companyId: string,
  assetId: string,
  { baseUrl, token, timeoutMs = 2000, fetchImpl = fetch }: EquipmentRegistryOptions,
): Promise<EquipmentAssetCodes> {
  if (!baseUrl || !token) return { kind: 'unavailable' };
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/by-target?companyId=${encodeURIComponent(companyId)}&assetId=${encodeURIComponent(assetId)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { kind: 'unavailable' };
  }
  if (response.status !== 200) return { kind: 'unavailable' };
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { kind: 'unavailable' };
  }
  if (!payload || typeof payload !== 'object') return { kind: 'unavailable' };
  const record = payload as Record<string, unknown>;
  const codes = Array.isArray(record.codes)
    ? record.codes
        .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>).code : null))
        .filter((code): code is string => typeof code === 'string' && code.length > 0)
    : [];
  const primary = typeof record.code === 'string' && record.code.length > 0 ? record.code : null;
  return { kind: 'codes', primary, codes };
}

/**
 * Asks the registry for the current target of a code. The registry does not
 * know about users: it answers for verified codes only, with a company and an
 * asset id, and the caller still has to prove the session may read that card.
 *
 * Every failure collapses into `absent` or `unavailable` — besides the target
 * nothing about the code, the device or the reservation leaves this function.
 */
export async function lookupEquipmentCode(
  rawCode: string,
  { baseUrl, token, timeoutMs = 2000, fetchImpl = fetch }: EquipmentRegistryOptions,
): Promise<EquipmentLookup> {
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 2000;
  const code = normalizeEquipmentCode(rawCode);
  if (!code) return { kind: 'invalid' };
  if (!baseUrl || !token) return { kind: 'unavailable' };
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/resolve?code=${encodeURIComponent(code)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    return { kind: 'unavailable' };
  }
  if (response.status === 404) return { kind: 'absent' };
  if (response.status !== 200) return { kind: 'unavailable' };
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { kind: 'unavailable' };
  }
  if (!payload || typeof payload !== 'object') return { kind: 'unavailable' };
  const record = payload as Record<string, unknown>;
  if (record.state !== 'verified') return { kind: 'unavailable' };
  if (typeof record.companyId !== 'string' || !record.companyId) return { kind: 'unavailable' };
  if (typeof record.assetId !== 'string' || !record.assetId) return { kind: 'unavailable' };
  return { kind: 'target', companyId: record.companyId, assetId: record.assetId };
}
