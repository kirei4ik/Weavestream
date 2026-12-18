import type { Prisma } from '@prisma/client';
import type { AuthedUser } from '../common/current-user.decorator.js';
import { AssetsService } from './assets.service.js';
import { LABEL_STATUS_CHOICES } from '@weavestream/shared';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const OPERATOR = { id: 'u-1', role: 'OPERATOR' } as unknown as AuthedUser;

function field(id: string, layoutId: string) {
  return {
    id,
    slug: 'label_status',
    fieldType: 'DROPDOWN',
    assetLayoutId: layoutId,
    options: { choices: LABEL_STATUS_CHOICES },
    archivedAt: null,
  };
}

function setup() {
  const fields = [field('f-computer', 'l-computer'), field('f-nas', 'l-nas')];
  const prisma = {
    assetField: { findMany: jest.fn(async () => fields) },
    $queryRaw: jest.fn(async () => [{ asset_id: 'a-old' }, { asset_id: 'a-new-empty' }]),
    asset: { findMany: jest.fn(async () => []) },
  };
  const service = new AssetsService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, prisma };
}

describe('label status filter', () => {
  it.each(['unmarked', 'Не промаркировано', 'НЕ ПРОМАРКИРОВАНО'])(
    'finds old empty cards for the unmarked label (%s)',
    async (raw) => {
      const { service, prisma } = setup();
      await service.list(OPERATOR, COMPANY, { fieldFilters: { label_status: raw } });
      const sql = (prisma.$queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
      expect(sql.text).toContain('asset_layout_id IN');
      expect(sql.text).toContain('NOT EXISTS');
      expect(sql.values).toEqual(expect.arrayContaining([COMPANY, ['f-computer', 'f-nas']]));
      const where = (prisma.asset.findMany.mock.calls[0] as unknown as [{ where: Prisma.AssetWhereInput }])[0].where;
      expect(where.AND).toEqual([{ id: { in: ['a-old', 'a-new-empty'] } }]);
    },
  );

  it('still uses equality for a concrete status', async () => {
    const { service, prisma } = setup();
    await service.list(OPERATOR, COMPANY, { fieldFilters: { label_status: 'applied' } });
    const sql = (prisma.$queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0];
    expect(sql.text).toContain('asset_field_values');
    expect(sql.text).not.toContain('NOT EXISTS');
    expect(sql.text).toContain('asset_field_id');
  });
});
