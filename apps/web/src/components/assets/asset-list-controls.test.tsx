/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { LayoutFieldSummary } from '@weavestream/shared';
import { apiFetch } from '../../lib/api';
import {
  AssetColumnsButton,
  AssetFilterEditor,
  AssetFiltersButton,
  columnFilterCopy,
  fieldFilterChange,
  fieldFilterClear,
  isServerFilterableField,
} from './asset-list-controls';

jest.mock('../../lib/api', () => ({
  apiFetch: jest.fn(),
}));

const serial: LayoutFieldSummary = {
  id: 'f-serial',
  name: 'Serial',
  slug: 'serial',
  fieldType: 'TEXT',
  position: 0,
  isRequired: false,
  isUniquePerCompany: false,
  visibleToClients: true,
  isPrimary: false,
  showInTable: false,
  options: {},
  archivedAt: null,
};

describe('asset list controls', () => {
  it('hides a column, moves it, and resets', () => {
    const onChange = jest.fn();
    const onReset = jest.fn();
    render(
      <AssetColumnsButton
        choices={[
          { id: 'name', label: 'Name', required: true },
          { id: 'field:serial', label: 'Serial' },
        ]}
        prefs={{ order: ['name', 'field:serial'], hidden: [], widths: {} }}
        customized={false}
        onChange={onChange}
        onReset={onReset}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
    expect(screen.getByRole('checkbox', { name: 'Show Name' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Serial' }));
    expect(onChange).toHaveBeenCalledWith({
      order: ['name', 'field:serial'],
      hidden: ['field:serial'],
      widths: {},
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move Serial up' }));
    expect(onChange).toHaveBeenCalledWith({
      order: ['field:serial', 'name'],
      hidden: [],
      widths: {},
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset columns' }));
    expect(onReset).toHaveBeenCalled();
  });

  it('applies an equality filter and clears all filters', () => {
    const onApply = jest.fn();
    const onClear = jest.fn();
    render(
      <AssetFiltersButton
        companyId="c-1"
        fields={[serial]}
        active={false}
        onApply={onApply}
        onClear={onClear}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter value' }), {
      target: { value: 'SN-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add filter' }));
    expect(onApply).toHaveBeenCalledWith({ slug: 'serial', op: 'eq', value: 'SN-1' });
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('builds a single-field patch and skips types the server will not filter', () => {
    expect(fieldFilterChange({ slug: 'serial', op: 'eq', value: ' SN-1 ' })).toEqual({
      'field.serial': 'SN-1',
      'op.serial': null,
      cursor: null,
    });
    expect(fieldFilterClear('serial')).toEqual({
      'field.serial': null,
      'op.serial': null,
      cursor: null,
    });
    expect(fieldFilterClear('serial')).not.toHaveProperty('field.site');
    expect(isServerFilterableField(serial)).toBe(true);
    expect(
      isServerFilterableField({ ...serial, id: 'f-tags', slug: 'tags', fieldType: 'TAGS' }),
    ).toBe(false);
    expect(
      isServerFilterableField({ ...serial, id: 'f-file', slug: 'file', fieldType: 'FILE' }),
    ).toBe(false);
    expect(
      isServerFilterableField({ ...serial, archivedAt: '2026-01-01T00:00:00.000Z' }),
    ).toBe(false);
  });
});

const owner: LayoutFieldSummary = {
  ...serial,
  id: 'f-owner',
  name: 'Owner',
  slug: 'owner',
  fieldType: 'ASSET_REFERENCE',
  options: { targetLayoutId: 'layout-people' },
};

const fetchMock = apiFetch as jest.MockedFunction<typeof apiFetch>;

async function settleSearch() {
  await act(async () => {
    jest.advanceTimersByTime(200);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe('linked record lookup', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows a failure instead of an empty list, then lists records after retry', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 500, data: { items: [{ id: 'hidden', name: 'Hidden' }] } })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { items: [{ id: 'a-1', name: 'Alpha' }] },
      });
    render(
      <AssetFilterEditor
        companyId="c-1"
        field={owner}
        draft={{ slug: 'owner', op: 'eq', value: '' }}
        onChange={jest.fn()}
      />,
    );

    await settleSearch();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load linked records.');
    expect(screen.queryByRole('button', { name: 'Hidden' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settleSearch();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load linked records.');
    expect(screen.queryByRole('button', { name: 'Alpha' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settleSearch();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Alpha' })).toBeInTheDocument();
  });

  it('uses the column menu copy when a search is rejected', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { items: [{ id: 'a-2', name: 'Бета' }] },
      });
    render(
      <AssetFilterEditor
        companyId="c-1"
        field={owner}
        draft={{ slug: 'owner', op: 'eq', value: '' }}
        onChange={jest.fn()}
        copy={columnFilterCopy}
      />,
    );

    await settleSearch();
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось загрузить связанные карточки.');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await settleSearch();
    expect(screen.getByRole('button', { name: 'Бета' })).toBeInTheDocument();
  });
});
