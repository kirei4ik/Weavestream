/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { ActScanClient } from './scan-client';

const apiFetch = jest.fn();
jest.mock('../../../../../../../../lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

const companyId = '11111111-1111-4111-8111-111111111111';
const actId = '44444444-4444-4444-8444-444444444444';
const sessionId = '77777777-7777-4777-8777-777777777777';

function ok(data: unknown) {
  return { ok: true, status: 200, data, problem: null };
}
function problem(status: number, code: string, detail: string) {
  return { ok: false, status, data: null, problem: { title: 'x', detail, error: code } };
}

function renderClient() {
  render(<ActScanClient companyId={companyId} actId={actId} sessionId={sessionId} actNumber="ACT-1" />);
}

describe('phone scan client (ws-af2)', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('adds equipment by manual number and shows the new line', async () => {
    apiFetch.mockResolvedValue(
      ok({ result: 'added', assetId: '99999999-9999-4999-8999-999999999999', assetName: 'Ноутбук', position: 2, itemCount: 2, actVersion: 3 }),
    );
    renderClient();
    fireEvent.change(screen.getByLabelText('Номер вручную'), { target: { value: ' it-00042 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    expect(apiFetch).toHaveBeenCalledWith(
      `/companies/${companyId}/acts/${actId}/scan-items`,
      { method: 'POST', body: JSON.stringify({ sessionId, value: 'it-00042' }) },
    );
    expect(await screen.findByText('Добавлено: Ноутбук — строка 2.')).toBeInTheDocument();
  });

  it('reports a duplicate as information, not an error', async () => {
    apiFetch.mockResolvedValue(
      ok({ result: 'duplicate', assetId: '99999999-9999-4999-8999-999999999999', assetName: 'Ноутбук', position: 1, itemCount: 1, actVersion: 1 }),
    );
    renderClient();
    fireEvent.change(screen.getByLabelText('Номер вручную'), { target: { value: 'IT-00042' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    expect(await screen.findByText('Ноутбук уже в акте — строка 1.')).toBeInTheDocument();
  });

  it('shows one fixed Russian message per refusal, without raw problem details', async () => {
    apiFetch.mockResolvedValue(problem(400, 'scan_not_added', 'Equipment was not added.'));
    renderClient();
    fireEvent.change(screen.getByLabelText('Номер вручную'), { target: { value: 'X-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    const line = await screen.findByText('Не добавлено: код не найден в этой компании (или оборудование неактивно).');
    expect(line).toBeInTheDocument();
    expect(screen.queryByText(/Equipment was not added/)).toBeNull();
  });

  it('says the session is unavailable for another user’s session (404)', async () => {
    apiFetch.mockResolvedValue(problem(404, 'Not Found', 'Сеанс сканирования не найден или недоступен.'));
    renderClient();
    fireEvent.change(screen.getByLabelText('Номер вручную'), { target: { value: 'IT-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    expect(await screen.findByText('Сеанс недоступен. Откройте QR на компьютере в том же аккаунте.')).toBeInTheDocument();
  });

  it('says the session closed after TTL (410)', async () => {
    apiFetch.mockResolvedValue(problem(410, 'scan_session_closed', 'closed'));
    renderClient();
    fireEvent.change(screen.getByLabelText('Номер вручную'), { target: { value: 'IT-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    expect(await screen.findByText('Сеанс сканирования завершён или истёк. Откройте новый QR на компьютере.')).toBeInTheDocument();
  });

  it('treats a rejected request as an unknown outcome, never as success', async () => {
    apiFetch.mockRejectedValue(new Error('offline'));
    renderClient();
    fireEvent.change(screen.getByLabelText('Номер вручную'), { target: { value: 'IT-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    expect(await screen.findByText('Нет связи с сервером. Повторите — уже добавленное оборудование не задублируется.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Добавить' })).toBeEnabled();
  });

  it('always offers manual input alongside the camera button', () => {
    apiFetch.mockResolvedValue(ok({ result: 'added', assetId: 'a', assetName: 'x', position: 1, itemCount: 1, actVersion: 1 }));
    renderClient();
    expect(screen.getByRole('button', { name: 'Сканировать камерой' })).toBeInTheDocument();
    expect(screen.getByLabelText('Номер вручную')).toBeEnabled();
  });
});
