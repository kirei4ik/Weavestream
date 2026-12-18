/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type { InventoryRound } from '@weavestream/shared';
import { InventoryClient } from './inventory-client';

jest.mock('./inventory.module.css', () => ({}));
const apiFetch = jest.fn();
jest.mock('../../../../../lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
const stop = jest.fn();
jest.mock('@zxing/browser', () => ({
  BrowserQRCodeReader: class {
    async decodeFromVideoDevice(
      _id: unknown,
      _video: unknown,
      read: (result: { getText: () => string }) => void,
    ) {
      read({ getText: () => '/go/equipment/IT-00001' });
      return { stop };
    }
  },
}));
const location = { id: 'loc', name: 'Склад' };
const employee = { id: 'emp', name: 'Техник' };
const home = { locations: [location], employees: [employee], rounds: [] };
const time = '2026-12-01T10:00:00.000Z';
const item = {
  id: 'device',
  name: 'Экран',
  number: null,
  location,
  employee,
  expected: true,
  observed: null,
};
const round: InventoryRound = {
  id: 'round',
  locationName: location.name,
  location,
  startedAt: time,
  finishedAt: null,
  version: 1,
  items: [item, { ...item, id: 'miss', name: 'Телефон' }],
};
const observed = { location, employee: null, at: time };
const counted = { ...round, version: 2, items: [{ ...item, observed }, round.items[1]!] };
const client = (initial: InventoryRound | null) => (
  <InventoryClient home={home} companyId="co" zone="UTC" initial={initial} />
);
const ok = (round: InventoryRound, duplicate = false) => ({ ok: true, data: { round, duplicate } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
beforeEach(() => apiFetch.mockReset());
it('starts, reads camera without mutation, retries an uncertain response and resumes after reload', async () => {
  apiFetch
    .mockResolvedValueOnce(ok(round))
    .mockResolvedValueOnce({ ok: false, status: 0 })
    .mockResolvedValueOnce(ok(counted));
  const page = render(client(null));
  change('Локация обхода', 'loc');
  click('Начать обход');
  await screen.findByText('Сканировать QR');
  click('Сканировать QR');
  await screen.findByDisplayValue('/go/equipment/IT-00001');
  expect(stop).toHaveBeenCalled();
  expect(apiFetch).toHaveBeenCalledTimes(1);
  change('Фактический ответственный', 'none');
  click('Подтвердить наличие');
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет подтверждения');
  click('Подтвердить наличие');
  await screen.findByText('Отметка сохранена.');
  expect(apiFetch).toHaveBeenLastCalledWith('/companies/co/inventory/round/scan', {
    method: 'POST',
    body: JSON.stringify({ value: '/go/equipment/IT-00001', locationId: 'loc', employeeId: null }),
  });
  page.unmount();
  render(client(counted));
  expect(screen.getByText('Найдены (1)')).toBeInTheDocument();
  expect(screen.getByText('Пока не найдены (1)')).toBeInTheDocument();
});
it('keeps duplicates out of counts, distinguishes discrepancies and locks the final report', async () => {
  const next = {
    ...counted,
    version: 3,
    items: [...counted.items, { ...item, id: 'extra', expected: false, location: null, observed }],
  };
  apiFetch
    .mockResolvedValueOnce(ok(next, true))
    .mockResolvedValueOnce(ok({ ...next, finishedAt: time }));
  render(client(next));
  change('Номер или ссылка QR', 'IT-00001');
  change('Фактический ответственный', 'emp');
  click('Подтвердить наличие');
  await screen.findByText(/Уже учтено/);
  click('Завершить обход');
  click('Сформировать отчёт');
  await screen.findByText('Итоговый отчёт');
  expect(apiFetch).toHaveBeenLastCalledWith('/companies/co/inventory/round/finish', {
    method: 'POST',
    body: JSON.stringify({ version: 3 }),
  });
  for (const label of ['Найдены (1)', 'Неожиданные (1)', 'Отсутствуют (1)', 'Расхождения (2)'])
    expect(screen.getByText(label)).toBeInTheDocument();
  expect(screen.queryByText('Подтвердить наличие')).toBeNull();
});
