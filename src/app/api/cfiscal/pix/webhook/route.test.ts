import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mock = vi.hoisted(() => ({
  get: vi.fn(),
  deliver: vi.fn(),
  read: vi.fn(),
  secret: 'unit-only',
  collector: '42',
}));
vi.mock('@/lib/cfiscal/pix', () => ({
  settings: () => mock,
  ledger: 'orders',
  mercado: mock.get,
  deliver: mock.deliver,
  database: () => ({
    from: () => ({
      select: () => ({
        eq() {
          return this;
        },
        single: mock.read,
      }),
    }),
  }),
}));

const approved = {
  id: 123456,
  live_mode: true,
  collector_id: 42,
  external_reference: 'order',
  currency_id: 'BRL',
  transaction_amount: 15,
  transaction_amount_refunded: 0,
  transaction_details: { total_paid_amount: 15 },
  payment_method_id: 'pix',
  status: 'approved',
  status_detail: 'accredited',
};
const order = { id: 'order', email: 'buyer@example.invalid', payment: '123456', status: 'pending' };

function notify(secret = mock.secret) {
  const ts = Math.floor(Date.now() / 1000);
  const hash = createHmac('sha256', secret)
    .update('id:123456;request-id:req;ts:' + ts + ';')
    .digest('hex');
  return POST(
    new Request('https://example.invalid/api/cfiscal/pix/webhook?data.id=123456', {
      method: 'POST',
      headers: { 'x-signature': 'ts=' + ts + ',v1=' + hash, 'x-request-id': 'req' },
      body: JSON.stringify({ type: 'payment', live_mode: true, data: { id: 123456 } }),
    }),
  );
}

describe('CFiscal Pix commercial webhook', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.get.mockResolvedValue(approved);
    mock.read.mockResolvedValue({ data: order });
  });
  it('rejects forged payment notifications before any provider lookup', async () => {
    expect((await notify('forged')).status).toBe(401);
    expect(mock.get).not.toHaveBeenCalled();
  });
  it.each([
    { collector_id: 43 },
    { currency_id: 'USD' },
    { transaction_amount: 14.99 },
    { live_mode: false },
    { payment_method_id: 'visa' },
    { status: 'pending' },
    { status_detail: 'in_process' },
    { id: 987654 },
    { transaction_details: { total_paid_amount: 14 } },
  ])('rejects divergent payment %o', async (patch) => {
    mock.get.mockResolvedValue({ ...approved, ...patch });
    await notify();
    expect(mock.deliver).not.toHaveBeenCalled();
  });
  it('delivers only once and ignores the replay', async () => {
    expect((await notify()).status).toBe(200);
    expect(mock.get).toHaveBeenCalledWith('/v1/payments/123456');
    expect(mock.deliver).toHaveBeenCalledWith('order', order.email, '123456');
    mock.read.mockResolvedValue({ data: { ...order, status: 'paid' } });
    await notify();
    expect(mock.deliver).toHaveBeenCalledTimes(1);
  });
  it('requires the stored payment binding', async () => {
    mock.read.mockResolvedValue({ data: { ...order, payment: '999' } });
    expect((await notify()).status).toBe(409);
    expect(mock.deliver).not.toHaveBeenCalled();
  });
});
