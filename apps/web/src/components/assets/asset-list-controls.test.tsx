/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type { LayoutFieldSummary } from '@weavestream/shared';
import { AssetColumnsButton, AssetFiltersButton } from './asset-list-controls';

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
});
