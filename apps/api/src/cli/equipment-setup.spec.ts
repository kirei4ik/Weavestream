import type { PrismaClient } from '@prisma/client';
import type { PromptObject } from 'prompts';
import { ADMIN_PRIVATE_ENDPOINT_CIDRS } from '../common/egress/private-cidrs';
import * as egress from '../common/egress/safe-fetch';
import {
  applyPlan,
  checkRegistry,
  classifyLayouts,
  equipmentGoCheck,
  redactSecrets,
  registryEndpoint,
  runEquipmentSetup,
  type LayoutRow,
} from './equipment-setup';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const COMPUTER = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'synthetic-registry-token-not-real';

function layout(partial: Partial<LayoutRow> & Pick<LayoutRow, 'id' | 'slug'>): LayoutRow {
  return {
    name: partial.slug,
    isActive: true,
    version: 1,
    archivedAt: null,
    fields: [],
    ...partial,
  };
}

function field(
  slug: string,
  extra: Partial<LayoutRow['fields'][number]> = {},
): LayoutRow['fields'][number] {
  return {
    slug,
    name: slug,
    fieldType: 'TEXT',
    isPrimary: false,
    visibleToClients: true,
    archivedAt: null,
    ...extra,
  };
}

interface Memory {
  companies: { id: string; name: string; isActive: boolean }[];
  layouts: LayoutRow[];
  fields: Array<Record<string, unknown> & { id: string; assetLayoutId: string; slug: string; position: number }>;
  audits: Array<Record<string, unknown>>;
  transactions: number;
  updates: number;
  failLayoutCreate?: boolean;
  afterLock?: (db: Memory) => void;
}

function memory(seed?: Partial<Memory>): { db: Memory; prisma: PrismaClient } {
  const db: Memory = {
    companies: seed?.companies ?? [{ id: COMPANY, name: 'Fixture', isActive: true }],
    layouts: seed?.layouts ?? [],
    fields: seed?.fields ?? [],
    audits: [],
    transactions: 0,
    updates: 0,
    failLayoutCreate: seed?.failLayoutCreate,
    afterLock: seed?.afterLock,
  };
  const client = {
    company: {
      findMany: async () => db.companies,
    },
    assetLayout: {
      findMany: async () => db.layouts.map((item) => ({ ...item, fields: fieldsOf(db, item.id, item.fields) })),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (db.failLayoutCreate) {
          const error = new Error('unique') as Error & { code: string };
          error.code = 'P2002';
          throw error;
        }
        const id = `layout-${db.layouts.length + 1}`;
        db.layouts.push(
          layout({
            id,
            slug: String(data.slug),
            name: String(data.name),
            version: 1,
            fields: [],
          }),
        );
        return { id, ...data, version: 1 };
      },
      updateMany: async () => {
        db.updates += 1;
        return { count: 1 };
      },
      aggregate: async () => ({ _max: { position: db.layouts.length } }),
    },
    assetField: {
      findMany: async ({ where }: { where: { assetLayoutId: string } }) =>
        db.fields.filter((item) => item.assetLayoutId === where.assetLayoutId),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const id = `field-${db.fields.length + 1}`;
        const row = { id, ...data, position: Number(data.position) };
        db.fields.push(row as Memory['fields'][number]);
        return row;
      },
      update: () => {
        throw new Error('existing field updated');
      },
    },
    assetFieldValue: { findMany: async () => [] },
    asset: { count: async () => 0 },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        db.audits.push(data);
      },
    },
    $queryRaw: async () => {
      db.afterLock?.(db);
      return [];
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      db.transactions += 1;
      return fn(client);
    },
    $disconnect: async () => undefined,
  };
  return { db, prisma: client as unknown as PrismaClient };
}

function fieldsOf(db: Memory, layoutId: string, seeded: LayoutRow['fields']): LayoutRow['fields'] {
  const created = db.fields
    .filter((item) => item.assetLayoutId === layoutId)
    .map((item) => field(String(item.slug), item as Partial<LayoutRow['fields'][number]>));
  return [...seeded, ...created];
}

