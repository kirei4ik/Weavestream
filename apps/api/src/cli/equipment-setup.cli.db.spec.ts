// Opt-in PTY. Without WEAVESTREAM_EQUIPMENT_SETUP_CLI=1 this file only
// registers a skipped suite: it does not load pg, read a password file,
// or open a socket. From the repo root, Node 24 on PATH:
//   WEAVESTREAM_EQUIPMENT_SETUP_CLI=1 \
//   WEAVESTREAM_TEST_PG_MODULE=/opt/pg/node_modules/pg \
//   WEAVESTREAM_TEST_PGPASSWORD_FILE=/run/secrets/pgpass \
//   NODE_OPTIONS=--experimental-vm-modules \
//   pnpm --dir apps/api exec jest --testPathPatterns=cli/equipment-setup.cli.db.spec.ts --runInBand
// WEAVESTREAM_TEST_PG_MODULE is optional when `pg` resolves from this package.
// The password file holds one trimmed token and is never printed.
// Defaults: host 127.0.0.1, port 33432, user weavestream. Optional knobs:
// WEAVESTREAM_TEST_PGHOST (loopback only), WEAVESTREAM_TEST_PGPORT, WEAVESTREAM_TEST_PGUSER.
// Creates ws_2ah4_setup_<8 hex> and does not drop it. The child is
// `node dist/cli.js equipment-setup` on a python PTY (48x160). DATABASE_URL
// and the synthetic token travel in a 0600 file, not argv. Success also needs
// APP_URL and EQUIPMENT_ID_BASE_URL on one loopback origin with path
// /go/equipment. Keystrokes: company Enter, create-all a+Enter, fill space+Enter,
// confirm y; repeat company Enter then y; cancel company Enter then n.
// The registry mock is loopback only.
import { spawn, spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const ENABLED = process.env.WEAVESTREAM_EQUIPMENT_SETUP_CLI === '1';
const describeCli = ENABLED ? describe : describe.skip;
const REPO = path.resolve(__dirname, '../../../..');
const DB_PACKAGE = path.join(REPO, 'packages/db');
const CLI = path.join(REPO, 'apps/api/dist/cli.js');
const NAME_FILE = path.join(tmpdir(), 'ws-2ah4-setup-db-name.txt');

describeCli('equipment-setup CLI on a disposable database', () => {
  const token = randomBytes(24).toString('hex');
  const calls = { health: 0, byTarget: 0, reserve: 0, confirm: 0 };
  let server: Server;
  let registryUrl = '';
  let databaseUrl = '';
  let dbName = '';
  let prisma: PrismaClient;
  let companyId = '';

  beforeAll(async () => {
    const passwordFile = process.env.WEAVESTREAM_TEST_PGPASSWORD_FILE;
    if (!passwordFile) throw new Error('WEAVESTREAM_TEST_PGPASSWORD_FILE is required for this opt-in test');
    const password = readFileSync(passwordFile, 'utf8').trim();
    if (!password || password.includes('\n') || password.split(':').length >= 5) {
      throw new Error('password file must be one token, not a multi-field pgpass line');
    }
    const pg = loadPgClient();
    const host = loopbackHost(process.env.WEAVESTREAM_TEST_PGHOST ?? '127.0.0.1');
    const port = pgPort(process.env.WEAVESTREAM_TEST_PGPORT ?? '33432');
    const user = process.env.WEAVESTREAM_TEST_PGUSER ?? 'weavestream';
    dbName = await createDisposableDatabase(pg, { host, port, user, password });
    writeFileSync(NAME_FILE, dbName);
    databaseUrl = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${dbName}`;
    const migrated = spawnSync('pnpm', ['--dir', DB_PACKAGE, 'exec', 'prisma', 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: 'utf8',
    });
    if (migrated.status !== 0) {
      throw new Error(`migrate deploy failed (${migrated.status}): ${migrated.stderr}`);
    }
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    const current = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (current[0]?.name !== dbName) throw new Error('refusing to seed: connected database is not the disposable one');
    const company = await prisma.company.create({
      data: { name: 'WS-2AH4 Fixture', slug: `ws-2ah4-${dbName.slice(-8)}` },
    });
    companyId = company.id;
    await prisma.assetLayout.create({
      data: {
        name: 'Old computer',
        slug: 'computer',
        icon: 'laptop',
        color: '#60a5fa',
        fields: {
          create: {
            name: 'Model',
            slug: 'model',
            fieldType: 'TEXT',
            position: 0,
            isPrimary: false,
            visibleToClients: true,
            showInTable: false,
            options: {},
          },
        },
      },
    });
    await prisma.assetLayout.create({
      data: {
        name: 'Old NAS',
        slug: 'nas',
        icon: 'box',
        color: '#f59e0b',
        archivedAt: new Date('2020-01-01T00:00:00.000Z'),
      },
    });
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/healthz') {
        calls.health += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      if (url.pathname.endsWith('/reserve')) calls.reserve += 1;
      if (url.pathname.endsWith('/confirm')) calls.confirm += 1;
      if ((req.headers.authorization ?? '') !== `Bearer ${token}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"error":"unauthorized"}');
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/by-target') {
        calls.byTarget += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"code":null,"codes":[]}');
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not_found"}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('registry mock has no port');
    registryUrl = `http://127.0.0.1:${address.port}`;
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }, 30_000);

  it('runs success, repeat and cancel through a real PTY', async () => {
    const env = {
      ...process.env,
      DATABASE_URL: databaseUrl,
      APP_URL: 'http://127.0.0.1:3000',
      EQUIPMENT_ID_BASE_URL: 'http://127.0.0.1:3000/go/equipment',
      EQUIPMENT_REGISTRY_URL: registryUrl,
      EQUIPMENT_REGISTRY_TOKEN: token,
    };
    const first = await pty(CLI, env, [
      ['Вопрос: компания', '\r'],
      ['Вопрос: создать типы', 'a\r'],
      ['Вопрос: дополнить поля', ' \r'],
      ['Вопрос: подтверждение', 'y'],
    ]);
    expect(first.code).toBe(0);
    expect(first.output).toContain('Применено:');
    expect(first.output).toContain('Влияние глобальное');
    expect(first.output).toContain('Живой QR не проверялся');
    expect(first.output).toContain('Генератора номеров нет');
    expect(first.output).toContain('Стоп до записи, nas:');
    expect(first.output).not.toContain(token);
    expect(first.output.toLowerCase()).not.toContain('печать готова');

    const audits = await prisma.auditLog.count({
      where: { action: { in: ['layout.create', 'layout.field.added'] }, userAgent: 'cli' },
    });
    expect(audits).toBeGreaterThan(0);

    const second = await pty(CLI, env, [
      ['Вопрос: компания', '\r'],
      ['Вопрос: подтверждение', 'y'],
    ]);
    expect(second.code).toBe(0);
    expect(second.output).toContain('Изменений нет');
    expect(second.output).toContain('Аудит не записывался');
    expect(second.output).not.toContain(token);

    const third = await pty(CLI, env, [
      ['Вопрос: компания', '\r'],
      ['Вопрос: подтверждение', 'n'],
    ]);
    expect(third.code).toBe(2);
    expect(third.output).toContain('Отменено. База не изменена.');
    expect(third.output).not.toContain(token);

    expect(await prisma.auditLog.count({
      where: { action: { in: ['layout.create', 'layout.field.added'] }, userAgent: 'cli' },
    })).toBe(audits);
    expect(calls.reserve).toBe(0);
    expect(calls.confirm).toBe(0);
    expect(calls.health).toBeGreaterThan(0);
    expect(calls.byTarget).toBeGreaterThan(0);

    const layouts = await prisma.assetLayout.findMany({
      where: { slug: { in: ['computer', 'office', 'peripheral', 'server', 'network', 'nas'] } },
      include: { fields: { where: { archivedAt: null }, orderBy: { position: 'asc' } } },
    });
    const bySlug = new Map(layouts.map((layout) => [layout.slug, layout]));
    expect(bySlug.get('nas')?.archivedAt).toBeTruthy();
    expect(layouts.filter((layout) => layout.slug === 'nas')).toHaveLength(1);
    for (const slug of ['office', 'peripheral', 'server', 'network']) {
      const layout = bySlug.get(slug);
      expect(layout?.archivedAt).toBeNull();
      expect(layout?.fields.map((item) => item.slug)).toEqual([
        'inventory_no',
        'model',
        'serial',
        'label_status',
        'printed_at',
        'applied_at',
        'label_actor',
      ]);
      expect(layout?.fields.map((item) => item.isPrimary)).toEqual([true, false, false, false, false, false, false]);
      expect(layout?.fields.every((item) => item.visibleToClients === false)).toBe(true);
      expect(layout?.fields.slice(0, 3).every((item) => item.fieldType === 'TEXT')).toBe(true);
      expect(layout?.fields.find((item) => item.slug === 'label_status')).toMatchObject({
        fieldType: 'DROPDOWN',
        showInTable: false,
      });
      expect(layout?.fields.find((item) => item.slug === 'printed_at')).toMatchObject({
        fieldType: 'DATETIME',
        showInTable: false,
      });
    }
    const computer = bySlug.get('computer');
    const model = computer?.fields.find((item) => item.slug === 'model');
    expect(model).toMatchObject({ name: 'Model', visibleToClients: true, isPrimary: false, fieldType: 'TEXT' });
    expect(computer?.fields.find((item) => item.slug === 'inventory_no')).toMatchObject({
      isPrimary: true,
      visibleToClients: false,
      name: 'Инвентарный номер',
    });
    expect(computer?.fields.find((item) => item.slug === 'serial')).toMatchObject({
      isPrimary: false,
      visibleToClients: false,
    });
    expect(await prisma.asset.count({ where: { companyId } })).toBe(0);
    expect(await prisma.assetFieldValue.count({ where: { companyId } })).toBe(0);
  }, 120_000);
});

interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

interface PgConnect {
  host: string;
  port: number;
  user: string;
  password: string;
}

function loadPgClient(): new (config: PgConnect & { database: string }) => PgClient {
  const from = createRequire(__filename);
  const spec = process.env.WEAVESTREAM_TEST_PG_MODULE;
  let loaded: { Client?: new (config: PgConnect & { database: string }) => PgClient };
  try {
    loaded = spec ? from(spec) : from('pg');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      spec
        ? `could not load pg from WEAVESTREAM_TEST_PG_MODULE (${reason})`
        : `pg does not resolve from this package (${reason}). Set WEAVESTREAM_TEST_PG_MODULE to the installed pg entry.`,
    );
  }
  if (!loaded.Client) throw new Error('pg module has no Client export');
  return loaded.Client;
}

function loopbackHost(host: string): string {
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error('this test connects to a loopback Postgres host only');
  }
  return host;
}

function pgPort(raw: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('WEAVESTREAM_TEST_PGPORT is not a port');
  return port;
}

async function createDisposableDatabase(Client: new (config: PgConnect & { database: string }) => PgClient, connect: PgConnect): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const name = `ws_2ah4_setup_${randomBytes(4).toString('hex')}`;
    if (!/^ws_2ah4_setup_[a-f0-9]{8}$/.test(name)) continue;
    const existing = await withPg(Client, connect, 'postgres', (query) =>
      query('SELECT datname FROM pg_database WHERE datname = $1', [name]),
    );
    if (existing.rows.length > 0) continue;
    await withPg(Client, connect, 'postgres', (query) => query(`CREATE DATABASE "${name}"`));
    const check = await withPg(Client, connect, name, (query) => query('SELECT current_database() AS name'));
    if (check.rows[0]?.name !== name) throw new Error('created database did not match the requested name');
    return name;
  }
  throw new Error('could not allocate a disposable database name');
}

