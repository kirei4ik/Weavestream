// Registry operations: reserve -> confirm -> resolve, aliases, retirement,
// export/import and the routing view. Every mutation runs in one write
// transaction on the SQLite file (see store.mjs).
import { createHash, randomUUID } from 'node:crypto';
import { normalizeCode } from './normalize.mjs';
import { readAll, withWriteTransaction } from './store.mjs';

export const SNAPSHOT_VERSION = 1;

export class RegistryError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
    this.status = status;
  }
}

function isoNow() {
  return new Date().toISOString();
}

function requireNormalized(raw) {
  const key = normalizeCode(raw);
  if (!key) throw new RegistryError('invalid_code', 'Not a valid equipment code.', 400);
  return key;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function requireTarget(companyId, assetId) {
  if (typeof companyId !== 'string' || !companyId.trim() || companyId.length > 128) {
    throw new RegistryError('invalid_target', 'companyId is required.', 400);
  }
  if (typeof assetId !== 'string' || !assetId.trim() || assetId.length > 128) {
    throw new RegistryError('invalid_target', 'assetId is required.', 400);
  }
  return { companyId, assetId };
}

function identityByCode(db, key) {
  return db
    .prepare(
      `SELECT i.id, i.state, i.company_id AS companyId, i.asset_id AS assetId,
              i.created_at AS createdAt, i.updated_at AS updatedAt
         FROM code c JOIN identity i ON i.id = c.identity_id
        WHERE c.key = ?`,
    )
    .get(key);
}

function identityById(db, id) {
  return db
    .prepare(
      `SELECT id, state, company_id AS companyId, asset_id AS assetId,
              created_at AS createdAt, updated_at AS updatedAt
         FROM identity WHERE id = ?`,
    )
    .get(id);
}

function codesOf(db, identityId) {
  return readAll(
    db,
    `SELECT key AS code, role, reserved_at AS reservedAt, published_at AS publishedAt
       FROM code WHERE identity_id = ? ORDER BY role = 'alias', reserved_at, key`,
    identityId,
  );
}

function publicIdentity(db, id) {
  const identity = identityById(db, id);
  if (!identity) return null;
  return {
    identityId: identity.id,
    state: identity.state,
    companyId: identity.companyId,
    assetId: identity.assetId,
    codes: codesOf(db, identity.id).map((entry) => ({
      code: entry.code,
      role: entry.role,
      published: Boolean(entry.publishedAt),
    })),
  };
}

export class EquipmentRegistry {
  constructor(db) {
    this.db = db;
  }

  /**
   * Reserves a code for a new identity (state `pending`). A code that is
   * already reserved — by any device, in any state, as primary or alias —
   * is refused; a reservation is never silently reused.
   */
  reserve({ code, companyId, assetId, requestId } = {}) {
    const key = requireNormalized(code);
    const target = companyId || assetId ? requireTarget(companyId, assetId) : null;
    if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length > 200)) {
      throw new RegistryError('invalid_request_id', 'requestId must be a short string.', 400);
    }
    return withWriteTransaction(this.db, () => {
      const existing = identityByCode(this.db, key);
      if (existing) {
        throw new RegistryError(
          'code_reserved',
          `Code ${key} is already reserved${existing.state === 'retired' ? ' (retired)' : ''}.`,
          409,
        );
      }
      const now = isoNow();
      const identityId = randomUUID();
      this.db
        .prepare(
          `INSERT INTO identity (id, state, company_id, asset_id, created_at, updated_at)
           VALUES (?, 'pending', ?, ?, ?, ?)`,
        )
        .run(identityId, target?.companyId ?? null, target?.assetId ?? null, now, now);
      this.db
        .prepare("INSERT INTO code (key, identity_id, role, reserved_at, published_at) VALUES (?, ?, 'primary', ?, NULL)")
        .run(key, identityId, now);
      return { ...publicIdentity(this.db, identityId), code: key };
    });
  }

  /**
   * Publishes a reservation (state `verified`) once the device identity has
   * been checked. A verified identity keeps its target: confirming another
   * one is a conflict, not a redirect. Changing targets is a migration and
   * goes through import only.
   */
  confirm({ code, companyId, assetId } = {}) {
    const key = requireNormalized(code);
    const target = requireTarget(companyId, assetId);
    return withWriteTransaction(this.db, () => {
      const identity = identityByCode(this.db, key);
      if (!identity) throw new RegistryError('unknown_code', 'Unknown equipment code.', 404);
      if (identity.state === 'retired') {
        throw new RegistryError('identity_retired', 'This code belongs to a retired device.', 409);
      }
      const stored = identity.companyId && identity.assetId ? { companyId: identity.companyId, assetId: identity.assetId } : null;
      if (stored && (stored.companyId !== target.companyId || stored.assetId !== target.assetId)) {
        throw new RegistryError('target_mismatch', 'The code is bound to a different target.', 409);
      }
      if (identity.state === 'verified') {
        return publicIdentity(this.db, identity.id);
      }
      const now = isoNow();
      this.db
        .prepare("UPDATE identity SET state = 'verified', company_id = ?, asset_id = ?, updated_at = ? WHERE id = ?")
        .run(target.companyId, target.assetId, now, identity.id);
      this.db
        .prepare("UPDATE code SET published_at = ? WHERE identity_id = ? AND role = 'primary' AND published_at IS NULL")
        .run(now, identity.id);
      return publicIdentity(this.db, identity.id);
    });
  }

  /**
   * Internal lookup used by the web receiver. It answers with the current
   * target only while the identity is verified (routable); pending, retired
   * and unknown codes are indistinguishable here, and no identity UUID,
   * state or properties are returned.
   */
  resolve({ code } = {}) {
    const key = requireNormalized(code);
    const row = this.db
      .prepare(
        `SELECT i.state, i.company_id AS companyId, i.asset_id AS assetId
           FROM code c JOIN identity i ON i.id = c.identity_id
          WHERE c.key = ?`,
      )
      .get(key);
    if (!row || row.state !== 'verified' || !row.companyId || !row.assetId) {
      throw new RegistryError('not_routable', 'Unknown equipment code.', 404);
    }
    return { code: key, state: 'verified', companyId: row.companyId, assetId: row.assetId };
  }

  /**
   * Internal reverse lookup used by the label printer: the verified codes of
   * one asset. Pending, retired, foreign and unknown targets all answer with
   * an empty list, and no identity UUID or state leaves the service — a label
   * may only be printed for a code the registry actually publishes.
   */
  byTarget({ companyId, assetId } = {}) {
    if (typeof companyId !== 'string' || !companyId) {
      throw new RegistryError('invalid_target', 'companyId is required.', 400);
    }
    if (typeof assetId !== 'string' || !assetId) {
      throw new RegistryError('invalid_target', 'assetId is required.', 400);
    }
    const rows = this.db
      .prepare(
        `SELECT c.key AS code, c.role
           FROM identity i JOIN code c ON c.identity_id = i.id
          WHERE i.state = 'verified' AND i.company_id = ? AND i.asset_id = ?
          ORDER BY CASE c.role WHEN 'primary' THEN 0 ELSE 1 END, c.key`,
      )
      .all(companyId, assetId);
    return {
      companyId,
      assetId,
      code: rows.find((r) => r.role === 'primary')?.code ?? null,
      codes: rows.map((r) => ({ code: r.code, role: r.role })),
    };
  }

  /** Adds an old code as an alias of the same identity, in the same unique domain. */
  alias({ identityId, code } = {}) {
    if (typeof identityId !== 'string' || !UUID_PATTERN.test(identityId)) {
      throw new RegistryError('invalid_identity', 'identityId must be a registry UUID.', 400);
    }
    const key = requireNormalized(code);
    return withWriteTransaction(this.db, () => {
      const identity = identityById(this.db, identityId);
      if (!identity) throw new RegistryError('unknown_identity', 'Unknown registry identity.', 404);
      if (identity.state === 'retired') {
        throw new RegistryError('identity_retired', 'A retired identity accepts no new aliases.', 409);
      }
      const owner = identityByCode(this.db, key);
      if (owner) {
        throw new RegistryError(
          'code_reserved',
          owner.id === identityId ? `Code ${key} already belongs to this device.` : `Code ${key} is already reserved.`,
          409,
        );
      }
      const now = isoNow();
      this.db
        .prepare("INSERT INTO code (key, identity_id, role, reserved_at, published_at) VALUES (?, ?, 'alias', ?, NULL)")
        .run(key, identityId, now);
      this.db.prepare('UPDATE identity SET updated_at = ? WHERE id = ?').run(now, identityId);
      return publicIdentity(this.db, identityId);
    });
  }

  /**
   * Retires a device: the code keeps its reservation forever and stops
   * routing. Nothing is redirected to a replacement object.
   */
  retire({ code } = {}) {
    const key = requireNormalized(code);
    return withWriteTransaction(this.db, () => {
      const identity = identityByCode(this.db, key);
      if (!identity) throw new RegistryError('unknown_code', 'Unknown equipment code.', 404);
      if (identity.state !== 'retired') {
        const now = isoNow();
        this.db.prepare("UPDATE identity SET state = 'retired', updated_at = ? WHERE id = ?").run(now, identity.id);
        this.db.prepare('UPDATE code SET published_at = NULL WHERE identity_id = ?').run(identity.id);
      }
      return publicIdentity(this.db, identity.id);
    });
  }

  /** Full portable snapshot (the only backup/restore format). */
  exportSnapshot() {
    const identities = readAll(
      this.db,
      `SELECT id, state, company_id AS companyId, asset_id AS assetId,
              created_at AS createdAt, updated_at AS updatedAt
         FROM identity ORDER BY id`,
    );
    for (const identity of identities) {
      identity.codes = codesOf(this.db, identity.id).map((entry) => ({
        code: entry.code,
        role: entry.role,
        reservedAt: entry.reservedAt,
        publishedAt: entry.publishedAt ?? null,
      }));
    }
    const snapshot = {
      version: SNAPSHOT_VERSION,
      generatedAt: isoNow(),
      identities,
      checksum: snapshotChecksum(identities),
    };
    return snapshot;
  }

  /**
   * Atomically replaces the whole registry from a snapshot. Validation runs
   * before the transaction opens, so a snapshot with duplicate codes, a
   * missing primary or an inconsistent state changes nothing. This is also
   * the documented migration path: a new installation is loaded from the
   * old one, targets included, without recreating identity UUIDs.
   */
  importSnapshot(snapshot, { mode = 'replace', allowEmpty = false } = {}) {
    if (mode !== 'replace') {
      throw new RegistryError('invalid_mode', 'Only mode "replace" is supported.', 400);
    }
    const identities = validateSnapshot(snapshot);
    if (identities.length === 0 && !allowEmpty) {
      throw new RegistryError('empty_snapshot', 'Refusing to replace the registry with an empty snapshot.', 400);
    }
    const now = isoNow();
    withWriteTransaction(this.db, () => {
      this.db.exec('DELETE FROM code');
      this.db.exec('DELETE FROM identity');
      const insertIdentity = this.db.prepare(
        `INSERT INTO identity (id, state, company_id, asset_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const insertCode = this.db.prepare(
        'INSERT INTO code (key, identity_id, role, reserved_at, published_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const identity of identities) {
        insertIdentity.run(
          identity.id,
          identity.state,
          identity.companyId ?? null,
          identity.assetId ?? null,
          identity.createdAt ?? now,
          identity.updatedAt ?? now,
        );
        for (const entry of identity.codes) {
          insertCode.run(entry.code, identity.id, entry.role, entry.reservedAt ?? now, entry.publishedAt ?? null);
        }
      }
    });
    return { imported: identities.length, codes: identities.reduce((sum, item) => sum + item.codes.length, 0) };
  }

  /** Verified codes only, as the proxy needs them: old aliases included. */
  routingEntries() {
    const rows = readAll(
      this.db,
      `SELECT c.key AS code
         FROM code c JOIN identity i ON i.id = c.identity_id
        WHERE i.state = 'verified' AND i.company_id IS NOT NULL AND i.asset_id IS NOT NULL
        ORDER BY c.key`,
    );
    return rows.map((row) => ({ code: row.code, path: `/go/equipment/${row.code}` }));
  }
}

function snapshotChecksum(identities) {
  const canonical = identities
    .map((identity) => ({
      id: identity.id,
      state: identity.state,
      companyId: identity.companyId ?? null,
      assetId: identity.assetId ?? null,
      createdAt: identity.createdAt ?? null,
      updatedAt: identity.updatedAt ?? null,
      codes: [...identity.codes]
        .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
        .map((entry) => ({
          code: entry.code,
          role: entry.role,
          reservedAt: entry.reservedAt ?? null,
          publishedAt: entry.publishedAt ?? null,
        })),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function validateSnapshot(snapshot) {
  const fail = (message, code = 'invalid_snapshot') => {
    throw new RegistryError(code, message, 400);
  };
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) fail('Snapshot must be an object.');
  if (snapshot.version !== SNAPSHOT_VERSION) fail(`Unsupported snapshot version (expected ${SNAPSHOT_VERSION}).`);
  if (!Array.isArray(snapshot.identities)) fail('Snapshot has no identities array.');
  const ids = new Set();
  const keys = new Set();
  const states = new Set(['pending', 'verified', 'retired']);
  const roles = new Set(['primary', 'alias']);
  const identities = snapshot.identities.map((identity) => {
    if (!identity || typeof identity !== 'object') fail('Identity must be an object.');
    if (typeof identity.id !== 'string' || !UUID_PATTERN.test(identity.id)) fail('Identity id must be a registry UUID.');
    if (ids.has(identity.id)) fail(`Duplicate identity id ${identity.id}.`, 'duplicate_identity');
    ids.add(identity.id);
    if (!states.has(identity.state)) fail(`Unknown identity state for ${identity.id}.`);
    const companyId = identity.companyId ?? null;
    const assetId = identity.assetId ?? null;
    if ((companyId === null) !== (assetId === null)) fail(`Half a target on ${identity.id}.`);
    if (identity.state === 'verified' && (!companyId || !assetId)) fail(`Verified identity ${identity.id} has no target.`);
    if (!Array.isArray(identity.codes) || identity.codes.length === 0) fail(`Identity ${identity.id} has no codes.`);
    let primaries = 0;
    const codes = identity.codes.map((entry) => {
      if (!entry || typeof entry !== 'object') fail('Code entry must be an object.');
      const key = normalizeCode(entry.code);
      if (!key) fail(`Invalid code in snapshot: ${String(entry.code)}.`);
      if (key !== entry.code) fail(`Code ${String(entry.code)} is not normalized (${key}).`);
      if (keys.has(key)) fail(`Duplicate code ${key}.`, 'duplicate_code');
      keys.add(key);
      if (!roles.has(entry.role)) fail(`Unknown code role for ${key}.`);
      if (entry.role === 'primary') primaries += 1;
      return {
        code: key,
        role: entry.role,
        reservedAt: typeof entry.reservedAt === 'string' ? entry.reservedAt : null,
        publishedAt: typeof entry.publishedAt === 'string' ? entry.publishedAt : null,
      };
    });
    if (primaries !== 1) fail(`Identity ${identity.id} must have exactly one primary code.`);
    return {
      id: identity.id,
      state: identity.state,
      companyId,
      assetId,
      createdAt: typeof identity.createdAt === 'string' ? identity.createdAt : null,
      updatedAt: typeof identity.updatedAt === 'string' ? identity.updatedAt : null,
      codes,
    };
  });
  if (snapshot.checksum !== undefined && snapshot.checksum !== null) {
    if (typeof snapshot.checksum !== 'string' || snapshot.checksum !== snapshotChecksum(identities)) {
      fail('Snapshot checksum does not match its contents.', 'snapshot_checksum');
    }
  }
  return identities;
}
