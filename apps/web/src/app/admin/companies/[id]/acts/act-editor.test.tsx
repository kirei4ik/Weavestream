/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ActEquipmentHit, ActView } from '@weavestream/shared';
import { ActEditor } from './act-editor';

const apiFetch = jest.fn();
const refresh = jest.fn();
const push = jest.fn();
jest.mock('../../../../../lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
jest.mock('qrcode', () => ({ toDataURL: jest.fn(async () => 'data:image/png;base64,MOCKQR') }));

const companyId = '11111111-1111-4111-8111-111111111111';
const assetId = '22222222-2222-4222-8222-222222222222';
const movementId = '33333333-3333-4333-8333-333333333333';
const layoutId = '44444444-4444-4484-8844-444444444444';

const layouts = [
  { id: layoutId, slug: 'computer', name: 'Компьютер' },
  { id: '55555555-5555-4555-8555-555555555555', slug: 'employee', name: 'Сотрудник' },
  { id: '12121212-1212-4121-8121-121212121212', slug: 'location', name: 'Место' },
];

function draft(
  status: ActView['status'] = 'draft',
  kind: ActView['kind'] = 'v2',
  numberAuto = false,
): ActView {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    companyId,
    number: 'A-16',
    numberAuto,
    eventAt: '2026-06-02T10:00:00.000Z',
    kind,
    organization: null,
    previousUser: null,
    nextUser: null,
    origin: null,
    destination: null,
    authorId: '55555555-5555-4555-8555-555555555555',
    version: 1,
    status,
    postedById: status === 'posted' ? '55555555-5555-4555-8555-555555555555' : null,
    postedByName: status === 'posted' ? 'Ada Admin' : null,
    postedAt: status === 'posted' ? '2026-06-02T11:00:00.000Z' : null,
    items: [
      {
        id: '66666666-6666-4666-8666-666666666666',
        position: 1,
        assetId,
        assetName: 'Desk PC',
        layoutSlug: 'computer',
        layoutName: 'Компьютер',
        expectedVersion: 1,
        movementId: status === 'posted' ? movementId : null,
      },
    ],
  };
}

/** Route the mocked apiFetch: the equipment search answers an empty page,
 * everything else answers with the given act view. */
function mockRoutes(actView: ActView | null) {
  apiFetch.mockImplementation((path: string) => {
    if (path.includes('/acts/equipment')) {
      return Promise.resolve({ ok: true, status: 200, data: { items: [], nextCursor: null }, problem: null });
    }
    return Promise.resolve({ ok: true, status: 200, data: actView, problem: null });
  });
}

function equipmentHit(id: string, name: string): ActEquipmentHit {
  return {
    id,
    name,
    layoutSlug: 'computer',
    layoutName: 'Компьютер',
    inventoryNo: null,
    model: null,
    serial: null,
    matchedOn: null,
  };
}

