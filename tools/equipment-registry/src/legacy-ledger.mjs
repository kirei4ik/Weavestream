// One-off migration path from the local auto-numbering ledger
// (`inventory-auto/inventory.py`: SQLite with `config(company)` and
// `registry(uid, num, state)`).
//
// The ledger's `uid` is a WeaveStream asset id of one installation, so it is
// used only as the *initial target* of a new registry identity with its own
// fresh UUID. Verified rows become routable; every other row keeps its
// reservation as `pending`, because the registry must not publish what the
// ledger never confirmed. The ledger file is opened read-only and the source
// stays untouched.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { normalizeCode } from './normalize.mjs';
import { RegistryError } from './service.mjs';

export function readLegacyLedger(path, { companyId } = {}) {
  if (!existsSync(path)) {
    throw new RegistryError('ledger_missing', `Ledger not found: ${path}`, 400);
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name),
    );
    if (!tables.has('registry') || !tables.has('config')) {
      throw new RegistryError('ledger_invalid', 'The ledger has no registry/config tables.', 400);
    }
    const config = db.prepare('SELECT company FROM config').all();
    if (config.length !== 1 || typeof config[0].company !== 'string' || !config[0].company) {
      throw new RegistryError('ledger_invalid', 'The ledger must describe exactly one company.', 400);
    }
    const company = config[0].company;
    if (companyId && companyId !== company) {
      throw new RegistryError('ledger_company', `Ledger belongs to ${company}, not ${companyId}.`, 400);
    }
    const rows = db
      .prepare('SELECT uid, num, state FROM registry ORDER BY num')
      .all()
      .map((row) => ({ uid: String(row.uid), num: String(row.num ?? ''), state: String(row.state ?? '') }));
    const seen = new Set();
    const entries = rows.map((row) => {
      const code = normalizeCode(row.num);
      if (!code) throw new RegistryError('ledger_invalid', `Ledger row ${row.uid} has no usable number.`, 400);
      if (seen.has(code)) throw new RegistryError('ledger_duplicate', `Ledger repeats the number ${code}.`, 400);
      seen.add(code);
      if (!row.uid) throw new RegistryError('ledger_invalid', `Ledger row ${code} has no asset id.`, 400);
      return { uid: row.uid, code, verified: row.state === 'verified' };
    });
    return { company, entries };
  } finally {
    db.close();
  }
}

/**
 * Builds a registry snapshot from a ledger. The caller supplies the identity
 * UUIDs (default: fresh ones), so a re-run never reuses the UUID of another
 * installation.
 */
export function snapshotFromLedger(ledger, { identityId = () => randomUUID(), now = () => new Date().toISOString() } = {}) {
  return {
    version: 1,
    generatedAt: now(),
    identities: ledger.entries.map((entry) => {
      const at = now();
      return {
        id: identityId(),
        state: entry.verified ? 'verified' : 'pending',
        companyId: ledger.company,
        assetId: entry.uid,
        createdAt: at,
        updatedAt: at,
        codes: [
          {
            code: entry.code,
            role: 'primary',
            reservedAt: at,
            publishedAt: entry.verified ? at : null,
          },
        ],
      };
    }),
  };
}
