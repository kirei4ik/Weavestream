import { BadRequestException } from '@nestjs/common';
import { readAssetListQuery } from './asset-list-query.js';

describe('readAssetListQuery', () => {
  it('reads equality, presence, sort and extra columns', () => {
    expect(
      readAssetListQuery({
        'field.serial': 'SN-1',
        'op.owner': 'empty',
        sort: 'ram',
        dir: 'desc',
        columns: ' owner, serial ,owner,NOT SLUG',
      }),
    ).toEqual({
      fieldFilters: { serial: 'SN-1' },
      presenceFilters: { owner: 'empty' },
      containsFilters: {},
      sort: { field: 'ram', direction: 'desc' },
      columnSlugs: ['owner', 'serial'],
    });
  });

  it('accepts columns=table as a slug and does not treat it as a filter', () => {
    expect(readAssetListQuery({ columns: 'table' })).toEqual({
      fieldFilters: {},
      presenceFilters: {},
      containsFilters: {},
      sort: undefined,
      columnSlugs: ['table'],
    });
  });

  it('reads a contains operator with its value and removes it from equality', () => {
    expect(
      readAssetListQuery({
        'field.model': 'MateBook',
        'op.model': 'contains',
        'field.serial': 'SN-1',
      }),
    ).toEqual({
      fieldFilters: { serial: 'SN-1' },
      presenceFilters: {},
      containsFilters: { model: 'MateBook' },
      sort: undefined,
      columnSlugs: [],
    });
    expect(() => readAssetListQuery({ 'op.model': 'contains' })).toThrow(BadRequestException);
    expect(() => readAssetListQuery({ 'field.model': '  ', 'op.model': 'contains' })).toThrow(
      BadRequestException,
    );
  });

  it('rejects a presence operator combined with equality', () => {
    expect(() => readAssetListQuery({ 'field.owner': 'x', 'op.owner': 'filled' })).toThrow(
      BadRequestException,
    );
  });

  it('rejects an unknown presence operator and a half-specified sort', () => {
    expect(() => readAssetListQuery({ 'op.owner': 'missing' })).toThrow(BadRequestException);
    expect(() => readAssetListQuery({ sort: 'name' })).toThrow(BadRequestException);
    expect(() => readAssetListQuery({ dir: 'asc' })).toThrow(BadRequestException);
  });

  it('caps extra columns at 40', () => {
    const columns = Array.from({ length: 45 }, (_, i) => `col_${i}`).join(',');
    expect(readAssetListQuery({ columns }).columnSlugs).toHaveLength(40);
  });
});
