#!/usr/bin/env node
// CLI of the equipment registry. The HTTP API is the only writer used by the
// application; this entry point adds start/stop, backup and the routing file.
//
//   node --experimental-sqlite src/cli.mjs serve
//   node --experimental-sqlite src/cli.mjs export --out snapshot.json
//   node --experimental-sqlite src/cli.mjs import --from snapshot.json
//   node --experimental-sqlite src/cli.mjs routing --format nginx-map --out equipment-routes.map
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRegistryDb } from './store.mjs';
import { EquipmentRegistry } from './service.mjs';
import { createRegistryServer } from './server.mjs';
import { renderCaddyFragment, renderNginxMap } from './routing.mjs';
import { readLegacyLedger, snapshotFromLedger } from './legacy-ledger.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB = resolve(HERE, '..', 'data', 'registry.sqlite');

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const name = token.slice(2);
    const next = rest[index + 1];
    if (name === 'print' || name === 'allow-empty') {
      flags[name] = true;
      continue;
    }
    if (next === undefined || next.startsWith('--')) throw new Error(`Missing value for --${name}`);
    flags[name] = next;
    index += 1;
  }
  return { command, flags };
}

function log(line) {
  process.stdout.write(`${line}\n`);
}

async function serve(flags) {
  const token = process.env.EQUIPMENT_REGISTRY_TOKEN ?? '';
  if (!token) throw new Error('EQUIPMENT_REGISTRY_TOKEN is required to serve');
  const host = process.env.EQUIPMENT_REGISTRY_HOST ?? '127.0.0.1';
  const port = Number(process.env.EQUIPMENT_REGISTRY_PORT ?? flags.port ?? 30310);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid port');
  const dbPath = flags.db ?? process.env.EQUIPMENT_REGISTRY_DB ?? DEFAULT_DB;
  const db = openRegistryDb(dbPath);
  const server = createRegistryServer({ registry: new EquipmentRegistry(db), token, log });
  await new Promise((ready, fail) => {
    server.once('error', fail);
    server.listen(port, host, ready);
  });
  log(`equipment-registry listening on http://${host}:${port} (db ${dbPath})`);
  const stop = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

function withRegistry(flags, fn) {
  const dbPath = flags.db ?? process.env.EQUIPMENT_REGISTRY_DB ?? DEFAULT_DB;
  const db = openRegistryDb(dbPath);
  try {
    return fn(new EquipmentRegistry(db), dbPath);
  } finally {
    db.close();
  }
}

function exportCommand(flags) {
  withRegistry(flags, (registry) => {
    const snapshot = registry.exportSnapshot();
    const payload = `${JSON.stringify(snapshot, null, 2)}\n`;
    if (flags.out) writeFileSync(flags.out, payload);
    else process.stdout.write(payload);
    log(`exported ${snapshot.identities.length} identities to ${flags.out ?? 'stdout'}`);
  });
}

function importCommand(flags) {
  if (!flags.from) throw new Error('--from is required');
  const snapshot = JSON.parse(readFileSync(flags.from, 'utf8'));
  withRegistry(flags, (registry) => {
    const result = registry.importSnapshot(snapshot, { mode: 'replace', allowEmpty: flags['allow-empty'] === true });
    log(`imported ${result.imported} identities, ${result.codes} codes`);
  });
}

function routingCommand(flags) {
  const format = flags.format ?? 'nginx-map';
  let entries;
  if (flags.from) {
    const snapshot = JSON.parse(readFileSync(flags.from, 'utf8'));
    withRegistry({ ...flags, db: flags.db ?? `:memory:` }, (registry) => {
      registry.importSnapshot(snapshot, { mode: 'replace', allowEmpty: true });
      entries = registry.routingEntries();
    });
  } else {
    withRegistry(flags, (registry) => {
      entries = registry.routingEntries();
    });
  }
  const body =
    format === 'json'
      ? `${JSON.stringify({ entries, generatedAt: new Date().toISOString() }, null, 2)}\n`
      : format === 'caddy'
        ? renderCaddyFragment(entries, { targetHost: flags['target-host'] })
        : renderNginxMap(entries, { source: flags.from ? `snapshot ${flags.from}` : 'equipment-registry' });
  if (flags.out) writeFileSync(flags.out, body);
  else process.stdout.write(body);
  log(`${entries.length} routing entries (${format}) -> ${flags.out ?? 'stdout'}`);
}

function importLedgerCommand(flags) {
  if (!flags.from) throw new Error('--from is required (path to the local inventory.db)');
  const ledger = readLegacyLedger(flags.from, { companyId: flags.company });
  const snapshot = snapshotFromLedger(ledger);
  const verified = snapshot.identities.filter((identity) => identity.state === 'verified').length;
  if (flags['snapshot-out']) {
    writeFileSync(flags['snapshot-out'], `${JSON.stringify(snapshot, null, 2)}\n`);
    log(
      `ledger ${ledger.company}: ${snapshot.identities.length} identities (${verified} verified) -> ${flags['snapshot-out']} (not imported)`,
    );
    return;
  }
  withRegistry(flags, (registry) => {
    const result = registry.importSnapshot(snapshot, { mode: 'replace' });
    log(`ledger ${ledger.company}: imported ${result.imported} identities, ${result.codes} codes (${verified} verified)`);
  });
}

function requireFlags(flags, names) {
  for (const name of names) {
    if (!flags[name]) throw new Error(`--${name} is required`);
  }
}

/** Reserve a new code as pending (never reuses an already reserved code). */
function reserveCommand(flags) {
  requireFlags(flags, ['code', 'company', 'asset']);
  withRegistry(flags, (registry) => {
    const identity = registry.reserve({ code: flags.code, companyId: flags.company, assetId: flags.asset });
    log(`reserved ${flags.code} for asset ${flags.asset} (identity ${identity.identityId ?? identity.id}, state ${identity.state})`);
  });
}

/**
 * Publish a code for a device: reserve if new (idempotent when it already
 * belongs to this very target), then confirm so the label can be printed.
 * A code bound to another asset/company, a retired code or another device's
 * reservation fails with 409 and changes nothing.
 */
function confirmCommand(flags) {
  requireFlags(flags, ['code', 'company', 'asset']);
  withRegistry(flags, (registry) => {
    try {
      registry.reserve({ code: flags.code, companyId: flags.company, assetId: flags.asset });
    } catch (error) {
      if (error?.status !== 409) throw error;
    }
    const identity = registry.confirm({ code: flags.code, companyId: flags.company, assetId: flags.asset });
    log(`confirmed ${flags.code} -> company ${flags.company}, asset ${flags.asset} (identity ${identity.identityId ?? identity.id}, state ${identity.state})`);
  });
}

/** Print what the registry knows: by --code (resolve) or by --company/--asset (by-target). */
function statusCommand(flags) {
  const dbPath = flags.db ?? process.env.EQUIPMENT_REGISTRY_DB ?? DEFAULT_DB;
  const db = openRegistryDb(dbPath);
  try {
    const registry = new EquipmentRegistry(db);
    if (flags.company && flags.asset) {
      process.stdout.write(`${JSON.stringify(registry.byTarget({ companyId: flags.company, assetId: flags.asset }), null, 2)}\n`);
      return;
    }
    if (flags.code) {
      try {
        process.stdout.write(`${JSON.stringify(registry.resolve({ code: flags.code }), null, 2)}\n`);
      } catch (error) {
        process.stdout.write(`${JSON.stringify({ code: flags.code, routable: false, error: error?.message ?? String(error) })}\n`);
      }
      return;
    }
    throw new Error('--code or --company with --asset is required');
  } finally {
    db.close();
  }
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  switch (command) {
    case 'serve':
      return serve(flags);
    case 'export':
      return exportCommand(flags);
    case 'import':
      return importCommand(flags);
    case 'import-ledger':
      return importLedgerCommand(flags);
    case 'routing':
      return routingCommand(flags);
    case 'reserve':
      return reserveCommand(flags);
    case 'confirm':
      return confirmCommand(flags);
    case 'status':
      return statusCommand(flags);
    default:
      throw new Error(
        'Usage: cli.mjs <serve|export|import|import-ledger|routing|reserve|confirm|status> [--db path] [--out path] [--from path] [--company id] [--asset id] [--code CODE] [--snapshot-out path] [--format nginx-map|json|caddy]',
      );
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
