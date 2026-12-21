import { GET } from './route';

const openEquipmentCode = jest.fn();
jest.mock('../../../../lib/equipment-go', () => ({
  openEquipmentCode: (...args: unknown[]) => openEquipmentCode(...args),
}));

describe('GET /go/equipment/[code]', () => {
  it('delegates the awaited code to the equipment receiver', async () => {
    const response = new Response('Not found.', { status: 404 });
    openEquipmentCode.mockResolvedValue(response);
    const req = new Request('http://test.local/go/equipment/IT-00042');
    await expect(GET(req, { params: Promise.resolve({ code: 'IT-00042' }) })).resolves.toBe(response);
    expect(openEquipmentCode).toHaveBeenCalledWith('IT-00042');
  });
});
