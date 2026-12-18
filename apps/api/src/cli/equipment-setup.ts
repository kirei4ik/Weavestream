// SPDX-License-Identifier: AGPL-3.0-or-later
import { Prisma, PrismaClient } from '@prisma/client';
import prompts, { type PromptObject } from 'prompts';
import { isEquipmentGoPath, normalizeEquipmentCode } from '@weavestream/shared';
import { EQUIPMENT_LAYOUT_SLUGS, type EquipmentLayoutSlug } from '../assets/last-movement.js';
import { describeError } from '../common/describe-error.js';
import { ADMIN_PRIVATE_ENDPOINT_CIDRS } from '../common/egress/private-cidrs.js';
import * as egress from '../common/egress/safe-fetch.js';
import { EquipmentRegistryClient } from '../equipment-registry/equipment-registry.client.js';

const REGISTRY_PROBE_BODY_BYTES = 64 * 1024;

const CANCELLED = Symbol('cancelled');
const COMPANY_UI = '/admin/companies';
const SAMPLE_CODE = 'IT-00042';
const PROBE_COMPANY = '00000000-0000-4000-8000-000000000001';
const PROBE_ASSET = '00000000-0000-4000-8000-000000000002';
const FIELD_SPECS = [
  { slug: 'inventory_no', label: 'Инвентарный номер', fieldType: 'TEXT', options: {}, showInTable: true },
  { slug: 'model', label: 'Модель', fieldType: 'TEXT', options: {}, showInTable: true },
  { slug: 'serial', label: 'Серийный номер', fieldType: 'TEXT', options: {}, showInTable: true },
  {
    slug: 'label_status',
    label: 'Статус маркировки',
    fieldType: 'DROPDOWN',
    options: {
      allowOther: false,
      choices: [
        { slug: 'unmarked', label: 'Не промаркировано' },
        { slug: 'printed', label: 'Напечатано' },
        { slug: 'applied', label: 'Наклеено' },
        { slug: 'needs_replacement', label: 'Требует замены' },
      ],
    },
    showInTable: false,
  },
  { slug: 'printed_at', label: 'Дата печати', fieldType: 'DATETIME', options: {}, showInTable: false },
  { slug: 'applied_at', label: 'Дата наклеивания', fieldType: 'DATETIME', options: {}, showInTable: false },
  { slug: 'label_actor', label: 'Кто подтвердил', fieldType: 'TEXT', options: {}, showInTable: false },
] as const;
const FIELD_SLUGS = FIELD_SPECS.map((field) => field.slug) as readonly FieldSlug[];
type FieldSlug = (typeof FIELD_SPECS)[number]['slug'];

const STANDARD: Record<EquipmentLayoutSlug, { name: string; icon: string; color: string }> = {
  computer: { name: 'Компьютер', icon: 'laptop', color: '#60a5fa' },
  office: { name: 'Офисная техника', icon: 'building', color: '#94a3b8' },
  peripheral: { name: 'Периферия', icon: 'plug', color: '#a78bfa' },
  server: { name: 'Сервер', icon: 'server', color: '#38bdf8' },
  network: { name: 'Сеть', icon: 'network', color: '#22c55e' },
  nas: { name: 'NAS', icon: 'box', color: '#f59e0b' },
};

export interface LayoutFieldRow {
  slug: string;
  name: string;
  fieldType: string;
  isPrimary: boolean;
  visibleToClients: boolean;
  archivedAt: Date | null;
}

export interface LayoutRow {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  version: number;
  archivedAt: Date | null;
  fields: LayoutFieldRow[];
}

export type Slot =
  | { slug: EquipmentLayoutSlug; kind: 'create' }
  | { slug: EquipmentLayoutSlug; kind: 'ready'; layoutId: string; name: string }
  | { slug: EquipmentLayoutSlug; kind: 'fill'; layoutId: string; name: string; missing: FieldSlug[] }
  | { slug: EquipmentLayoutSlug; kind: 'blocked'; reason: string };

export interface EquipmentPlan {
  companyId: string;
  creates: EquipmentLayoutSlug[];
  fills: { layoutId: string; slug: EquipmentLayoutSlug; fields: FieldSlug[] }[];
}

export interface RegistryCheck {
  ready: boolean;
  /** Loopback was probed. An internal env URL is accepted offline and stays not ready. */
  liveChecked: boolean;
  summary: string;
}

export type RegistryTarget =
  | { mode: 'missing' }
  | { mode: 'invalid' }
  | { mode: 'loopback'; url: URL }
  | { mode: 'private'; url: URL };

