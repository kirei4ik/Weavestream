/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { apiFetch } from '../../../../../../lib/api';
import { EquipmentConfirm } from './equipment-confirm';

jest.mock('../../../../../../lib/api', () => ({
  apiFetch: jest.fn(),
}));

const fetchMock = apiFetch as jest.Mock;

const base = {
  companyId: 'company-1',
  assetId: 'asset-1',
  hasInventoryNo: true,
  archived: false,
  canConfirm: true,
};

function identity(over: Record<string, unknown> = {}) {
  return {
    state: 'missing',
    code: 'IT-00042',
    codeError: null,
    printReady: false,
    auditPending: false,
    updatedAt: '2026-12-16T00:00:00.000Z',
    model: 'Model X',
    serial: 'SN-1',
    ...over,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe('EquipmentConfirm', () => {
  it('does not ask the registry for a layout without active inventory_no or an archived card', () => {
    const { rerender } = render(<EquipmentConfirm {...base} hasInventoryNo={false} />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText('Инвентарный номер')).not.toBeInTheDocument();
    rerender(<EquipmentConfirm {...base} archived />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText('Инвентарный номер')).not.toBeInTheDocument();
  });

  it('works for an arbitrary layout slug when the card has the field', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, data: identity() });
    render(<EquipmentConfirm {...base} hasInventoryNo />);
    expect(await screen.findByText('Номер ещё не зарезервирован')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows pending as distinct from a registry failure and does not treat failure as absence', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, data: identity({ state: 'pending' }) });
    render(<EquipmentConfirm {...base} />);
    expect(await screen.findByText('Номер зарезервирован, идентичность не подтверждена')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Подтвердить инвентарный номер' })).toBeEnabled();

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, data: identity({ state: 'unavailable', code: 'IT-00042' }) });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить снова' }));
    expect(await screen.findByText('Реестр не ответил. Это не значит, что номера нет.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Подтвердить инвентарный номер' })).not.toBeInTheDocument();
    expect(screen.getByText('IT-00042')).toBeInTheDocument();
  });

  it('confirms only after acknowledgement and then offers print', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, data: identity() })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { state: 'verified', printReady: true, updatedAt: '2026-12-16T00:00:00.000Z', replayed: false } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: identity({ state: 'verified', printReady: true }) });
    render(<EquipmentConfirm {...base} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить инвентарный номер' }));
    const submit = screen.getByRole('button', { name: 'Подтвердить' });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(fetchMock.mock.calls[1][0]).toContain('/confirm');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      updatedAt: '2026-12-16T00:00:00.000Z',
      acknowledged: true,
    });
    expect(await screen.findByRole('link', { name: 'Печать QR-наклейки' })).toHaveAttribute(
      'href',
      '/admin/companies/company-1/assets/asset-1/label',
    );
  });

  it('keeps an uncertain confirm retryable and hides confirm on conflict', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, data: identity({ state: 'pending' }) })
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        problem: { detail: 'Исход не определён', error: 'equipment_uncertain', status: 503 },
      });
    render(<EquipmentConfirm {...base} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить инвентарный номер' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
    expect(await screen.findByText(/Исход подтверждения не определён/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить подтверждение' })).toBeEnabled();

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, data: identity({ state: 'conflict' }) });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить снова' }));
    expect(await screen.findByText('Номер нельзя подтвердить для этого оборудования')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить подтверждение' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Подтвердить инвентарный номер' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Печать QR-наклейки' })).not.toBeInTheDocument();
  });

  it('offers audit recovery only while the projection is missing', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, data: identity({ state: 'pending' }) })
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        problem: { detail: 'Исход не определён', error: 'equipment_uncertain', status: 503 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: identity({ state: 'verified', printReady: true, auditPending: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { state: 'verified', printReady: true, updatedAt: '2026-12-16T00:00:00.000Z', replayed: true },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: identity({ state: 'verified', printReady: true, auditPending: false }),
      });
    render(<EquipmentConfirm {...base} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить инвентарный номер' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
    expect(await screen.findByRole('button', { name: 'Повторить подтверждение' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Проверить снова' }));
    expect(await screen.findByText('Номер уже подтверждён. Запись аудита ещё не сохранена.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Восстановить запись аудита' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
    expect(await screen.findByRole('link', { name: 'Печать QR-наклейки' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Восстановить запись аудита' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Подтвердить инвентарный номер' })).not.toBeInTheDocument();
  });

  it('shows the state to a reader and does not offer confirm', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: identity({ state: 'verified', printReady: true, auditPending: true }),
    });
    render(<EquipmentConfirm {...base} canConfirm={false} />);
    expect(await screen.findByRole('link', { name: 'Печать QR-наклейки' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Подтвердить инвентарный номер' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Восстановить запись аудита' })).not.toBeInTheDocument();
  });
});
