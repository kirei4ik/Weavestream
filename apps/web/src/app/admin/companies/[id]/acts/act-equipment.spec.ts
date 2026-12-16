import {
  appendEquipmentPage,
  equipmentMatchLabel,
  equipmentPickRefusal,
  equipmentSearchPath,
} from './act-equipment';

describe('act equipment pages', () => {
  it('keeps the 51st row when the next page is appended', () => {
    const first = Array.from({ length: 50 }, (_, i) => ({ id: `p1-${i}` }));
    const second = Array.from({ length: 50 }, (_, i) => ({ id: `p2-${i}` }));
    second.push({ id: 'p1-0' });
    const joined = appendEquipmentPage(first, second);
    expect(joined).toHaveLength(100);
    expect(joined[50]?.id).toBe('p2-0');
    expect(joined.filter((row) => row.id === 'p1-0')).toHaveLength(1);
  });

  it('asks the server for one search across a type, with a cursor', () => {
    expect(
      equipmentSearchPath('co', { q: ' INV15- ', type: 'computer', limit: 50, cursor: 'abc' }),
    ).toBe('/companies/co/acts/equipment?q=INV15-&type=computer&limit=50&cursor=abc');
  });

  it('explains a duplicate and which field matched', () => {
    expect(equipmentPickRefusal([{ assetId: 'a' }], 'a')).toBe('That equipment is already on the act.');
    expect(equipmentPickRefusal([{ assetId: 'a' }], 'b')).toBeNull();
    expect(equipmentMatchLabel('serial')).toBe('Matched serial number');
    expect(equipmentMatchLabel('inventory_no')).toBe('Matched inventory number');
    expect(equipmentMatchLabel(null)).toBeNull();
  });
});