export interface GoCheck {
  path: string;
  structured: boolean;
  liveChecked: false;
}

type Ask = (question: PromptObject) => Promise<unknown>;
type Log = (line: string) => void;

export interface EquipmentSetupOptions {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  prisma?: PrismaClient;
  ask?: Ask;
  fetchImpl?: typeof fetch;
  /** Hermetic DNS hook for the registry probe. Production uses safeFetch's resolver. */
  registryResolve?: (hostname: string) => Promise<readonly string[]>;
  log?: Log;
  warn?: Log;
}

interface CompanyRow {
  id: string;
  name: string;
  isActive: boolean;
}

export function classifyLayouts(rows: readonly LayoutRow[]): Slot[] {
  return EQUIPMENT_LAYOUT_SLUGS.map((slug) => {
    const matches = rows.filter((row) => row.slug === slug);
    const active = matches.filter((row) => row.archivedAt === null);
    if (active.length > 1) {
      return { slug, kind: 'blocked', reason: 'несколько действующих типов с одним slug' };
    }
    if (active.length === 0) {
      if (matches.length > 0) {
        return {
          slug,
          kind: 'blocked',
          reason: 'тип архивный. Мастер его не восстанавливает и не создаёт второй',
        };
      }
      return { slug, kind: 'create' };
    }
    const layout = active[0]!;
    if (!layout.isActive) {
      return {
        slug,
        kind: 'blocked',
        reason: 'тип выключен (isActive=false). Мастер его не включает и не восстанавливает',
      };
    }
    const archivedRequired = FIELD_SLUGS.filter(
      (fieldSlug) =>
        layout.fields.some((field) => field.slug === fieldSlug && field.archivedAt !== null) &&
        !layout.fields.some((field) => field.slug === fieldSlug && field.archivedAt === null),
    );
    if (archivedRequired.length > 0) {
      return {
        slug,
        kind: 'blocked',
        reason: `архивное поле ${archivedRequired.join(', ')} блокирует план. Мастер не создаёт тот же slug и не восстанавливает поле`,
      };
    }
    const live = layout.fields.filter((field) => field.archivedAt === null);
    const incompatible = FIELD_SPECS.filter((spec) => {
      const field = live.find((item) => item.slug === spec.slug);
      return field !== undefined && field.fieldType !== spec.fieldType;
    }).map((spec) => spec.slug);
    if (incompatible.length > 0) {
      return {
        slug,
        kind: 'blocked',
        reason: `поле ${incompatible.join(', ')} уже есть с другим типом. Мастер не меняет тип и не переименовывает`,
      };
    }
    const missing = FIELD_SLUGS.filter((fieldSlug) => !live.some((field) => field.slug === fieldSlug));
    if (missing.length === 0) return { slug, kind: 'ready', layoutId: layout.id, name: layout.name };
    return { slug, kind: 'fill', layoutId: layout.id, name: layout.name, missing: [...missing] };
  });
}

export function equipmentGoCheck(env: NodeJS.ProcessEnv = {}): GoCheck {
  const sample = `/go/equipment/${SAMPLE_CODE}`;
  const baseRaw = env.EQUIPMENT_ID_BASE_URL?.trim() ?? '';
  const appRaw = env.APP_URL?.trim() ?? '';
  if (!baseRaw || !appRaw) return { path: '', structured: false, liveChecked: false };
  let base: URL;
  let app: URL;
  try {
    base = new URL(baseRaw);
    app = new URL(appRaw);
  } catch {
    return { path: '', structured: false, liveChecked: false };
  }
  if (!isHttpUrl(base) || !isHttpOrigin(app)) return { path: '', structured: false, liveChecked: false };
  if (app.origin !== base.origin) return { path: '', structured: false, liveChecked: false };
  const path = base.pathname.replace(/\/+$/, '') || '/';
  if (path !== '/go/equipment') return { path: '', structured: false, liveChecked: false };
  const structured = isEquipmentGoPath(sample) && normalizeEquipmentCode(SAMPLE_CODE) === SAMPLE_CODE;
  return { path: sample, structured, liveChecked: false };
}

export function registryEndpoint(raw: string | undefined): RegistryTarget {
  if (!raw?.trim()) return { mode: 'missing' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { mode: 'invalid' };
  }
  if (!isHttpOrigin(url)) return { mode: 'invalid' };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isDangerousHost(host)) return { mode: 'invalid' };
  if (isLoopbackHost(host)) return { mode: 'loopback', url };
  if (isRfc1918Host(host) || isInternalServiceHost(host)) return { mode: 'private', url };
  return { mode: 'invalid' };
}

