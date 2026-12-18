// Server-side client of tools/equipment-registry. The bearer token never
// leaves this process. Calls are one-shot: bounded timeout, no redirects,
// no retries.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface RegistryReceipt {
  id: string;
  code: string;
  companyId: string;
  assetId: string;
  actorUserId: string | null;
  actorKind: 'user' | 'internal' | 'cli';
  confirmedAt: string;
}

export interface RegistryTarget {
  code: string;
  companyId: string;
  assetId: string;
}

export type RegistryStatus =
  | {
      ok: true;
      relation: 'missing' | 'pending' | 'verified' | 'conflict';
      primary: boolean;
      receipt: RegistryReceipt | null;
    }
  | { ok: false; kind: 'down' };

export type RegistryReserve =
  | { ok: true }
  | { ok: false; kind: 'down' | 'conflict' | 'invalid' };

export type RegistryConfirm =
  | { ok: true; changed: boolean; primary: boolean; receipt: RegistryReceipt | null }
  | { ok: false; kind: 'down' | 'conflict' | 'not_found' | 'invalid' };

/**
 * The current target of a printed code (ws-af2): the registry's own
 * `/v1/resolve` read, the same answer the web receiver gets. A 404 is
 * `absent`, which covers every non-verified code — unknown, pending,
 * retired — so the caller can answer one indistinguishable refusal and
 * a scan can never probe which numbers exist.
 */
export type RegistryResolve =
  | { ok: true; kind: 'target'; companyId: string; assetId: string }
  | { ok: true; kind: 'absent' }
  | { ok: false; kind: 'down' };

/** Published primary of this asset, or null when the registry has none. */
export type RegistryByTarget = { ok: true; code: string | null } | { ok: false; kind: 'down' };

export interface EquipmentRegistryClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

function timeoutFromEnv(raw: string | undefined): number {
  const parsed = Number(raw ?? 2000);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2000;
}

function readReceipt(
  value: unknown,
  expected: { companyId: string; assetId: string },
): RegistryReceipt | null | 'bad' {
  if (value == null) return null;
  if (!value || typeof value !== 'object') return 'bad';
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !UUID.test(row.id.toLowerCase())) return 'bad';
  if (row.companyId !== expected.companyId || row.assetId !== expected.assetId) return 'bad';
  if (typeof row.code !== 'string' || row.code.length === 0) return 'bad';
  if (row.actorKind !== 'user' && row.actorKind !== 'internal' && row.actorKind !== 'cli') return 'bad';
  if (typeof row.confirmedAt !== 'string' || row.confirmedAt.length === 0) return 'bad';
  if (row.actorKind === 'user') {
    if (typeof row.actorUserId !== 'string' || !UUID.test(row.actorUserId.toLowerCase())) return 'bad';
  } else if (row.actorUserId != null) {
    return 'bad';
  }
  return {
    id: row.id.toLowerCase(),
    code: row.code,
    companyId: expected.companyId,
    assetId: expected.assetId,
    actorUserId: row.actorKind === 'user' ? (row.actorUserId as string).toLowerCase() : null,
    actorKind: row.actorKind,
    confirmedAt: row.confirmedAt,
  };
}

