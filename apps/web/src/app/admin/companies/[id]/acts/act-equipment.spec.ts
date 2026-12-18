import {
  appendEquipmentPage,
  equipmentMatchLabel,
  equipmentPageIsCurrent,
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

  it('adds senderId only when a transfer sender is selected', () => {
    const sender = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    expect(equipmentSearchPath('co', { senderId: sender, limit: 50 })).toBe(
      `/companies/co/acts/equipment?senderId=${sender}&limit=50`,
    );
    expect(equipmentSearchPath('co', { senderId: null, limit: 50 })).toBe(
      '/companies/co/acts/equipment?limit=50',
    );
  });

  it('retires a cursor when the sender changes', () => {
    const page = { q: '', type: '', senderId: 'a', cursor: 'c1' };
    expect(equipmentPageIsCurrent(page, { q: '', type: '', senderId: 'a' })).toBe(true);
    expect(equipmentPageIsCurrent(page, { q: '', type: '', senderId: 'b' })).toBe(false);
    expect(equipmentPageIsCurrent({ ...page, cursor: null }, { q: '', type: '', senderId: 'a' })).toBe(false);
  });

  it('explains a duplicate and which field matched', () => {
    expect(equipmentPickRefusal([{ assetId: 'a' }], 'a')).toBe('Это оборудование уже в акте.');
    expect(equipmentPickRefusal([{ assetId: 'a' }], 'b')).toBeNull();
    expect(equipmentMatchLabel('serial')).toBe('Совпадение: серийный номер');
    expect(equipmentMatchLabel('inventory_no')).toBe('Совпадение: инвентарный номер');
    expect(equipmentMatchLabel('name')).toBe('Совпадение: имя');
    expect(equipmentMatchLabel('model')).toBe('Совпадение: модель');
    expect(equipmentMatchLabel(null)).toBeNull();
  });
});