export async function checkRegistry(input: {
  env: NodeJS.ProcessEnv;
  token: string;
  fetchImpl?: typeof fetch;
  resolve?: (hostname: string) => Promise<readonly string[]>;
}): Promise<RegistryCheck> {
  const raw = input.env.EQUIPMENT_REGISTRY_URL ?? '';
  const target = registryEndpoint(raw);
  if (target.mode === 'missing') {
    return {
      ready: false,
      liveChecked: false,
      summary:
        'EQUIPMENT_REGISTRY_URL не задан. Мастер не записывает конфигурацию. Печать и подтверждение номера не готовы.',
    };
  }
  if (target.mode === 'invalid') {
    return {
      ready: false,
      liveChecked: false,
      summary:
        'Адрес реестра отклонён: нужен http(s) origin без userinfo, query, fragment и пути. Публичные, metadata и link-local адреса не опрашиваются. Запрос не отправлялся. Печать и подтверждение номера не готовы.',
    };
  }
  const endpoint = target.url;
  if (!input.token) {
    return {
      ready: false,
      liveChecked: false,
      summary:
        'EQUIPMENT_REGISTRY_TOKEN не задан. Мастер не сохраняет секрет. API и web читают его только из окружения установленного приложения. Печать и подтверждение номера не готовы.',
    };
  }
  const baseUrl = endpoint.origin;
  const timeoutMs = timeoutFromEnv(input.env.EQUIPMENT_REGISTRY_TIMEOUT_MS);
  const transport = registryTransport({
    origin: endpoint.origin,
    timeoutMs,
    fetchImpl: input.fetchImpl,
    resolve: input.resolve,
  });
  let health: Response;
  try {
    health = await transport(`${baseUrl}/healthz`, { method: 'GET' });
    await health.body?.cancel().catch(() => undefined);
  } catch (error) {
    if (error instanceof egress.EgressBlockedError) {
      return {
        ready: false,
        liveChecked: false,
        summary:
          'Запрос к реестру остановлен защитой исходящих соединений: адрес вне разрешённого частного списка или это metadata/link-local. Запрос не отправлялся. Печать и подтверждение номера не готовы.',
      };
    }
    return {
      ready: false,
      liveChecked: true,
      summary: 'Реестр не ответил. Печать и подтверждение номера не готовы.',
    };
  }
  if (!health.ok) {
    return {
      ready: false,
      liveChecked: true,
      summary: `Реестр ответил ${health.status}. Печать и подтверждение номера не готовы.`,
    };
  }
  const client = new EquipmentRegistryClient({
    baseUrl,
    token: input.token,
    timeoutMs,
    fetchImpl: transport,
  });
  const probe = await client.byTarget(PROBE_COMPANY, PROBE_ASSET);
  if (!probe.ok) {
    return {
      ready: false,
      liveChecked: true,
      summary:
        'Токен или ответ реестра не принят. Резерв и подтверждение не вызывались. Печать и подтверждение номера не готовы.',
    };
  }
  return {
    ready: true,
    liveChecked: true,
    summary:
      'Настроенный реестр ответил, токен принят. Это не печать и не проверка живого QR. Резерв и подтверждение не вызывались.',
  };
}

function registryTransport(input: {
  origin: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  resolve?: (hostname: string) => Promise<readonly string[]>;
}): typeof fetch {
  return async (url, init) => {
    const requested = new URL(typeof url === 'string' ? url : url instanceof URL ? url.toString() : String(url));
    if (requested.origin !== input.origin) {
      throw new Error('registry probe refused a different origin');
    }
    return egress.safeFetch(requested.toString(), {
      method: init?.method,
      headers: init?.headers,
      body: init?.body ?? undefined,
      signal: init?.signal,
      redirect: 'error',
      timeoutMs: input.timeoutMs,
      timeoutCoversBody: true,
      maxResponseBytes: REGISTRY_PROBE_BODY_BYTES,
      extraAllowedPrivateCidrs: ADMIN_PRIVATE_ENDPOINT_CIDRS,
      fetchImpl: input.fetchImpl,
      resolve: input.resolve,
    });
  };
}

function isHttpUrl(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return !url.username && !url.password && !url.search && !url.hash;
}

function isHttpOrigin(url: URL): boolean {
  return isHttpUrl(url) && (url.pathname === '' || url.pathname === '/');
}

function isLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host === '::1') return true;
  const v4 = parseV4(host);
  return v4 !== null && v4[0] === 127;
}

