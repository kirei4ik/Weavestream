/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type { LayoutFieldSummary } from '@weavestream/shared';
import { columnFilterAside } from './asset-column-filter';

const serial: LayoutFieldSummary = {
  id: 'f-serial',
  name: 'Серийный номер',
  slug: 'serial',
  fieldType: 'TEXT',
  position: 0,
  isRequired: false,
  isUniquePerCompany: false,
  visibleToClients: true,
  isPrimary: false,
  showInTable: true,
  options: {},
  archivedAt: null,
};

describe('column filter menu', () => {
  it('does not offer a menu for a type the server rejects', () => {
    const aside = columnFilterAside({
      companyId: 'c-1',
      field: { ...serial, fieldType: 'TAGS', slug: 'tags', name: 'Метки' },
      fieldFilters: {},
      presenceFilters: {},
      onApply: jest.fn(),
      onClear: jest.fn(),
    });
    expect(aside).toBeUndefined();
  });

  it('applies and clears only this column from the keyboard', () => {
    const onApply = jest.fn();
    const onClear = jest.fn();
    render(
      <div>
        {columnFilterAside({
          companyId: 'c-1',
          field: serial,
          fieldFilters: { serial: 'OLD', site: 'hq' },
          presenceFilters: {},
          onApply,
          onClear,
        })}
      </div>,
    );
    const trigger = screen.getByRole('button', { name: 'Фильтр столбца Серийный номер, задан' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const dialog = screen.getByRole('dialog', { name: 'Фильтр столбца Серийный номер' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'равно' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'содержит' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Значение' }), {
      target: { value: 'SN-9' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(onApply).toHaveBeenCalledWith({ slug: 'serial', op: 'contains', value: 'SN-9' });
    expect(onClear).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Фильтр столбца Серийный номер, задан' }), {
      key: 'ArrowDown',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    expect(onClear).toHaveBeenCalledWith('serial');
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape and returns focus to the trigger', () => {
    render(
      <div>
        {columnFilterAside({
          companyId: 'c-1',
          field: serial,
          fieldFilters: {},
          presenceFilters: {},
          onApply: jest.fn(),
          onClear: jest.fn(),
        })}
      </div>,
    );
    const trigger = screen.getByRole('button', { name: 'Фильтр столбца Серийный номер' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Применить' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Сбросить' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
  });
});
