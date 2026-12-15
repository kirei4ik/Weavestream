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
      sort: { field: 'ram', direction: 'desc' },
      columnSlugs: ['owner', 'serial'],
    });
  });

  it('accepts columns=table as a slug and does not treat it as a filter', () => {
    expect(readAssetListQuery({ columns: 'table' })).toEqual({
      fieldFilters: {},
      presenceFilters: {},
      sort: undefined,
      columnSlugs: ['table'],
    });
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
