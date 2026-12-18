/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EquipmentLabelState } from '@weavestream/shared';
import { EquipmentLabelPanel } from './equipment-label-panel';

const apiFetch = jest.fn();
const refresh = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh, replace: jest.fn() }),
}));
jest.mock('../../../../../../lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
jest.mock('../../../../../../lib/timezone-context', () => ({
  FormattedDateTime: ({ value }: { value: string }) => <span>{value}</span>,
}));

const baseState: EquipmentLabelState = {
  status: 'unmarked',
  printedAt: null,
  appliedAt: null,
  confirmedBy: null,
  updatedAt: '2026-12-16T10:00:00.000Z',
  configured: true,
};

const base = {
  companyId: 'company-1',
  assetId: 'asset-1',
  inventoryNo: 'IT-00042',
  labelState: baseState,
  canManage: true,
  archived: false,
};

beforeEach(() => {
  apiFetch.mockReset();
  refresh.mockReset();
});

describe('EquipmentLabelPanel', () => {
  it('shows state and number without writing on open; cancel in the dialog writes nothing', async () => {
    render(<EquipmentLabelPanel {...base} />);
    expect(apiFetch).not.toHaveBeenCalled();
    expect(screen.getByText('Не промаркировано')).toBeInTheDocument();
    expect(screen.getByText('IT-00042')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Предпросмотр наклейки' })).toHaveAttribute(
      'href',
      '/admin/companies/company-1/assets/asset-1/label',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить печать' }));
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('confirms printing with the seen version and then confirms applying', async () => {
    const printed: EquipmentLabelState = {
      ...baseState,
      status: 'printed',
      printedAt: '2026-12-16T11:00:00.000Z',
      confirmedBy: 'Op One',
      updatedAt: '2026-12-16T11:00:00.000Z',
    };
    const applied: EquipmentLabelState = {
      ...printed,
      status: 'applied',
      appliedAt: '2026-12-16T12:00:00.000Z',
      updatedAt: '2026-12-16T12:00:00.000Z',
    };
    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, data: printed });
    render(<EquipmentLabelPanel {...base} />);
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить печать' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Подтвердить печать' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(apiFetch).toHaveBeenCalledWith('/companies/company-1/assets/asset-1/label', {
      method: 'POST',
      body: JSON.stringify({
        action: 'confirm_print',
        expectedUpdatedAt: baseState.updatedAt,
      }),
    });
    expect(await screen.findByText('Напечатано')).toBeInTheDocument();
    expect(screen.getByText('Op One')).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);

    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, data: applied });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить наклеивание' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Подтвердить наклеивание' }).at(-1)!);
    await waitFor(() => expect(screen.getByText('Наклеено')).toBeInTheDocument());
    expect(JSON.parse(apiFetch.mock.calls[1][1].body)).toEqual({
      action: 'confirm_applied',
      expectedUpdatedAt: printed.updatedAt,
    });
  });

  it('shows the server conflict, refreshes, and clears busy on failure', async () => {
    apiFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      problem: { detail: 'Карточка изменилась', error: 'asset_changed' },
    });
    render(<EquipmentLabelPanel {...base} />);
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить печать' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Подтвердить печать' }).at(-1)!);
    expect(await screen.findByText('Карточка изменилась')).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Подтвердить печать' })).toBeEnabled();

    apiFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить печать' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Подтвердить печать' }).at(-1)!);
    expect(await screen.findByText(/Проверьте соединение/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Подтвердить печать' }).at(-1)).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
  });

  it('hides write actions from a reader and explains an unconfigured layout', async () => {
    const { rerender } = render(<EquipmentLabelPanel {...base} canManage={false} />);
    expect(screen.queryByRole('button', { name: 'Подтвердить печать' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Предпросмотр наклейки' })).toBeInTheDocument();

    rerender(<EquipmentLabelPanel {...base} labelState={{ ...baseState, configured: false }} />);
    expect(screen.getByText(/Поля статуса маркировки ещё не добавлены/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Подтвердить печать' })).not.toBeInTheDocument();
  });

  it('offers replacement and reprint in an accessible flow', async () => {
    const applied: EquipmentLabelState = {
      ...baseState,
      status: 'applied',
      printedAt: '2026-12-16T11:00:00.000Z',
      appliedAt: '2026-12-16T11:30:00.000Z',
      confirmedBy: 'Op One',
    };
    const replacement: EquipmentLabelState = {
      ...applied,
      status: 'needs_replacement',
      confirmedBy: 'Op Two',
      updatedAt: '2026-12-16T12:00:00.000Z',
    };
    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, data: replacement });
    render(<EquipmentLabelPanel {...base} labelState={applied} />);
    expect(screen.queryByRole('button', { name: 'Подтвердить наклеивание' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Требует замены' }));
    fireEvent.click(screen.getByRole('button', { name: 'Отметить замену' }));
    expect(await screen.findByText('Требует замены', { selector: 'span' })).toBeInTheDocument();
    expect(JSON.parse(apiFetch.mock.calls[0][1].body).action).toBe('mark_needs_replacement');
  });
});