function isRfc1918Host(host: string): boolean {
  const v4 = parseV4(host);
  if (!v4) return false;
  const [a, b] = v4;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return a === 192 && b === 168;
}

function isDangerousHost(host: string): boolean {
  if (host.includes('metadata')) return true;
  const v4 = parseV4(host);
  if (v4 && v4[0] === 169 && v4[1] === 254) return true;
  return /^fe[89ab]/i.test(host);
}

function isInternalServiceHost(host: string): boolean {
  if (parseV4(host) || host.includes(':') || host.includes('metadata')) return false;
  const labels = host.split('.');
  const labelOk = labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  if (!labelOk || !/[a-z]/.test(host)) return false;
  if (labels.length === 1) return host !== 'localhost';
  return labels[labels.length - 1] === 'internal';
}

function parseV4(host: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const parts = match.slice(1).map((part) => {
    if (part.length > 1 && part.startsWith('0')) return -1;
    return Number(part);
  });
  if (parts.some((part) => part < 0 || part > 255)) return null;
  return parts as [number, number, number, number];
}

function timeoutFromEnv(raw: string | undefined): number {
  const parsed = Number(raw ?? 2000);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2000;
}

export function redactSecrets(line: string, secrets: readonly string[]): string {
  let out = line;
  for (const secret of secrets) {
    if (secret.length < 4) continue;
    out = out.split(secret).join('[redacted]');
  }
  return out;
}