export class EquipmentRegistryClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: EquipmentRegistryClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): EquipmentRegistryClient {
    return new EquipmentRegistryClient({
      baseUrl: env.EQUIPMENT_REGISTRY_URL ?? '',
      token: env.EQUIPMENT_REGISTRY_TOKEN ?? '',
      timeoutMs: timeoutFromEnv(env.EQUIPMENT_REGISTRY_TIMEOUT_MS),
    });
  }

  async status(target: RegistryTarget): Promise<RegistryStatus> {
    const result = await this.request(
      'GET',
      `/v1/status?code=${encodeURIComponent(target.code)}&companyId=${encodeURIComponent(target.companyId)}&assetId=${encodeURIComponent(target.assetId)}`,
    );
    if (!result.ok) return { ok: false, kind: 'down' };
    if (!result.body || typeof result.body !== 'object') return { ok: false, kind: 'down' };
    const body = result.body as Record<string, unknown>;
    if (
      body.relation !== 'missing' &&
      body.relation !== 'pending' &&
      body.relation !== 'verified' &&
      body.relation !== 'conflict'
    ) {
      return { ok: false, kind: 'down' };
    }
    const receipt = readReceipt(body.receipt, target);
    if (receipt === 'bad') return { ok: false, kind: 'down' };
    // A receipt is meaningful only for the verified pair we asked about.
    const visible = body.relation === 'verified' ? receipt : null;
    return {
      ok: true,
      relation: body.relation,
      primary: body.primary === true,
      receipt: visible,
    };
  }

  async byTarget(companyId: string, assetId: string): Promise<RegistryByTarget> {
    const result = await this.request(
      'GET',
      `/v1/by-target?companyId=${encodeURIComponent(companyId)}&assetId=${encodeURIComponent(assetId)}`,
    );
    if (!result.ok) return { ok: false, kind: 'down' };
    if (!result.body || typeof result.body !== 'object') return { ok: false, kind: 'down' };
    const code = (result.body as { code?: unknown }).code;
    if (code !== null && typeof code !== 'string') return { ok: false, kind: 'down' };
    return { ok: true, code };
  }

  /**
   * Resolve a printed equipment code to its current target. Verified codes
   * only; everything else is `absent`. Read-only, one-shot, no redirects.
   */
  async resolve(code: string): Promise<RegistryResolve> {
    const result = await this.request(
      'GET',
      `/v1/resolve?code=${encodeURIComponent(code)}`,
    );
    if (result.ok) {
      const body = result.body as { companyId?: unknown; assetId?: unknown } | null;
      if (
        !body ||
        typeof body !== 'object' ||
        typeof body.companyId !== 'string' ||
        !UUID.test(body.companyId.toLowerCase()) ||
        typeof body.assetId !== 'string' ||
        !UUID.test(body.assetId.toLowerCase())
      ) {
        return { ok: false, kind: 'down' };
      }
      return {
        ok: true,
        kind: 'target',
        companyId: body.companyId.toLowerCase(),
        assetId: body.assetId.toLowerCase(),
      };
    }
    if (result.kind === 'not_found') return { ok: true, kind: 'absent' };
    return { ok: false, kind: 'down' };
  }

  async reserve(target: RegistryTarget): Promise<RegistryReserve> {
    const result = await this.request('POST', '/v1/reserve', {
      code: target.code,
      companyId: target.companyId,
      assetId: target.assetId,
    });
    if (result.ok) return { ok: true };
    if (result.kind === 'conflict' || result.kind === 'invalid') return { ok: false, kind: result.kind };
    return { ok: false, kind: 'down' };
  }

  async confirm(
    target: RegistryTarget,
    actorUserId: string,
  ): Promise<RegistryConfirm> {
    const result = await this.request('POST', '/v1/confirm', {
      code: target.code,
      companyId: target.companyId,
      assetId: target.assetId,
      actor: { kind: 'user', userId: actorUserId },
    });
    if (!result.ok) {
      if (result.kind === 'conflict' || result.kind === 'not_found' || result.kind === 'invalid') return result;
      return { ok: false, kind: 'down' };
    }
    if (!result.body || typeof result.body !== 'object') return { ok: false, kind: 'down' };
    const body = result.body as Record<string, unknown>;
    const receipt = readReceipt(body.receipt, target);
    if (receipt === 'bad' || typeof body.changed !== 'boolean') return { ok: false, kind: 'down' };
    if (body.changed && !receipt) return { ok: false, kind: 'down' };
    const codes = Array.isArray(body.codes) ? body.codes : [];
    const primary = codes.some(
      (entry) =>
        !!entry &&
        typeof entry === 'object' &&
        (entry as { role?: unknown; code?: unknown }).role === 'primary' &&
        (entry as { code?: unknown }).code === target.code,
    );
    return { ok: true, changed: body.changed, primary, receipt };
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<
    | { ok: true; body: unknown }
    | { ok: false; kind: 'down' | 'conflict' | 'not_found' | 'invalid' }
  > {
    if (!this.baseUrl || !this.token) return { ok: false, kind: 'down' };
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        redirect: 'error',
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { ok: false, kind: 'down' };
    }
    if (response.status === 409) return { ok: false, kind: 'conflict' };
    if (response.status === 404) return { ok: false, kind: 'not_found' };
    if (response.status === 400) return { ok: false, kind: 'invalid' };
    if (response.status !== 200 && response.status !== 201) return { ok: false, kind: 'down' };
    try {
      return { ok: true, body: await response.json() };
    } catch {
      return { ok: false, kind: 'down' };
    }
  }
}
