import { beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./pix', () => ({
  mercado: m.request,
  settings: () => ({ collector: '42', applicationId: '7' }),
}));
import { findExistingOrder } from './pix-orders';
const ref = 'f0b26e42-b97e-47a9-bd58-d764f0069e14';
const id = 'ORD01234567890123456789';
const date = new Date(Date.now() - 60000).toISOString();
const order = {
  id,
  type: 'online',
  processing_mode: 'automatic',
  country_code: 'BRA',
  external_reference: ref,
  total_amount: '10.00',
  currency: 'BRL',
  user_id: '42',
  integration_data: { application_id: '7' },
  status: 'action_required',
  transactions: { payments: [] },
};
const page = (data: object[], total = data.length) => ({
  data,
  paging: {
    total: String(total),
    total_pages: String(Math.ceil(total / 100)),
    offset: '0',
    limit: '100',
  },
});
beforeEach(() => vi.resetAllMocks());
it('searches exact reference and independently validates the sole order', async () => {
  m.request
    .mockResolvedValueOnce(page([{ id, external_reference: ref }]))
    .mockResolvedValueOnce(order);
  expect((await findExistingOrder(ref, 1000, date))?.id).toBe(id);
  expect(m.request.mock.calls[0][0]).toContain('external_reference=' + ref);
});
it('keeps empty results distinct from a provider failure', async () => {
  m.request.mockResolvedValueOnce(page([]));
  expect(await findExistingOrder(ref, 1000, date)).toBeNull();
  m.request.mockRejectedValueOnce(new Error('provider'));
  await expect(findExistingOrder(ref, 1000, date)).rejects.toThrow();
});
it('rejects mismatches, duplicate matches, and wrong currency', async () => {
  m.request.mockResolvedValueOnce(page([{ id, external_reference: 'other' }]));
  await expect(findExistingOrder(ref, 1000, date)).rejects.toThrow();
  m.request.mockResolvedValueOnce(
    page([
      { id, external_reference: ref },
      { id: 'ORD09876543210987654321', external_reference: ref },
    ]),
  );
  await expect(findExistingOrder(ref, 1000, date)).rejects.toThrow();
  m.request
    .mockResolvedValueOnce(page([{ id, external_reference: ref }]))
    .mockResolvedValueOnce({ ...order, currency: 'USD' });
  await expect(findExistingOrder(ref, 1000, date)).rejects.toThrow();
});

it('checks every result page and refuses an ambiguous reference', async () => {
  const ids = Array.from({ length: 101 }, (_, i) => ({
    id: 'ORD' + String(i).padStart(20, '0'),
    external_reference: ref,
  }));
  m.request
    .mockResolvedValueOnce({
      data: ids.slice(0, 100),
      paging: { total: '101', total_pages: '2', offset: '0', limit: '100' },
    })
    .mockResolvedValueOnce({
      data: ids.slice(100),
      paging: { total: '101', total_pages: '2', offset: '100', limit: '100' },
    });
  await expect(findExistingOrder(ref, 1000, date)).rejects.toThrow();
  expect(m.request).toHaveBeenCalledTimes(2);
  expect(m.request.mock.calls[1][0]).toContain('page=2');
});
it('refuses an incomplete page before binding anything', async () => {
  m.request.mockResolvedValueOnce(page([], 1));
  await expect(findExistingOrder(ref, 1000, date)).rejects.toThrow();
  expect(m.request).toHaveBeenCalledTimes(1);
});