export async function runEquipmentSetup(options: EquipmentSetupOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const argv = options.argv ?? [];
  const secrets = [env.EQUIPMENT_REGISTRY_TOKEN ?? '', env.DATABASE_URL ?? ''].filter((item) => item.length >= 4);
  const log = (line: string) => (options.log ?? defaultLog)(redactSecrets(line, secrets));
  const warn = (line: string) => (options.warn ?? defaultWarn)(redactSecrets(line, secrets));
  const ask = options.ask ?? defaultAsk;

  if (argv.length > 0) {
    warn('equipment-setup не принимает аргументы. Секрет нельзя передавать в командной строке.');
    return 1;
  }
  if (!env.DATABASE_URL) {
    warn('DATABASE_URL не задан. Мастер не создаёт подключение и не меняет базу.');
    return 2;
  }

  const ownsPrisma = options.prisma === undefined;
  const prisma = options.prisma ?? new PrismaClient();
  try {
    const companies = await loadCompanies(prisma);
    if (companies.length === 0) {
      log('Компаний нет. Мастер не создаёт компанию и ничего не записывает.');
      log(`Создайте компанию в интерфейсе установленного Weavestream: ${COMPANY_UI}`);
      log('Настройка учёта оборудования не выполнена.');
      return 2;
    }

    log('Типы оборудования глобальные: новое поле или тип виден во всех компаниях, не только в выбранной.');
    const company = await askCompany(ask, companies, log);
    if (company === CANCELLED) return cancelled(log);

    const layouts = await loadLayouts(prisma);
    const slots = classifyLayouts(layouts);
    for (const slot of slots) {
      if (slot.kind === 'blocked') log(`Стоп до записи, ${slot.slug}: ${slot.reason}`);
      else if (slot.kind === 'ready') log(`${slot.slug}: поля inventory_no, model и serial уже есть, тип не меняется.`);
      else if (slot.kind === 'fill') log(`${slot.slug}: нет полей ${slot.missing.join(', ')}.`);
      else log(`${slot.slug}: типа нет. Его можно создать только если вы отметите его в плане.`);
    }

    const creates = await askCreates(ask, slots, log);
    if (creates === CANCELLED) return cancelled(log);
    const fills = await askFills(ask, slots, log);
    if (fills === CANCELLED) return cancelled(log);

    const registryTarget = registryEndpoint(env.EQUIPMENT_REGISTRY_URL);
    let token = env.EQUIPMENT_REGISTRY_TOKEN ?? '';
    if (!token && (registryTarget.mode === 'loopback' || registryTarget.mode === 'private')) {
      log(
        'Токен реестра можно ввести только для проверки в этом процессе. Он не попадёт в файл, argv или журнал. После выхода API и web его не увидят, пока EQUIPMENT_REGISTRY_TOKEN не задан в окружении установленного приложения.',
      );
      const typed = await ask({
        type: 'password',
        name: 'token',
        message: 'Токен реестра для одной проверки, можно оставить пустым',
      });
      if (typed === CANCELLED) return cancelled(log);
      token = typeof typed === 'string' ? typed : '';
      secrets.push(token);
    }

    let registry: RegistryCheck;
    if (registryTarget.mode === 'private') {
      log('Вопрос: проверка реестра');
      log('Будет проверен настроенный внутренний реестр; запрос только на этот origin.');
      const allowed = await ask({
        type: 'confirm',
        name: 'registryProbe',
        message: 'Проверить настроенный внутренний реестр? Запрос только на этот origin',
        initial: false,
      });
      if (allowed === CANCELLED) return cancelled(log);
      registry =
        allowed === true
          ? await checkRegistry({
              env,
              token,
              fetchImpl: options.fetchImpl,
              resolve: options.registryResolve,
            })
          : {
              ready: false,
              liveChecked: false,
              summary:
                'Проверка внутреннего реестра не выполнялась: нет подтверждения. Запрос не отправлялся. Печать и подтверждение номера не готовы.',
            };
    } else {
      registry = await checkRegistry({
        env,
        token,
        fetchImpl: options.fetchImpl,
        resolve: options.registryResolve,
      });
    }
    log(registry.summary);
    const go = equipmentGoCheck(env);
    log(
      go.structured
        ? `Прямой адрес настроен: ${go.path}. Origin совпадает с APP_URL. Живой QR не проверялся.`
        : 'EQUIPMENT_ID_BASE_URL или APP_URL отсутствуют, origin не совпадает, либо путь не /go/equipment. Живой запрос не выполнялся.',
    );
    log(
      'Генератора номеров нет в этой задаче. Существующий инвентарный номер вводит пользователь в карточке. Автоназначение и массовое подтверждение не выполнялись.',
    );
    const numbers = await describeNumbers(prisma, company.id, layouts);
    for (const line of numbers) log(line);

    const plan: EquipmentPlan = { companyId: company.id, creates, fills };
    for (const line of formatPlan(plan, slots)) log(line);
    log('Вопрос: подтверждение');
    const confirmed = await ask({
      type: 'confirm',
      name: 'apply',
      message: 'Применить этот план? До ответа база не меняется',
      initial: false,
    });
    if (confirmed === CANCELLED || confirmed !== true) return cancelled(log);

    const complete = registry.ready && go.structured;
    if (plan.creates.length === 0 && plan.fills.length === 0) {
      log('Изменений нет. Аудит не записывался.');
      for (const line of outcomeLines(false, complete)) log(line);
      return complete ? 0 : 1;
    }

    const applied = await applyPlan(prisma, plan);
    log(`Применено: типов ${applied.layouts}, полей ${applied.fields}. Существующие поля, подписи и номера не менялись.`);
    log('Повтор безопасен: уже выполненные шаги не создают вторую запись и не пишут новый аудит.');
    for (const line of outcomeLines(true, complete)) log(line);
    log(`Дальше без мастера: ${COMPANY_UI}/${company.id} — создайте или откройте карточку, введите существующий номер, подтвердите его в карточке и печатайте сами.`);
    return complete ? 0 : 1;
  } catch (error) {
    warn(`Мастер остановился, скрытой записи нет, если транзакция не зафиксирована. ${describeError(error)}`);
    warn('Повтор безопасен: уже зафиксированные шаги будут пропущены, остальное применится только после нового подтверждения.');
    return 1;
  } finally {
    if (ownsPrisma) await prisma.$disconnect().catch(() => undefined);
  }
}

function outcomeLines(wrote: boolean, complete: boolean): string[] {
  if (complete) {
    return ['Схемы проверены. Печать этим мастером не выполнялась и живой QR не проверялся.'];
  }
  return [
    wrote
      ? 'Схемы применены после отдельного подтверждения. Зафиксированная запись не откатывается, и это не отмена.'
      : 'Новых записей в этом запуске нет. Неготовые реестр или адрес — это не отмена.',
    'Реестр или настройка прямого адреса не готовы. Установку нельзя считать полностью инициализированной.',
    'Печать и подтверждение номера не готовы.',
  ];
}

function cancelled(log: Log): number {
  log('Отменено. База не изменена.');
  return 2;
}

function defaultLog(line: string): void {
  // eslint-disable-next-line no-console
  console.log(line);
}

function defaultWarn(line: string): void {
  // eslint-disable-next-line no-console
  console.error(line);
}

async function defaultAsk(question: PromptObject): Promise<unknown> {
  let cancelled = false;
  const answer = await prompts(question, {
    onCancel: () => {
      cancelled = true;
    },
  });
  if (cancelled) return CANCELLED;
  const value = (answer as Record<string, unknown>)[String(question.name)];
  if (value === undefined) return CANCELLED;
  return value;
}