async function withPg<T>(
  Client: new (config: PgConnect & { database: string }) => PgClient,
  connect: PgConnect,
  database: string,
  run: (query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>) => Promise<T>,
): Promise<T> {
  const client = new Client({ ...connect, database });
  await client.connect();
  try {
    return await run((sql, params) => {
      if (/\bDROP\b/i.test(sql)) throw new Error('DROP is not used by this test');
      return client.query(sql, params);
    });
  } finally {
    await client.end();
  }
}

function pty(
  cli: string,
  env: NodeJS.ProcessEnv,
  steps: Array<[string, string]>,
): Promise<{ code: number; output: string }> {
  const scriptPath = path.join(tmpdir(), `ws-2ah4-pty-${randomUUID()}.py`);
  const envPath = path.join(tmpdir(), `ws-2ah4-env-${randomUUID()}.json`);
  writeFileSync(scriptPath, PYTHON);
  writeFileSync(envPath, JSON.stringify(env), { mode: 0o600 });
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [scriptPath, cli, envPath, JSON.stringify(steps), '30', process.execPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const finish = () => {
      rmSync(scriptPath, { force: true });
      rmSync(envPath, { force: true });
    };
    child.on('error', (error) => {
      finish();
      reject(error);
    });
    child.on('close', (code) => {
      finish();
      if (stderr.trim()) stdout += `\n${stderr}`;
      resolve({ code: code ?? 1, output: stdout });
    });
  });
}

const PYTHON = String.raw`
import json, os, pty, select, subprocess, sys, time, fcntl, termios, struct
cli, env_path, raw_steps, timeout, node = sys.argv[1:]
env = json.loads(open(env_path).read())
os.remove(env_path)
steps = json.loads(raw_steps)
timeout = float(timeout)
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 48, 160, 0, 0))
proc = subprocess.Popen([node, cli, "equipment-setup"], stdin=slave, stdout=slave, stderr=slave, env=env, close_fds=True)
os.close(slave)
buf = b""
step = 0
deadline = time.time() + timeout
while time.time() < deadline:
    ready, _, _ = select.select([master], [], [], 0.2)
    if ready:
        try:
            chunk = os.read(master, 8192)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
    if step < len(steps) and steps[step][0].encode() in buf:
        time.sleep(0.25)
        os.write(master, steps[step][1].encode())
        step += 1
    if proc.poll() is not None:
        break
if proc.poll() is None:
    proc.kill()
    proc.wait(timeout=5)
try:
    while True:
        ready, _, _ = select.select([master], [], [], 0.1)
        if not ready:
            break
        chunk = os.read(master, 8192)
        if not chunk:
            break
        buf += chunk
except OSError:
    pass
os.close(master)
sys.stdout.buffer.write(buf)
raise SystemExit(proc.returncode if proc.returncode is not None else 1)
`;
