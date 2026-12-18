/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { DataTable } from './data-table';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

type Row = { id: string; name: string };

const rows: Row[] = [{ id: '1', name: 'Alpha' }];

describe('DataTable header aside', () => {
  it('sorts from the header button and leaves an aside click alone', () => {
    const onSortChange = jest.fn();
    const onFilter = jest.fn();
    render(
      <DataTable
        columns={[
          {
            id: 'name',
            header: 'Name',
            width: 160,
            sortValue: (row) => row.name,
            headerAside: (
              <button type="button" onClick={onFilter}>
                Фильтр столбца
              </button>
            ),
            render: (row) => row.name,
          },
        ]}
        rows={rows}
        sort={null}
        onSortChange={onSortChange}
        stickyColumns={0}
      />,
    );
    const sort = screen.getByRole('button', { name: 'Name' });
    const filter = screen.getByRole('button', { name: 'Фильтр столбца' });
    expect(sort).not.toBe(filter);
    filter.focus();
    fireEvent.click(filter);
    expect(onFilter).toHaveBeenCalledTimes(1);
    expect(onSortChange).not.toHaveBeenCalled();
    sort.focus();
    fireEvent.keyDown(sort, { key: 'Enter' });
    fireEvent.click(sort);
    expect(onSortChange).toHaveBeenCalledTimes(1);
    expect(onSortChange).toHaveBeenCalledWith({ columnId: 'name', direction: 'asc' });
    expect(onFilter).toHaveBeenCalledTimes(1);
  });

  it('keeps a plain sortable header as a single button', () => {
    const onSortChange = jest.fn();
    render(
      <DataTable
        columns={[
          {
            id: 'name',
            header: 'Name',
            width: 160,
            sortValue: (row) => row.name,
            render: (row) => row.name,
          },
        ]}
        rows={rows}
        onSortChange={onSortChange}
        stickyColumns={0}
      />,
    );
    const header = screen.getByRole('columnheader', { name: 'Name' });
    expect(header.querySelectorAll('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Name' }));
    expect(onSortChange).toHaveBeenCalledWith({ columnId: 'name', direction: 'asc' });
  });
});