async function askCompany(ask: Ask, companies: CompanyRow[], log: Log): Promise<CompanyRow | typeof CANCELLED> {
  log('Вопрос: компания');
  const picked = await ask({
    type: 'select',
    name: 'company',
    message: 'Компания, для которой смотрим номера. Тип всё равно глобальный',
    choices: companies.map((company) => ({
      title: company.isActive ? company.name : `${company.name} (выключена)`,
      value: company.id,
    })),
  });
  if (picked === CANCELLED || typeof picked !== 'string') return CANCELLED;
  return companies.find((company) => company.id === picked) ?? CANCELLED;
}

async function askCreates(ask: Ask, slots: Slot[], log: Log): Promise<EquipmentLayoutSlug[] | typeof CANCELLED> {
  const choices = slots.filter((slot): slot is Extract<Slot, { kind: 'create' }> => slot.kind === 'create');
  if (choices.length === 0) return [];
  log('Вопрос: создать типы');
  const picked = await ask({
    type: 'multiselect',
    name: 'create',
    message: 'Создать отсутствующие стандартные типы. Ничего не отмечено — ничего не создаём',
    choices: choices.map((slot) => ({
      title: `${STANDARD[slot.slug].name} (${slot.slug})`,
      value: slot.slug,
    })),
    instructions: false,
  });
  if (picked === CANCELLED) return CANCELLED;
  return asSlugs(picked);
}

async function askFills(ask: Ask, slots: Slot[], log: Log): Promise<EquipmentPlan['fills'] | typeof CANCELLED> {
  const choices = slots.filter((slot): slot is Extract<Slot, { kind: 'fill' }> => slot.kind === 'fill');
  if (choices.length === 0) return [];
  log('Вопрос: дополнить поля');
  const picked = await ask({
    type: 'multiselect',
    name: 'fill',
    message: 'Добавить недостающие поля в существующие типы. Уже существующие поля не меняются',
    choices: choices.map((slot) => ({
      title: `${slot.name} (${slot.slug}): ${slot.missing.join(', ')}`,
      value: slot.slug,
    })),
    instructions: false,
  });
  if (picked === CANCELLED) return CANCELLED;
  const selected = new Set(asSlugs(picked));
  return choices
    .filter((slot) => selected.has(slot.slug))
    .map((slot) => ({ layoutId: slot.layoutId, slug: slot.slug, fields: slot.missing }));
}

function asSlugs(value: unknown): EquipmentLayoutSlug[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<string>(EQUIPMENT_LAYOUT_SLUGS);
  return value.filter((item): item is EquipmentLayoutSlug => typeof item === 'string' && allowed.has(item));
}

function formatPlan(plan: EquipmentPlan, slots: Slot[]): string[] {
  const lines = [
    'План. До подтверждения записей нет.',
    'Влияние глобальное: выбранная компания не изолирует новые типы и поля.',
    'Новые поля: не обязательные, не уникальные, клиентам не видны. Поля маркировки (label_status, printed_at, applied_at, label_actor) не показываются в таблице и пишутся только серверными командами.',
    'Первичным становится только новый inventory_no, и только если у типа ещё нет первичного поля. Остальные поля первичными не ставятся.',
  ];
  if (plan.creates.length === 0 && plan.fills.length === 0) {
    lines.push('Запись не требуется.');
  }
  for (const slug of plan.creates) {
    lines.push(`Создать тип ${STANDARD[slug].name} (${slug}) и три поля.`);
  }
  for (const fill of plan.fills) {
    lines.push(`В ${fill.slug} добавить: ${fill.fields.join(', ')}.`);
  }
  const blocked = slots.filter((slot) => slot.kind === 'blocked');
  for (const slot of blocked) lines.push(`Не трогаем ${slot.slug}: ${slot.reason}`);
  return lines;
}