describe('act editor (Russian UI)', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    refresh.mockReset();
    push.mockReset();
  });

  it('hides posting when the viewer cannot post', () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} canPost={false} />);
    expect(screen.queryByRole('button', { name: 'Провести акт' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Сохранить черновик' })).toBeInTheDocument();
  });

  it('shows the line type by name and hides the technical version', () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
    expect(screen.getAllByText('Компьютер').length).toBeGreaterThan(0);
    expect(screen.getByText('Desk PC')).toBeInTheDocument();
    // The per-line expectedVersion is not user-facing any more.
    expect(screen.queryByText(/version on save/)).toBeNull();
    expect(screen.queryByText(/^v\d+$/)).toBeNull();
  });

  it('labels the form in Russian, participants through the shared picker', () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
    for (const label of ['Номер', 'Дата', 'Вид операции', 'Организация', 'Сдал', 'Принял', 'Строки акта']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.queryByText('Откуда')).toBeNull();
    expect(screen.queryByText('Куда')).toBeNull();
    // The header grid wraps by a minimum track, so a narrow viewport stacks the fields.
    expect(screen.getByLabelText('Номер').parentElement?.parentElement?.getAttribute('style')).toContain('minmax(220px');
    expect(screen.getByLabelText('Вид операции')).toBeEnabled();
    // Employee layout exists → Russian picker placeholders; the organization
    // layout is absent → one Russian no-layout diagnostic.
    expect(screen.getAllByText('Выберите запись…')).toHaveLength(2);
    expect(screen.getAllByText('Для этого поля не настроен тип записи.')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Выше' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ниже' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Убрать' })).toBeInTheDocument();
  });

  it('does not offer posting for kinds the server refuses to post', () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft('draft', 'v1')} canPost />);
    expect(screen.queryByRole('button', { name: 'Провести акт' })).toBeNull();
    expect(
      screen.getByText('Для этого вида акта автоматическая проводка не поддерживается — он сохраняется только как черновик.'),
    ).toBeInTheDocument();
  });

  it('posts the draft and shows who posted it and the movement link', async () => {
    const posted = draft('posted');
    posted.version = 2;
    mockRoutes(posted);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} canPost />);
    fireEvent.click(screen.getByRole('button', { name: 'Провести акт' }));
    expect(await screen.findByText(/Проведён 2026-06-02 11:00 пользователем Ada Admin/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Строка 1: Desk PC' });
    expect(link).toHaveAttribute('href', `/admin/companies/${companyId}/assets/${movementId}`);
    expect(apiFetch).toHaveBeenCalledWith(`/companies/${companyId}/acts/${posted.id}/post`, {
      method: 'POST',
    });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Сохранить черновик' })).toBeNull();
  });

  it('shows a Russian conflict message on a stale draft (409) and clears busy', async () => {
    apiFetch.mockImplementation((path: string) => {
      if (path.includes('/acts/equipment')) {
        return Promise.resolve({ ok: true, status: 200, data: { items: [], nextCursor: null }, problem: null });
      }
      // English problem details on purpose: the banner must not show them.
      return Promise.resolve({
        ok: false,
        status: 409,
        data: null,
        problem: { title: 'Conflict', detail: 'The equipment changed since this draft was saved.' },
      });
    });
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
    const save = screen.getByRole('button', { name: 'Сохранить черновик' });
    fireEvent.click(save);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Черновик устарел');
    expect(alert).not.toHaveTextContent('The equipment changed');
    expect(screen.getByRole('button', { name: 'Сохранить черновик' })).toBeEnabled();
  });

  it('clears busy and shows a connection error when the save request rejects', async () => {
    apiFetch.mockImplementation((path: string) => {
      if (path.includes('/acts/equipment')) {
        return Promise.resolve({ ok: true, status: 200, data: { items: [], nextCursor: null }, problem: null });
      }
      return Promise.reject(new Error('network down'));
    });
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось соединиться с сервером.');
    expect(screen.getByRole('button', { name: 'Сохранить черновик' })).toBeEnabled();
  });

  it('shows a Russian error with retry when the equipment search fails', async () => {
    apiFetch.mockImplementation((path: string) => {
      if (path.includes('/acts/equipment')) {
        return Promise.resolve({ ok: false, status: 500, data: null, problem: null });
      }
      return Promise.resolve({ ok: true, status: 200, data: null, problem: null });
    });
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось выполнить поиск (код 500).');
    // A failed search is not shown as an empty hint.
    expect(screen.queryByText('Начните вводить имя, инвентарный номер, модель или серийный номер.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('shows a read-only numbering hint for a new act and never sends a number', async () => {
    mockRoutes(draft());
    render(<ActEditor companyId={companyId} layouts={layouts} />);
    const numberInput = screen.getByLabelText('Номер');
    expect(numberInput).toBeDisabled();
    expect(numberInput).toHaveAttribute('placeholder', 'Присвоится автоматически при сохранении');
    // Save no longer waits for a typed number.
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() =>
      expect(apiFetch.mock.calls.some(([p]) => p === `/companies/${companyId}/acts`)).toBe(true),
    );
    const call = apiFetch.mock.calls.find(([p]) => p === `/companies/${companyId}/acts`)!;
    const init = call[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body).not.toHaveProperty('number');
    expect(body.clientKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it('reuses the same client key after an unknown network outcome', async () => {
    apiFetch.mockImplementation((path: string) => {
      if (path.includes('/acts/equipment')) {
        return Promise.resolve({ ok: true, status: 200, data: { items: [], nextCursor: null }, problem: null });
      }
      return Promise.reject(new Error('network down'));
    });
    render(<ActEditor companyId={companyId} layouts={layouts} />);
    const save = screen.getByRole('button', { name: 'Сохранить черновик' });
    fireEvent.click(save);
    await screen.findByRole('alert');
    fireEvent.click(save);
    await waitFor(() => expect(apiFetch.mock.calls.length).toBe(2));
    const first = JSON.parse((apiFetch.mock.calls[0]![1] as RequestInit).body as string);
    const second = JSON.parse((apiFetch.mock.calls[1]![1] as RequestInit).body as string);
    // An unknown outcome must not rotate the key: the same payload retry
    // is idempotent server-side and can never create a duplicate.
    expect(second.clientKey).toBe(first.clientKey);
  });

  it('keeps the fields and offers an explicit action on a duplicate-key 409', async () => {
    const createdId = '88888888-8888-4888-8888-888888888888';
    apiFetch.mockImplementation((path: string) => {
      if (path.includes('/acts/equipment')) {
        return Promise.resolve({ ok: true, status: 200, data: { items: [], nextCursor: null }, problem: null });
      }
      return Promise.resolve({
        ok: false,
        status: 409,
        data: null,
        problem: { title: 'Conflict', detail: 'DuplicateCreateKey', actId: createdId },
      });
    });
    render(<ActEditor companyId={companyId} layouts={layouts} />);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Черновик уже создан с другими данными.');
    expect(screen.getByText('Дата')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Открыть созданный акт' }));
    expect(push).toHaveBeenCalledWith(`/admin/companies/${companyId}/acts/${createdId}`);
  });

  it('keeps the number read-only for saved acts and never PATCHes it', async () => {
    mockRoutes(draft());
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft('draft', 'v2', true)} />);
    const numberInput = screen.getByLabelText('Номер');
    expect(numberInput).toBeDisabled();
    expect(numberInput).toHaveValue('A-16');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() =>
      expect(
        apiFetch.mock.calls.some(
          ([p]) => p === `/companies/${companyId}/acts/44444444-4444-4444-8444-444444444444`,
        ),
      ).toBe(true),
    );
    const call = apiFetch.mock.calls.find(
      ([p]) => p === `/companies/${companyId}/acts/44444444-4444-4444-8444-444444444444`,
    )!;
    expect(JSON.parse((call[1] as RequestInit).body as string)).not.toHaveProperty('number');
  });

  it('keeps «Показать ещё» valid only for the settled query', async () => {
    const deferreds: Array<(value: { ok: boolean; status: number; data: unknown; problem: unknown }) => void> = [];
    let call = 0;
    apiFetch.mockImplementation((path: string) => {
      if (!path.includes('/acts/equipment')) {
        return Promise.resolve({ ok: true, status: 200, data: null, problem: null });
      }
      call += 1;
      if (call === 1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          data: { items: [equipmentHit('a1', 'ПК один')], nextCursor: 'c1' },
          problem: null,
        });
      }
      return new Promise((resolve) => {
        deferreds.push(resolve);
      });
    });
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
    // The first page lands with its own cursor.
    expect(await screen.findByText('ПК один')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Показать ещё' })).toBeInTheDocument();

    // Typing invalidates the old cursor immediately — the new first page
    // is still in flight, so «Показать ещё» must not be clickable.
    fireEvent.change(screen.getByLabelText('Поиск оборудования'), { target: { value: 'сер' } });
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();

    // The new query's first page lands with cursor c2.
    deferreds[deferreds.length - 1]!({
      ok: true,
      status: 200,
      data: { items: [equipmentHit('a2', 'ПК два')], nextCursor: 'c2' },
      problem: null,
    });
    expect(await screen.findByText('ПК два')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() => {
      const last = apiFetch.mock.calls[apiFetch.mock.calls.length - 1]![0] as string;
      expect(last).toContain('cursor=c2');
      expect(last).toContain('q=%D1%81%D0%B5%D1%80');
    });
  });

  function optionLabels(): string[] {
    return [...screen.getByLabelText('Вид операции').querySelectorAll('option')].map((option) => option.textContent ?? '');
  }

  it('hides receipt and repair on a new act and explains the missing employee card', () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} />);
    expect(optionLabels()).toEqual(['Выдача', 'Возврат', 'Передача', 'Перемещение', 'Списание']);
    expect(screen.getByText(/нет связанной карточки сотрудника/)).toBeInTheDocument();
  });

  it('keeps a saved receipt readable and out of the new choices', () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft('draft', 'v1')} />);
    expect(optionLabels()).toContain('Поступление (исторический вид)');
    expect(optionLabels()).not.toContain('В ремонт');
    expect(optionLabels()).not.toContain('Из ремонта');
    expect(screen.getByText('Откуда')).toBeInTheDocument();
    expect(screen.getByText('Куда')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Провести акт' })).toBeNull();
  });

  it('shows write-off parties and still offers posting', () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft('draft', 'v7')} canPost />);
    expect(screen.getByText('Сдал')).toBeInTheDocument();
    expect(screen.getByText('Принял')).toBeInTheDocument();
    expect(screen.queryByText('Откуда')).toBeNull();
    expect(screen.queryByText('Куда')).toBeNull();
    expect(screen.getByRole('button', { name: 'Провести акт' })).toBeInTheDocument();
    expect(screen.queryByText(/автоматическая проводка не поддерживается/)).toBeNull();
  });

  it('shows only the move endpoints for a relocation', () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft('draft', 'opt_5')} />);
    expect(screen.getByText('Откуда')).toBeInTheDocument();
    expect(screen.getByText('Куда')).toBeInTheDocument();
    expect(screen.getByLabelText('Локация строки 1')).toBeInTheDocument();
    expect(screen.queryByText('Сдал')).toBeNull();
    expect(screen.queryByText('Принял')).toBeNull();
  });

  it('does not search until a transfer sender is chosen', async () => {
    mockRoutes(null);
    render(<ActEditor companyId={companyId} layouts={layouts} act={draft('draft', 'v4')} />);
    expect(screen.getByText(/Сначала выберите «Сдал»/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Поиск оборудования')).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(apiFetch.mock.calls.some(([path]) => String(path).includes('/acts/equipment'))).toBe(false);
  });

  it('drops a late equipment page when Сдал changes and keeps the lines', async () => {
    const sender = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const nextSender = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const view = draft('draft', 'v4');
    view.previousUser = { id: sender, name: 'Кладовщик' };
    const pending: Array<(value: { ok: boolean; status: number; data: unknown; problem: null }) => void> = [];
    apiFetch.mockImplementation((path: string) => {
      const url = String(path);
      if (url.includes('/acts/equipment')) {
        return new Promise((resolve) => pending.push(resolve));
      }
      if (url.includes('/assets?')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          data: {
            items: [{
              id: nextSender,
              name: 'Другой',
              layoutName: 'Сотрудник',
              layoutIcon: null,
              layoutColor: null,
              archivedAt: null,
            }],
          },
          problem: null,
        });
      }
      return Promise.resolve({ ok: true, status: 200, data: { id: sender, name: 'Кладовщик' }, problem: null });
    });
    render(<ActEditor companyId={companyId} layouts={layouts} act={view} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(String(apiFetch.mock.calls.find(([path]) => String(path).includes('/acts/equipment'))?.[0])).toContain(`senderId=${sender}`);
    fireEvent.click(screen.getByRole('combobox', { name: 'Сдал' }));
    fireEvent.click(await screen.findByRole('option', { name: /Другой/ }));
    expect(screen.queryByRole('button', { name: 'Добавить' })).toBeNull();
    expect(screen.getByText('Desk PC')).toBeInTheDocument();
    expect(screen.getByText(/Строки оставлены/)).toBeInTheDocument();
    pending[0]!({
      ok: true,
      status: 200,
      data: { items: [equipmentHit('old', 'Старый ПК')], nextCursor: 'c-old' },
      problem: null,
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(screen.queryByText('Старый ПК')).toBeNull();
    const nextCall = [...apiFetch.mock.calls].reverse().find(([path]) => String(path).includes(`senderId=${nextSender}`));
    expect(nextCall).toBeDefined();
    pending[pending.length - 1]!({
      ok: true,
      status: 200,
      data: { items: [equipmentHit('new', 'Новый ПК')], nextCursor: null },
      problem: null,
    });
    expect(await screen.findByText('Новый ПК')).toBeInTheDocument();
    expect(screen.getByText('Desk PC')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Убрать строки' }));
    expect(screen.queryByText('Desk PC')).toBeNull();
  });

  it('keeps hidden requisites and lines when the kind changes', async () => {
    const sender = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const room = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const lineDestination = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const view = draft('draft', 'v4');
    view.previousUser = { id: sender, name: 'Кладовщик' };
    view.destination = { id: room, name: 'Кабинет' };
    Object.assign(view.items[0]!, { destinationId: lineDestination, destinationName: 'Стол' });
    mockRoutes(view);
    render(<ActEditor companyId={companyId} layouts={layouts} act={view} />);
    fireEvent.change(screen.getByLabelText('Вид операции'), { target: { value: 'v2' } });
    expect(screen.getByText('Desk PC')).toBeInTheDocument();
    expect(screen.getByText(/Скрытые поля не обнуляются/)).toBeInTheDocument();
    expect(screen.queryByText('Куда')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() => expect(apiFetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
    const body = JSON.parse((apiFetch.mock.calls.find(([, init]) => init?.method === 'PATCH')![1] as RequestInit).body as string);
    expect(body.previousUserId).toBe(sender);
    expect(body.destinationId).toBe(room);
    expect(body.items[0]).not.toHaveProperty('destinationId');
    expect(body.kind).toBe('v2');
  });

  it('sends a stored line location for a transfer and a chosen employee on a new issue', async () => {
    const sender = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const lineDestination = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const view = draft('draft', 'v4');
    view.previousUser = { id: sender, name: 'Кладовщик' };
    Object.assign(view.items[0]!, { destinationId: lineDestination, destinationName: 'Стол' });
    mockRoutes(view);
    const { unmount } = render(<ActEditor companyId={companyId} layouts={layouts} act={view} />);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() => expect(apiFetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
    const patch = JSON.parse((apiFetch.mock.calls.find(([, init]) => init?.method === 'PATCH')![1] as RequestInit).body as string);
    expect(patch.items[0].destinationId).toBe(lineDestination);
    unmount();

    apiFetch.mockReset();
    mockRoutes(draft());
    render(<ActEditor companyId={companyId} layouts={layouts} currentEmployee={{ id: sender, name: 'Кладовщик' }} />);
    expect(screen.queryByText(/нет связанной карточки сотрудника/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() => expect(apiFetch.mock.calls.some(([path]) => path === `/companies/${companyId}/acts`)).toBe(true));
    const created = JSON.parse((apiFetch.mock.calls.find(([path]) => path === `/companies/${companyId}/acts`)![1] as RequestInit).body as string);
    expect(created.previousUserId).toBe(sender);
    expect(created.originId).toBeNull();
    expect(created.items).toEqual([]);
  });

  describe('phone scan mode (ws-af2)', () => {
    const SESSION = '77777777-7777-4777-8777-777777777777';

    function scanRoutes(view: { current: ActView }) {
      apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
        if (path.includes('/acts/equipment')) {
          return Promise.resolve({ ok: true, status: 200, data: { items: [], nextCursor: null }, problem: null });
        }
        if (path.includes('/scan-sessions') && init?.method === 'POST' && !path.includes('revoke')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            data: { sessionId: SESSION, expiresAt: '2026-06-02T12:00:00.000Z' },
            problem: null,
          });
        }
        if (path.includes('/scan-sessions/') && init?.method === 'POST') {
          return Promise.resolve({ ok: true, status: 200, data: { sessionId: SESSION, status: 'revoked' }, problem: null });
        }
        return Promise.resolve({ ok: true, status: 200, data: view.current, problem: null });
      });
    }

    function withPhoneLine(view: ActView, extraName: string): ActView {
      const items = [
        ...view.items,
        {
          id: '88888888-8888-4888-8888-888888888888',
          position: view.items.length + 1,
          assetId: '99999999-9999-4999-8999-999999999999',
          assetName: extraName,
          layoutSlug: 'computer',
          layoutName: 'Компьютер',
          expectedVersion: 1,
          movementId: null,
        },
      ];
      return { ...view, items, version: view.version + 1 };
    }

    afterEach(() => {
      jest.useRealTimers();
    });

    it('opens from a clean draft, freezes the form and follows polled lines without reload', async () => {
      jest.useFakeTimers();
      const view = { current: draft() };
      scanRoutes(view);
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      expect(apiFetch).toHaveBeenCalledWith(
        `/companies/${companyId}/acts/${draft().id}/scan-sessions`,
        { method: 'POST' },
      );
      // A clean form is never saved silently just to connect.
      const patch = apiFetch.mock.calls.find(([path, init]) => path.endsWith(draft().id) && init?.method === 'PATCH');
      expect(patch).toBeUndefined();
      // Frozen: no save, no picker, header and line controls disabled.
      expect(screen.queryByRole('button', { name: 'Сохранить черновик' })).toBeNull();
      expect(screen.queryByPlaceholderText(/Начните вводить имя/)).toBeNull();
      expect(screen.getByLabelText('Дата')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Убрать' })).toBeDisabled();
      // The phone appends a line; the poll shows it without any reload.
      view.current = withPhoneLine(view.current, 'Телефонный скан');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3100);
      });
      expect(await screen.findByText('Телефонный скан')).toBeInTheDocument();
    });

    it('asks for an explicit save on a dirty form, then connects after saving', async () => {
      const view = { current: draft() };
      scanRoutes(view);
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.change(screen.getByLabelText('Вид операции'), { target: { value: 'v3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      expect(await screen.findByText('Чтобы подключить телефон, сначала сохраните черновик.', { exact: false })).toBeInTheDocument();
      // Nothing was opened or saved yet.
      expect(apiFetch.mock.calls.find(([path, init]) => path.includes('scan-sessions') && init?.method === 'POST')).toBeUndefined();
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить и подключить' }));
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      const patch = apiFetch.mock.calls.find(([path, init]) => path.endsWith(draft().id) && init?.method === 'PATCH');
      expect(patch).toBeDefined();
      expect(apiFetch).toHaveBeenCalledWith(
        `/companies/${companyId}/acts/${draft().id}/scan-sessions`,
        { method: 'POST' },
      );
    });

    it('ends the mode by revoking and reloading the fresh draft with editable controls', async () => {
      jest.useFakeTimers();
      const view = { current: withPhoneLine(draft(), 'Телефонный скан') };
      scanRoutes(view);
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
      expect(await screen.findByRole('button', { name: 'Сохранить черновик' })).toBeInTheDocument();
      expect(apiFetch).toHaveBeenCalledWith(
        `/companies/${companyId}/acts/${draft().id}/scan-sessions/${SESSION}/revoke`,
        { method: 'POST' },
      );
      // The fresh draft — phone line included — is on screen and editable.
      expect(await screen.findByText('Телефонный скан')).toBeInTheDocument();
      expect(screen.getByLabelText('Дата')).toBeEnabled();
      expect(screen.getAllByRole('button', { name: 'Убрать' }).every((b) => !b.hasAttribute('disabled'))).toBe(true);
    });

    it('stays read-only with a loud error when the revoke fails', async () => {
      const view = { current: draft() };
      scanRoutes(view);
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
        if (path.includes('/revoke')) {
          return Promise.resolve({ ok: false, status: 500, data: null, problem: null });
        }
        return Promise.resolve({ ok: true, status: 200, data: view.current, problem: null });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
      expect(await screen.findByText('Не удалось завершить сканирование (код 500). Телефон ещё может добавлять строки — повторите.')).toBeInTheDocument();
      // Still frozen: the phone may still be writing.
      expect(screen.getByText('Добавление с телефона открыто')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Сохранить черновик' })).toBeNull();
      expect(screen.getByLabelText('Дата')).toBeDisabled();
    });

    it('stays read-only when the revoke is confirmed but the fresh draft fails to load', async () => {
      const view = { current: draft() };
      scanRoutes(view);
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
        if (path.includes('/revoke')) {
          return Promise.resolve({ ok: true, status: 200, data: { sessionId: SESSION, status: 'revoked' }, problem: null });
        }
        // The revoke landed, the reload did not.
        return Promise.resolve({ ok: false, status: 500, data: null, problem: null });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
      expect(await screen.findByText('Сеанс завершён, но свежий черновик не загрузился (код 500). Повторите — добавленные строки сохранены на сервере.')).toBeInTheDocument();
      expect(screen.getByText('Добавление с телефона открыто')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Сохранить черновик' })).toBeNull();
    });

    it('shows a sticky "no connection" banner on failed polls and clears it on the first success', async () => {
      jest.useFakeTimers();
      const view = { current: draft() };
      scanRoutes(view);
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
        return Promise.reject(new Error('offline'));
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3100);
      });
      expect(screen.getByText('Нет связи с сервером — показаны последние полученные строки.')).toBeInTheDocument();
      // The frozen baseline stays on screen — an outage is never "no lines".
      expect(screen.getByText('Desk PC')).toBeInTheDocument();
      // The next successful tick clears the banner and shows the phone line.
      view.current = withPhoneLine(view.current, 'Телефонный скан');
      scanRoutes(view);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3100);
      });
      expect(await screen.findByText('Телефонный скан')).toBeInTheDocument();
      expect(screen.queryByText('Нет связи с сервером — показаны последние полученные строки.')).toBeNull();
    });

    it('drops a stale poll reply: a late older version never rolls the lines back', async () => {
      jest.useFakeTimers();
      const view = { current: draft() };
      scanRoutes(view);
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      // The queue answers tick 1 with a newer view, tick 2 with a stale one.
      const newer = withPhoneLine(draft(), 'Телефонный скан');
      const queue: ActView[] = [newer, draft()];
      apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
        if (path.includes('/acts/equipment')) {
          return Promise.resolve({ ok: true, status: 200, data: { items: [], nextCursor: null }, problem: null });
        }
        const next = queue.shift() ?? view.current;
        return Promise.resolve({ ok: true, status: 200, data: next, problem: null });
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3100);
      });
      expect(await screen.findByText('Телефонный скан')).toBeInTheDocument();
      await act(async () => {
        // The stale reply (older version, no phone line) lands now.
        await jest.advanceTimersByTimeAsync(3100);
      });
      expect(screen.getByText('Телефонный скан')).toBeInTheDocument();
      expect(screen.queryByText('Строка 1: Desk PC')).toBeNull();
    });

    it('keeps the session tracked and finishable when QR rendering fails', async () => {
      const view = { current: draft() };
      scanRoutes(view);
      const { toDataURL } = await import('qrcode');
      (toDataURL as jest.Mock).mockRejectedValueOnce(new Error('qr failed'));
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      // The session exists and is tracked even without its picture.
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      expect(await screen.findByText('QR не отобразился. Нажмите «Новый QR» или завершите сеанс.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Завершить' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Сохранить черновик' })).toBeNull();
    });

    it('closes the mode when the poll sees the act posted elsewhere', async () => {
      jest.useFakeTimers();
      const posted = withPhoneLine(draft('posted'), 'Телефонный скан');
      const view = { current: draft() };
      scanRoutes(view);
      render(<ActEditor companyId={companyId} layouts={layouts} act={draft()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавлять с телефона' }));
      expect(await screen.findByText('Добавление с телефона открыто')).toBeInTheDocument();
      view.current = posted;
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3100);
      });
      expect(await screen.findByText(/Проведён 2026-06-02 11:00 пользователем Ada Admin/)).toBeInTheDocument();
      expect(screen.queryByText('Добавление с телефона открыто')).toBeNull();
    });
  });
});