function script(answers: Record<string, unknown>) {
  const lines: string[] = [];
  const ask = async (question: PromptObject) => {
    const name = String(question.name);
    if (!Object.prototype.hasOwnProperty.call(answers, name)) return undefined;
    return answers[name];
  };
  return {
    lines,
    ask,
    log: (line: string) => lines.push(line),
    warn: (line: string) => lines.push(line),
  };
}

describe('equipment setup wizard', () => {
  it('checks the configured receiver and does not claim a live QR', () => {
    expect(equipmentGoCheck({}).structured).toBe(false);
    expect(
      equipmentGoCheck({
        APP_URL: 'http://127.0.0.1:3000',
        EQUIPMENT_ID_BASE_URL: 'https://it.example/go/equipment',
      }).structured,
    ).toBe(false);
    expect(
      equipmentGoCheck({
        APP_URL: 'http://127.0.0.1:3000',
        EQUIPMENT_ID_BASE_URL: 'http://127.0.0.1:3000/go/other',
      }).structured,
    ).toBe(false);
    const go = equipmentGoCheck({
      APP_URL: 'http://127.0.0.1:3000',
      EQUIPMENT_ID_BASE_URL: 'http://127.0.0.1:3000/go/equipment/',
    });
    expect(go.path).toBe('/go/equipment/IT-00042');
    expect(go.structured).toBe(true);
    expect(go.liveChecked).toBe(false);
  });

  it('refuses arguments before opening a database', async () => {
    const lines: string[] = [];
    const code = await runEquipmentSetup({
      argv: ['--token', TOKEN],
      log: (line) => lines.push(line),
      warn: (line) => lines.push(line),
    });
    expect(code).toBe(1);
    expect(lines.join('\n')).not.toContain(TOKEN);
    expect(lines.join('\n')).toContain('не принимает аргументы');
  });

  it('stops before writes when the install has no company', async () => {
    const { db, prisma } = memory({ companies: [] });
    const io = script({});
    const code = await runEquipmentSetup({
      env: { DATABASE_URL: 'postgresql://fixture@127.0.0.1/none' },
      prisma,
      ask: io.ask,
      log: io.log,
      warn: io.warn,
    });
    expect(code).toBe(2);
    expect(io.lines.join('\n')).toContain('/admin/companies');
    expect(io.lines.join('\n')).toContain('не выполнена');
    expect(db.transactions).toBe(0);
    expect(db.audits).toHaveLength(0);
  });

  it('cancels before the plan is applied', async () => {
    const { db, prisma } = memory();
    const io = script({ company: COMPANY, create: ['computer'], apply: false });
    const code = await runEquipmentSetup({
      env: { DATABASE_URL: 'postgresql://fixture@127.0.0.1/none' },
      prisma,
      ask: io.ask,
      log: io.log,
      warn: io.warn,
    });
    expect(code).toBe(2);
    expect(io.lines.join('\n')).toContain('Отменено. База не изменена.');
    expect(io.lines.join('\n')).toContain('До подтверждения записей нет.');
    expect(db.transactions).toBe(0);
  });

  it('blocks an archived slug and a non-text field without restoring either', () => {
    const slots = classifyLayouts([
      layout({ id: 'a', slug: 'nas', archivedAt: new Date('2020-01-01') }),
      layout({
        id: COMPUTER,
        slug: 'computer',
        fields: [field('serial', { fieldType: 'NUMBER', name: 'Serial' })],
      }),
    ]);
    expect(slots.find((slot) => slot.slug === 'nas')).toMatchObject({ kind: 'blocked' });
    expect(slots.find((slot) => slot.slug === 'computer')).toMatchObject({ kind: 'blocked' });
    expect(slots.find((slot) => slot.slug === 'office')).toMatchObject({ kind: 'create' });
  });

  it('adds only missing fields and does not rewrite an existing one', async () => {
    const { db, prisma } = memory({
      layouts: [
        layout({
          id: COMPUTER,
          slug: 'computer',
          name: 'Old computer',
          fields: [field('model', { name: 'Model', visibleToClients: true, isPrimary: false })],
        }),
      ],
    });
    const io = script({
      company: COMPANY,
      create: ['office'],
      fill: ['computer'],
      apply: true,
    });
    const code = await runEquipmentSetup({
      env: { DATABASE_URL: 'postgresql://fixture@127.0.0.1/none' },
      prisma,
      ask: io.ask,
      log: io.log,
      warn: io.warn,
      fetchImpl: jest.fn(),
    });
    expect(code).toBe(1);
    expect(io.lines.join('\n')).toContain('после отдельного подтверждения');
    expect(io.lines.join('\n')).not.toContain('Отменено');
    expect(io.lines.join('\n')).toContain('Влияние глобальное');
    expect(io.lines.join('\n')).toContain('Генератора номеров нет');
    expect(io.lines.join('\n')).toContain('Печать и подтверждение номера не готовы.');
    expect(db.fields.filter((item) => item.assetLayoutId === COMPUTER).map((item) => item.slug).sort()).toEqual([
      'applied_at',
      'inventory_no',
      'label_actor',
      'label_status',
      'printed_at',
      'serial',
    ]);
    const office = db.layouts.find((item) => item.slug === 'office');
    expect(office).toBeTruthy();
    const created = db.fields.map((item) => ({
      slug: item.slug,
      isPrimary: item.isPrimary,
      visibleToClients: item.visibleToClients,
      fieldType: item.fieldType,
      showInTable: item.showInTable,
    }));
    expect(created.filter((item) => item.slug === 'model').every((item) => item.isPrimary === false)).toBe(true);
    expect(created.filter((item) => item.slug === 'serial').every((item) => item.isPrimary === false)).toBe(true);
    expect(created.filter((item) => item.slug === 'inventory_no').every((item) => item.isPrimary === true)).toBe(true);
    expect(created.every((item) => item.visibleToClients === false)).toBe(true);
    for (const item of created) {
      if (item.slug === 'label_status') expect(item).toMatchObject({ fieldType: 'DROPDOWN', showInTable: false });
      else if (item.slug === 'printed_at' || item.slug === 'applied_at') expect(item).toMatchObject({ fieldType: 'DATETIME', showInTable: false });
      else if (item.slug === 'label_actor') expect(item).toMatchObject({ fieldType: 'TEXT', showInTable: false });
      else expect(item).toMatchObject({ fieldType: 'TEXT', showInTable: true });
    }
    const statusField = created.find((item) => item.slug === 'label_status') as { options?: unknown } | undefined;
    expect(statusField).toBeTruthy();
    expect(db.audits.map((item) => item.action).sort()).toEqual(
      ['layout.create', ...Array.from({ length: 13 }, () => 'layout.field.added')].sort(),
    );
    expect(db.audits.every((item) => item.actorId === null && item.ip === 'cli' && item.userAgent === 'cli')).toBe(true);
    expect(db.updates).toBe(1);

    const again = script({ company: COMPANY, apply: true });
    const second = await runEquipmentSetup({
      env: { DATABASE_URL: 'postgresql://fixture@127.0.0.1/none' },
      prisma,
      ask: again.ask,
      log: again.log,
      warn: again.warn,
    });
    expect(second).toBe(1);
    expect(again.lines.join('\n')).toContain('Аудит не записывался');
    expect(db.audits).toHaveLength(14);
    expect(db.transactions).toBe(1);
  });

  it('does not make inventory_no primary when the layout already has a primary field', async () => {
    const { db, prisma } = memory({
      layouts: [
        layout({
          id: COMPUTER,
          slug: 'computer',
          fields: [field('hostname', { isPrimary: true })],
        }),
      ],
    });
    const io = script({ company: COMPANY, create: [], fill: ['computer'], apply: true });
    await runEquipmentSetup({
      env: { DATABASE_URL: 'postgresql://fixture@127.0.0.1/none' },
      prisma,
      ask: io.ask,
      log: io.log,
      warn: io.warn,
    });
    expect(db.fields.find((item) => item.slug === 'inventory_no')?.isPrimary).toBe(false);
    expect(db.fields.find((item) => item.slug === 'model')?.isPrimary).toBe(false);
  });

  it('does not contact a non-loopback registry and keeps the token out of the output', async () => {
    const fetchImpl = jest.fn();
    const { prisma } = memory();
    const io = script({ company: COMPANY, create: [], apply: false });
    await runEquipmentSetup({
      env: {
        DATABASE_URL: 'postgresql://fixture@127.0.0.1/none',
        EQUIPMENT_REGISTRY_URL: 'https://it.example/registry',
        EQUIPMENT_REGISTRY_TOKEN: TOKEN,
      },
      prisma,
      ask: io.ask,
      log: io.log,
      warn: io.warn,
      fetchImpl,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(io.lines.join('\n')).toContain('Запрос не отправлялся');
    expect(io.lines.join('\n')).not.toContain(TOKEN);
    expect(redactSecrets(`token ${TOKEN}`, [TOKEN])).toBe('token [redacted]');
  });

  it('uses a prompted token only in memory for a loopback probe', async () => {
    const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/healthz')) return new Response('{"ok":true}', { status: 200 });
      const header = new Headers(init?.headers).get('authorization');
      expect(header).toBe('Bearer typed-token-value');
      return new Response(JSON.stringify({ code: null }), { status: 200 });
    });
    const result = await checkRegistry({
      env: { EQUIPMENT_REGISTRY_URL: 'http://127.0.0.1:9' },
      token: 'typed-token-value',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.ready).toBe(true);
    expect(result.summary).not.toContain('typed-token-value');
    expect(registryEndpoint('http://user:secret@127.0.0.1:9').mode).toBe('invalid');
    expect(registryEndpoint('https://it.example').mode).toBe('invalid');
    expect(registryEndpoint('http://equipment-registry:30310/?x=1').mode).toBe('invalid');
    expect(registryEndpoint('http://169.254.169.254/').mode).toBe('invalid');
    expect(registryEndpoint('http://169.254.1.1/').mode).toBe('invalid');
  });

  it('probes one configured internal origin through safeFetch and still blocks metadata', async () => {
    expect(registryEndpoint('http://equipment-registry:30310').mode).toBe('private');
    expect(registryEndpoint('http://10.8.0.4:30310').mode).toBe('private');
    expect(registryEndpoint('http://169.254.169.254/').mode).toBe('invalid');
    expect(registryEndpoint('http://169.254.1.1/').mode).toBe('invalid');
    const calls: egress.SafeFetchOptions[] = [];
    const real = egress.safeFetch;
    const spy = jest.spyOn(egress, 'safeFetch').mockImplementation(async (url, options) => {
      calls.push(options);
      return real(url, options);
    });
    const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
      const href = String(url);
      expect(href.startsWith('http://169.254.')).toBe(false);
      if (href.endsWith('/healthz')) return new Response('{"ok":true}', { status: 200 });
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
      if (href.includes('/v1/by-target')) return new Response(JSON.stringify({ code: null }), { status: 200 });
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
    });
    try {
      const result = await checkRegistry({
        env: { EQUIPMENT_REGISTRY_URL: 'http://equipment-registry:30310', EQUIPMENT_REGISTRY_TOKEN: TOKEN },
        token: TOKEN,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        resolve: async () => ['10.8.0.4'],
      });
      expect(result.ready).toBe(true);
      expect(result.liveChecked).toBe(true);
      expect(result.summary).not.toContain('не поддерживается');
      expect(calls.length).toBeGreaterThan(0);
      for (const options of calls) {
        expect(options.extraAllowedPrivateCidrs).toBe(ADMIN_PRIVATE_ENDPOINT_CIDRS);
        expect(options.redirect).toBe('error');
        expect(options.timeoutCoversBody).toBe(true);
        expect(options.maxResponseBytes).toBe(64 * 1024);
        expect(options.allowPrivateNetworks).toBeUndefined();
      }
      const beforeRedirect = fetchImpl.mock.calls.length;
      const redirected = await checkRegistry({
        env: { EQUIPMENT_REGISTRY_URL: 'http://10.8.0.4:30310', EQUIPMENT_REGISTRY_TOKEN: TOKEN },
        token: TOKEN,
        fetchImpl: (async (url: string) => {
          const href = String(url);
          expect(href.startsWith('http://169.254.')).toBe(false);
          if (href.endsWith('/healthz')) return new Response('{"ok":true}', { status: 200 });
          return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
        }) as unknown as typeof fetch,
      });
      expect(redirected.ready).toBe(false);
      expect(fetchImpl.mock.calls.length).toBe(beforeRedirect);
    } finally {
      spy.mockRestore();
    }

    for (const resolved of ['169.254.169.254', 'fe80::1']) {
      const blockedFetch = jest.fn();
      const blocked = await checkRegistry({
        env: { EQUIPMENT_REGISTRY_URL: 'http://equipment-registry:30310', EQUIPMENT_REGISTRY_TOKEN: TOKEN },
        token: TOKEN,
        fetchImpl: blockedFetch as unknown as typeof fetch,
        resolve: async () => [resolved],
      });
      expect(blocked.ready).toBe(false);
      expect(blocked.liveChecked).toBe(false);
      expect(blocked.summary).toContain('Запрос не отправлялся');
      expect(blockedFetch).not.toHaveBeenCalled();
    }
  });

  it('asks before probing an internal registry and skips the request when declined', async () => {
    const fetchImpl = jest.fn();
    const { prisma } = memory();
    const io = script({ company: COMPANY, create: [], registryProbe: false, apply: true });
    const code = await runEquipmentSetup({
      env: {
        DATABASE_URL: 'postgresql://fixture@127.0.0.1/none',
        EQUIPMENT_REGISTRY_URL: 'http://equipment-registry:30310',
        EQUIPMENT_REGISTRY_TOKEN: TOKEN,
        APP_URL: 'http://127.0.0.1:3000',
        EQUIPMENT_ID_BASE_URL: 'http://127.0.0.1:3000/go/equipment',
      },
      prisma,
      ask: io.ask,
      log: io.log,
      warn: io.warn,
      fetchImpl,
    });
    expect(code).toBe(1);
    expect(io.lines.join('\n')).toContain('Будет проверен настроенный внутренний реестр; запрос только на этот origin.');
    expect(io.lines.join('\n')).toContain('Запрос не отправлялся');
    expect(io.lines.join('\n')).not.toContain('Отменено');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('blocks an archived required field and an inactive layout before any write', async () => {
    const slots = classifyLayouts([
      layout({
        id: COMPUTER,
        slug: 'computer',
        fields: [field('inventory_no', { archivedAt: new Date('2020-01-01') }), field('model')],
      }),
      layout({
        id: 'office-1',
        slug: 'office',
        isActive: false,
        fields: [field('inventory_no'), field('model'), field('serial')],
      }),
    ]);
    expect(slots.find((slot) => slot.slug === 'computer')).toMatchObject({ kind: 'blocked' });
    expect(slots.find((slot) => slot.slug === 'office')).toMatchObject({ kind: 'blocked' });
    const { db, prisma } = memory({
      layouts: [
        layout({
          id: COMPUTER,
          slug: 'computer',
          fields: [field('inventory_no', { archivedAt: new Date('2020-01-01') })],
        }),
        layout({ id: 'office-1', slug: 'office', isActive: false }),
      ],
    });
    const io = script({ company: COMPANY, create: [], fill: [], apply: true });
    const code = await runEquipmentSetup({
      env: { DATABASE_URL: 'postgresql://fixture@127.0.0.1/none' },
      prisma,
      ask: io.ask,
      log: io.log,
      warn: io.warn,
    });
    expect(code).toBe(1);
    expect(io.lines.join('\n')).toContain('архивное поле inventory_no');
    expect(io.lines.join('\n')).toContain('isActive=false');
    expect(io.lines.join('\n')).toContain('Не трогаем');
    expect(db.transactions).toBe(0);
    expect(db.fields).toHaveLength(0);
    expect(db.layouts.find((item) => item.slug === 'office')?.isActive).toBe(false);
  });

  it('rechecks after the layout lock and treats a completed fill as a no-op', async () => {
    const { db, prisma } = memory({
      layouts: [layout({ id: COMPUTER, slug: 'computer', fields: [field('model')] })],
      afterLock: (state) => {
        const row = state.layouts.find((item) => item.id === COMPUTER);
        if (row) row.fields = [field('inventory_no'), field('model'), field('serial')];
      },
    });
    const applied = await applyPlan(prisma, {
      companyId: COMPANY,
      creates: [],
      fills: [{ layoutId: COMPUTER, slug: 'computer', fields: ['inventory_no', 'serial'] }],
    });
    expect(applied).toEqual({ layouts: 0, fields: 0 });
    expect(db.fields).toHaveLength(0);
    expect(db.updates).toBe(0);
    expect(db.audits).toHaveLength(0);
  });

  it('rejects an archived field seen only after the layout lock', async () => {
    const { db, prisma } = memory({
      layouts: [layout({ id: COMPUTER, slug: 'computer', fields: [field('model')] })],
      afterLock: (state) => {
        const row = state.layouts.find((item) => item.id === COMPUTER);
        if (row) row.fields = [field('model'), field('serial', { archivedAt: new Date('2020-01-01') })];
      },
    });
    await expect(
      applyPlan(prisma, {
        companyId: COMPANY,
        creates: [],
        fills: [{ layoutId: COMPUTER, slug: 'computer', fields: ['inventory_no', 'serial'] }],
      }),
    ).rejects.toThrow(/архивное поле serial/);
    expect(db.fields).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
  });

  it('rolls back a concurrent same-slug create with a conflict', async () => {
    const { db, prisma } = memory({ failLayoutCreate: true });
    await expect(applyPlan(prisma, { companyId: COMPANY, creates: ['office'], fills: [] })).rejects.toThrow(/Конфликт/);
    expect(db.layouts).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
  });

  it('returns 0 only when the loopback registry and the receiver config are both ready', async () => {
    const fetchImpl = jest.fn(async (url: string) => {
      if (String(url).endsWith('/healthz')) return new Response('{"ok":true}', { status: 200 });
      return new Response(JSON.stringify({ code: null }), { status: 200 });
    });
    const { db, prisma } = memory();
    const io = script({ company: COMPANY, create: [], apply: true });
    const code = await runEquipmentSetup({
      env: {
        DATABASE_URL: 'postgresql://fixture@127.0.0.1/none',
        APP_URL: 'http://127.0.0.1:3000',
        EQUIPMENT_ID_BASE_URL: 'http://127.0.0.1:3000/go/equipment',
        EQUIPMENT_REGISTRY_URL: 'http://127.0.0.1:9',
        EQUIPMENT_REGISTRY_TOKEN: TOKEN,
      },
      prisma,
      ask: io.ask,
      log: io.log,
      warn: io.warn,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(code).toBe(0);
    expect(io.lines.join('\n')).toContain('Схемы проверены');
    expect(db.transactions).toBe(0);
  });

  it('refuses a stale plan before creating a duplicate layout', async () => {
    const { db, prisma } = memory({
      layouts: [layout({ id: COMPUTER, slug: 'computer' })],
    });
    await expect(
      applyPlan(prisma, { companyId: COMPANY, creates: ['computer'], fills: [] }),
    ).rejects.toThrow(/План устарел/);
    expect(db.layouts).toHaveLength(1);
    expect(db.audits).toHaveLength(0);
  });
});