async function loadCompanies(prisma: PrismaClient): Promise<CompanyRow[]> {
  return prisma.company.findMany({
    where: { archivedAt: null },
    select: { id: true, name: true, isActive: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
}

const layoutSelect = {
  id: true,
  name: true,
  slug: true,
  isActive: true,
  version: true,
  archivedAt: true,
  fields: {
    select: {
      slug: true,
      name: true,
      fieldType: true,
      isPrimary: true,
      visibleToClients: true,
      archivedAt: true,
    },
  },
} as const;

async function readLayouts(prisma: PrismaClient | Prisma.TransactionClient): Promise<LayoutRow[]> {
  return prisma.assetLayout.findMany({
    where: { slug: { in: [...EQUIPMENT_LAYOUT_SLUGS] } },
    select: layoutSelect,
  });
}

async function loadLayouts(prisma: PrismaClient): Promise<LayoutRow[]> {
  return readLayouts(prisma);
}

async function describeNumbers(prisma: PrismaClient, companyId: string, layouts: LayoutRow[]): Promise<string[]> {
  const layoutIds = layouts.filter((layout) => layout.archivedAt === null).map((layout) => layout.id);
  if (layoutIds.length === 0) {
    return ['В выбранной компании по этим типам карточек ещё нет. Номера не назначались.'];
  }
  const values = await prisma.assetFieldValue.findMany({
    where: {
      companyId,
      asset: { companyId, archivedAt: null, assetLayoutId: { in: layoutIds } },
      assetField: { slug: 'inventory_no', archivedAt: null },
    },
    select: { assetId: true, value: true },
  });
  const assets = await prisma.asset.count({
    where: { companyId, archivedAt: null, assetLayoutId: { in: layoutIds } },
  });
  const byCode = new Map<string, string[]>();
  let empty = 0;
  let invalid = 0;
  const seenAssets = new Set<string>();
  for (const row of values) {
    seenAssets.add(row.assetId);
    const text = jsonText(row.value);
    if (!text) {
      empty += 1;
      continue;
    }
    const code = normalizeEquipmentCode(text);
    if (!code) {
      invalid += 1;
      continue;
    }
    const list = byCode.get(code) ?? [];
    list.push(row.assetId);
    byCode.set(code, list);
  }
  const duplicates = [...byCode.entries()].filter(([, ids]) => ids.length > 1);
  const lines = [
    `Карточек выбранных типов в этой компании: ${assets}. С инвентарным номером: ${seenAssets.size}. Пустых: ${empty}. Неподходящих для постоянного кода: ${invalid}. Повторов: ${duplicates.length}.`,
    'Значения неподходящих номеров не печатаются. Массовое подтверждение не выполняется.',
  ];
  for (const [code, ids] of duplicates.slice(0, 20)) {
    lines.push(`Повтор ${code}: ${ids.length} карточек (${ids.slice(0, 5).join(', ')}).`);
  }
  if (duplicates.length > 20) lines.push(`Ещё повторов: ${duplicates.length - 20}.`);
  return lines;
}

function jsonText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  return null;
}

interface ApplyCounts {
  layouts: number;
  fields: number;
}

export async function applyPlan(prisma: PrismaClient, plan: EquipmentPlan): Promise<ApplyCounts> {
  return prisma.$transaction(async (tx) => {
    const lockIds = [...new Set(plan.fills.map((fill) => fill.layoutId))].sort();
    for (const id of lockIds) {
      await tx.$queryRaw`SELECT id FROM asset_layouts WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const fresh = await readLayouts(tx);
    const slots = classifyLayouts(fresh);

    let position =
      (await tx.assetLayout.aggregate({
        where: { archivedAt: null },
        _max: { position: true },
      }))._max.position ?? -1;
    let layouts = 0;
    let fields = 0;
    for (const slug of [...plan.creates].sort()) {
      const slot = slots.find((item) => item.slug === slug);
      if (!slot || slot.kind === 'blocked') {
        throw new Error(stalePlan(slug, slot));
      }
      if (slot.kind !== 'create') {
        throw new Error(`План устарел для ${slug}: тип уже есть. Транзакция откатана. Запустите мастер снова.`);
      }
      position += 1;
      const spec = STANDARD[slug];
      let created: { id: string; name: string; slug: string; icon: string; color: string; position: number; version: number };
      try {
        created = await tx.assetLayout.create({
          data: {
            name: spec.name,
            slug,
            icon: spec.icon,
            color: spec.color,
            position,
            createdBy: null,
          },
        });
      } catch (error) {
        if (isUniqueConflict(error)) {
          throw new Error(`Конфликт: тип ${slug} уже создан другим запуском. Запись откатана. Запустите мастер снова.`);
        }
        throw error;
      }
      await writeAudit(tx, {
        action: 'layout.create',
        entityType: 'AssetLayout',
        entityId: created.id,
        after: {
          name: created.name,
          slug: created.slug,
          icon: created.icon,
          color: created.color,
          position: created.position,
          version: created.version,
        },
      });
      layouts += 1;
      fields += await addFields(tx, {
        layoutId: created.id,
        layoutName: created.name,
        version: created.version,
        bump: false,
        existing: [],
        wanted: [...FIELD_SLUGS],
        hasPrimary: false,
      });
    }
    for (const fill of [...plan.fills].sort((a, b) => a.layoutId.localeCompare(b.layoutId))) {
      const slot = slots.find((item) => item.slug === fill.slug);
      if (!slot || slot.kind === 'blocked' || (slot.kind !== 'fill' && slot.kind !== 'ready')) {
        throw new Error(stalePlan(fill.slug, slot));
      }
      if (slot.layoutId !== fill.layoutId) {
        throw new Error(`Конфликт: тип ${fill.slug} указывает на другую строку. Запись откатана. Запустите мастер снова.`);
      }
      if (slot.kind === 'ready') continue;
      const still = fill.fields.filter((fieldSlug) => slot.missing.includes(fieldSlug));
      if (still.length === 0) continue;
      const layout = fresh.find((item) => item.id === fill.layoutId);
      if (!layout) throw new Error(stalePlan(fill.slug, undefined));
      fields += await addFields(tx, {
        layoutId: layout.id,
        layoutName: layout.name,
        version: layout.version,
        bump: true,
        existing: layout.fields,
        wanted: still,
        hasPrimary: layout.fields.some((field) => field.archivedAt === null && field.isPrimary),
      });
    }
    return { layouts, fields };
  });
}

function stalePlan(slug: string, slot: Slot | undefined): string {
  const reason = slot?.kind === 'blocked' ? slot.reason : 'состояние типа изменилось';
  return `План устарел для ${slug}: ${reason}. Транзакция откатана. Запустите мастер снова.`;
}

function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'P2002';
}

async function addFields(
  tx: Prisma.TransactionClient,
  input: {
    layoutId: string;
    layoutName: string;
    version: number;
    bump: boolean;
    existing: LayoutFieldRow[];
    wanted: FieldSlug[];
    hasPrimary: boolean;
  },
): Promise<number> {
  if (input.bump) {
    const bumped = await tx.assetLayout.updateMany({
      where: { id: input.layoutId, version: input.version },
      data: { version: { increment: 1 } },
    });
    if (bumped.count !== 1) {
      throw new Error(`Тип ${input.layoutName} изменился. База не изменена. Запустите мастер снова.`);
    }
  }
  const stored = await tx.assetField.findMany({
    where: { assetLayoutId: input.layoutId, archivedAt: null },
    select: { position: true, slug: true },
  });
  const live = new Set(stored.map((field) => field.slug));
  let position = stored.reduce((max, field) => Math.max(max, field.position), -1);
  let hasPrimary = input.hasPrimary || input.existing.some((field) => field.archivedAt === null && field.isPrimary);
  let created = 0;
  for (const spec of FIELD_SPECS) {
    const slug = spec.slug;
    if (!input.wanted.includes(slug) || live.has(slug)) continue;
    if (stored.length + created >= 100) {
      throw new Error(`У типа ${input.layoutName} уже 100 полей. База не изменена.`);
    }
    position += 1;
    const isPrimary = slug === 'inventory_no' && !hasPrimary;
    let field: { id: string; name: string; slug: string; fieldType: string };
    try {
      field = await tx.assetField.create({
        data: {
          assetLayoutId: input.layoutId,
          name: spec.label,
          slug,
          fieldType: spec.fieldType,
          position,
          isRequired: false,
          isUniquePerCompany: false,
          visibleToClients: false,
          isPrimary,
          showInTable: spec.showInTable,
          options: spec.options,
        },
      });
    } catch (error) {
      if (isUniqueConflict(error)) {
        throw new Error(
          `Конфликт: поле ${slug} типа ${input.layoutName} уже создано другим запуском. Запись откатана. Запустите мастер снова.`,
        );
      }
      throw error;
    }
    if (isPrimary) hasPrimary = true;
    await writeAudit(tx, {
      action: 'layout.field.added',
      entityType: 'AssetField',
      entityId: field.id,
      after: {
        layoutId: input.layoutId,
        layoutName: input.layoutName,
        fieldId: field.id,
        fieldName: field.name,
        slug: field.slug,
        fieldType: field.fieldType,
      },
    });
    created += 1;
  }
  return created;
}

async function writeAudit(
  tx: Prisma.TransactionClient,
  entry: { action: string; entityType: string; entityId: string; after: Prisma.InputJsonObject },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorId: null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      ip: 'cli',
      userAgent: 'cli',
      before: Prisma.DbNull,
      after: entry.after,
    },
  });
}
