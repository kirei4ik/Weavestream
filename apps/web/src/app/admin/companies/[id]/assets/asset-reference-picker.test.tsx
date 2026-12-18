/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  AssetReferencePicker,
  ASSET_REFERENCE_PICKER_STRINGS,
} from './asset-reference-picker';

const apiFetch = jest.fn();
jest.mock('../../../../../lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

const companyId = '11111111-1111-4111-8111-111111111111';
const layoutId = '22222222-2222-4222-8222-222222222222';
const controlStyle = { width: '100%' };

type Row = {
  id: string;
  name: string;
  layoutName: string;
  layoutIcon: string | null;
  layoutColor: string | null;
  archivedAt: string | null;
};

function row(id: string, name: string, overrides: Partial<Row> = {}): Row {
  return { id, name, layoutName: 'Employee', layoutIcon: null, layoutColor: null, archivedAt: null, ...overrides };
}

function page(rows: Row[]) {
  return { ok: true, status: 200, data: { items: rows }, problem: null };
}

const RU_STRINGS = {
  pickPlaceholder: 'Выберите запись…',
  searchPlaceholder: 'Поиск по имени или полям',
  emptyNone: 'Записей пока нет.',
  failed: 'Не удалось загрузить список.',
  retry: 'Повторить',
  noTargetLayout: 'Для этого поля не настроен тип записи.',
};

beforeEach(() => {
  apiFetch.mockReset();
});

describe('AssetReferencePicker defaults (existing forms)', () => {
  it('keeps the English microcopy when strings is not passed', async () => {
    apiFetch.mockResolvedValue(page([]));
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    expect(screen.getByText(ASSET_REFERENCE_PICKER_STRINGS.pickPlaceholder)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox'));
    expect(await screen.findByText(ASSET_REFERENCE_PICKER_STRINGS.emptyNone)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(ASSET_REFERENCE_PICKER_STRINGS.searchPlaceholder)).toBeInTheDocument();
  });

  it('keeps the multi-select placeholder', () => {
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    expect(screen.getByText(ASSET_REFERENCE_PICKER_STRINGS.pickManyPlaceholder)).toBeInTheDocument();
  });

  it('keeps the no-target-layout diagnostic and fetches nothing', () => {
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={null}
        multiple={false}
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    expect(screen.getByText(ASSET_REFERENCE_PICKER_STRINGS.noTargetLayout)).toBeInTheDocument();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('AssetReferencePicker single select', () => {
  it('names the field and never selects a stale row while a new query is pending or failed', async () => {
    const onChange = jest.fn();
    apiFetch.mockResolvedValueOnce(page([row('a1', 'Иванов')])).mockRejectedValueOnce(new Error('offline'));
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={onChange}
        ariaLabel="Получатель"
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Получатель' }));
    expect(await screen.findByRole('option', { name: /Иванов/ })).toBeInTheDocument();
    const input = screen.getByPlaceholderText(ASSET_REFERENCE_PICKER_STRINGS.searchPlaceholder);
    fireEvent.change(input, { target: { value: 'Петров' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent(ASSET_REFERENCE_PICKER_STRINGS.failed);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
  });
  it('picks a row: onSelect reports {id, name}, onChange the id, list closes', async () => {
    const onChange = jest.fn();
    const onSelect = jest.fn();
    apiFetch.mockResolvedValue(page([row('a1', 'Иванов'), row('a2', 'Петров')]));
    const { rerender } = render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={onChange}
        onSelect={onSelect}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: /Иванов/ }));
    expect(onSelect).toHaveBeenCalledWith({ id: 'a1', name: 'Иванов' });
    expect(onChange).toHaveBeenCalledWith('a1');
    expect(screen.queryByRole('listbox')).toBeNull();

    rerender(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value="a1"
        onChange={onChange}
        onSelect={onSelect}
        controlStyle={controlStyle}
      />,
    );
    expect(screen.getByText('Иванов')).toBeInTheDocument();
  });

  it('click-again-to-clear emits null and does not fire onSelect', async () => {
    const onChange = jest.fn();
    const onSelect = jest.fn();
    apiFetch.mockResolvedValue(page([row('a1', 'Иванов')]));
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value="a1"
        onChange={onChange}
        onSelect={onSelect}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: /Иванов/ }));
    expect(onChange).toHaveBeenCalledWith(null);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('excludes the currently edited asset from candidates', async () => {
    apiFetch.mockResolvedValue(page([row('a1', 'Иванов'), row('a2', 'Петров')]));
    render(
      <AssetReferencePicker
        companyId={companyId}
        currentAssetId="a1"
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    expect(await screen.findByRole('option', { name: /Петров/ })).toBeInTheDocument();
    expect(screen.queryByText('Иванов')).toBeNull();
  });
});

describe('AssetReferencePicker multi select', () => {
  it('adds, then removes via the chip, firing onSelect only on adds', async () => {
    const onChange = jest.fn();
    const onSelect = jest.fn();
    apiFetch.mockResolvedValue(page([row('a1', 'Иванов'), row('a2', 'Петров')]));
    const { rerender } = render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple
        value={null}
        onChange={onChange}
        onSelect={onSelect}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: /Иванов/ }));
    // The form re-renders with the new value after every onChange.
    rerender(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple
        value={['a1']}
        onChange={onChange}
        onSelect={onSelect}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('option', { name: /Петров/ }));
    expect(onChange).toHaveBeenNthCalledWith(1, ['a1']);
    expect(onChange).toHaveBeenNthCalledWith(2, ['a1', 'a2']);
    expect(onSelect.mock.calls).toEqual([
      [{ id: 'a1', name: 'Иванов' }],
      [{ id: 'a2', name: 'Петров' }],
    ]);
    // The list stays open for series selection in multi mode.
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    rerender(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple
        value={['a1', 'a2']}
        onChange={onChange}
        onSelect={onSelect}
        controlStyle={controlStyle}
      />,
    );
    // Toggle Петров off from the list — no onSelect for a deselect.
    fireEvent.click(screen.getByRole('option', { name: /Петров/ }));
    expect(onChange).toHaveBeenLastCalledWith(['a1']);
    expect(onSelect).toHaveBeenCalledTimes(2);

    rerender(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple
        value={['a1']}
        onChange={onChange}
        onSelect={onSelect}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ASSET_REFERENCE_PICKER_STRINGS.removeLabel }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe('AssetReferencePicker backfill', () => {
  it('fetches the label for a uuid value that never appeared in a search', async () => {
    apiFetch.mockImplementation((path: string) => {
      if (path.endsWith('/assets/a1')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          data: { ...row('a1', 'Иванов'), companyId },
          problem: null,
        });
      }
      return Promise.resolve(page([]));
    });
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={['a1']}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    expect(await screen.findByText('Иванов')).toBeInTheDocument();
  });

  it('keeps the uuid-prefix fallback when the backfill fetch fails', async () => {
    apiFetch.mockImplementation((path: string) => {
      if (path.endsWith('/assets/99999999-9999-4999-8999-999999999999')) {
        return Promise.reject(new Error('network down'));
      }
      return Promise.resolve(page([]));
    });
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={['99999999-9999-4999-8999-999999999999']}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    // No crash, no unhandled rejection: the chip degrades to the id prefix.
    expect(await screen.findByText('99999999…')).toBeInTheDocument();
  });
});

describe('AssetReferencePicker failure states', () => {
  it('shows an error — never an empty list — when the response is not ok, and retries', async () => {
    apiFetch.mockResolvedValueOnce({ ok: false, status: 500, data: null, problem: null });
    apiFetch.mockResolvedValue(page([row('a1', 'Иванов')]));
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    expect(await screen.findByRole('alert')).toHaveTextContent(ASSET_REFERENCE_PICKER_STRINGS.failed);
    expect(screen.queryByText(ASSET_REFERENCE_PICKER_STRINGS.emptyNone)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ASSET_REFERENCE_PICKER_STRINGS.retry }));
    expect(await screen.findByRole('option', { name: /Иванов/ })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows an error and clears busy when the fetch rejects', async () => {
    apiFetch.mockRejectedValueOnce(new Error('network down'));
    apiFetch.mockResolvedValue(page([row('a1', 'Иванов')]));
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    expect(await screen.findByRole('alert')).toHaveTextContent(ASSET_REFERENCE_PICKER_STRINGS.failed);
    await waitFor(() =>
      expect(screen.queryByText(ASSET_REFERENCE_PICKER_STRINGS.loading)).toBeNull(),
    );
    expect(screen.queryByRole('option', { name: /Иванов/ })).toBeNull();
  });

  it('drops a stale reply so it cannot clobber the current results', async () => {
    const deferreds: Array<(value: ReturnType<typeof page>) => void> = [];
    apiFetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          deferreds.push(resolve);
        }),
    );
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    const search = await screen.findByPlaceholderText(ASSET_REFERENCE_PICKER_STRINGS.searchPlaceholder);

    fireEvent.change(search, { target: { value: 'И' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    fireEvent.change(search, { target: { value: 'Ива' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });

    deferreds[deferreds.length - 1]!(page([row('a2', 'Иванов')]));
    expect(await screen.findByRole('option', { name: /Иванов/ })).toBeInTheDocument();

    deferreds[0]!(page([row('a1', 'Петров')]));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByText('Петров')).toBeNull();
    expect(screen.getByRole('option', { name: /Иванов/ })).toBeInTheDocument();
  });
});

describe('AssetReferencePicker overrides and guards', () => {
  it('accepts Russian strings without touching the defaults', async () => {
    apiFetch.mockResolvedValue(page([]));
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
        strings={RU_STRINGS}
      />,
    );
    expect(screen.getByText(RU_STRINGS.pickPlaceholder)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox'));
    expect(await screen.findByText(RU_STRINGS.emptyNone)).toBeInTheDocument();
    expect(ASSET_REFERENCE_PICKER_STRINGS.pickPlaceholder).toBe('Pick an asset…');
  });

  it('uses the no-target-layout override for the diagnostic', () => {
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={null}
        multiple={false}
        value={null}
        onChange={() => {}}
        controlStyle={controlStyle}
        strings={RU_STRINGS}
      />,
    );
    expect(screen.getByText(RU_STRINGS.noTargetLayout)).toBeInTheDocument();
  });

  it('does not open when disabled', () => {
    apiFetch.mockResolvedValue(page([]));
    render(
      <AssetReferencePicker
        companyId={companyId}
        targetLayoutId={layoutId}
        multiple={false}
        value={null}
        onChange={() => {}}
        disabled
        controlStyle={controlStyle}
      />,
    );
    const anchor = screen.getByRole('combobox');
    expect(anchor).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(anchor);
    fireEvent.keyDown(anchor, { key: 'ArrowDown' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
