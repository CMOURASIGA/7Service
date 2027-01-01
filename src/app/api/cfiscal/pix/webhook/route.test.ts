import { createHmac } from 'node:crypto';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { POST } from './route';
import { createOrder, copyCode, readOrder } from '@/lib/cfiscal/pix-orders';
const mock = vi.hoisted(() => ({
  remote: vi.fn(),
  deliver: vi.fn(),
  read: vi.fn(),
  update: vi.fn(),
  config: { collector: '42', applicationId: '55', secret: 'synthetic-hmac-only' },
}));
vi.mock('@/lib/cfiscal/guest-invite', () => ({ maybeInviteGuest: vi.fn() }));
vi.mock('@/lib/cfiscal/pix', () => ({
  settings: () => mock.config,
  mercado: mock.remote,
  deliver: mock.deliver,
  ledger: 'ledger',
  database: () => ({
    from: () => ({
      select: () => ({
        eq() {
          return this;
        },
        single: mock.read,
      }),
      update: mock.update,
    }),
  }),
}));
const id = 'ORD01HRYFWNYRE1MR1E60MW3X0T2P';
const ref = '12345678-1234-4123-8123-123456789012';
const row = {
  id: ref,
  identity_id: 'synthetic-user',
  cnpj: '0'.repeat(14),
  email: 'payer@example.invalid',
  status: 'pending',
  payment: id,
  collector: '42',
  price_cents: 1500,
};
const payment = {
  id: 'PAY01HRYFXQ53Q3JPEC48MYWMR0TE',
  amount: '15.00',
  paid_amount: '15.00',
  payment_method: { id: 'pix', type: 'bank_transfer' },
  status: 'processed',
  status_detail: 'accredited',
};
const order = {
  id,
  external_reference: ref,
  user_id: '42',
  integration_data: { application_id: '55' },
  country_code: 'BRA',
  type: 'online',
  processing_mode: 'automatic',
  total_amount: '15.00',
  total_paid_amount: '15.00',
  status: 'processed',
  status_detail: 'accredited',
  transactions: { payments: [payment] },
};
const event = {
  api_version: 'v1',
  action: 'order.processed',
  type: 'order',
  live_mode: true,
  user_id: '42',
  application_id: '55',
  data: { id, external_reference: ref, currency_id: 'BRL', status: 'processed' },
};
function notify(patch: object = {}, key = mock.config.secret) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', key)
    .update('id:' + id.toLowerCase() + ';request-id:req;ts:' + ts + ';')
    .digest('hex');
  return POST(
    new Request('https://portal.invalid/webhook?data.id=' + id.toLowerCase(), {
      method: 'POST',
      headers: { 'x-signature': 'ts=' + ts + ',v1=' + sig, 'x-request-id': 'req' },
      body: JSON.stringify({ ...event, ...patch }),
    }),
  );
}
describe('Orders Pix', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.remote.mockResolvedValue(order);
    mock.read.mockResolvedValue({ data: row });
    mock.update.mockReturnValue({ eq: () => ({ error: null }) });
  });
  it('POST uses the same local UUID for idempotency and reconciliation', async () => {
    mock.remote.mockResolvedValue({ id, external_reference: ref, total_amount: '15.00' });
    expect(await createOrder(ref, row.email, 1500)).toBe(id);
    expect(mock.remote).toHaveBeenCalledWith('/v1/orders', ref, {
      type: 'online',
      processing_mode: 'automatic',
      external_reference: ref,
      total_amount: '15.00',
      payer: { email: row.email },
      transactions: {
        payments: [{ amount: '15.00', payment_method: { id: 'pix', type: 'bank_transfer' } }],
      },
    });
  });
  it('waiting transfer returns copy code but cannot settle from event claims', async () => {
    const waiting = { status: 'action_required', status_detail: 'waiting_transfer' };
    mock.remote.mockResolvedValue({
      ...order,
      ...waiting,
      total_paid_amount: '0.00',
      transactions: {
        payments: [
          {
            ...payment,
            ...waiting,
            paid_amount: '0.00',
            payment_method: { ...payment.payment_method, qr_code: 'synthetic' },
          },
        ],
      },
    });
    expect(copyCode(await readOrder(id, ref, 1500))).toBe('synthetic');
    expect((await notify()).status).toBe(503);
    expect(mock.deliver).not.toHaveBeenCalled();
  });
  it('verifies GET and ignores duplicate settlement', async () => {
    expect((await notify()).status).toBe(200);
    expect(mock.remote).toHaveBeenCalledWith('/v1/orders/' + id);
    mock.read.mockResolvedValue({ data: { ...row, status: 'paid' } });
    await notify();
    expect(mock.deliver).toHaveBeenCalledExactlyOnceWith(ref, row.identity_id, row.cnpj, id);
  });
  it('rejects an unbound order', async () => {
    mock.read.mockResolvedValue({ data: { ...row, cnpj: null } });
    expect((await notify()).status).toBe(409);
    expect(mock.deliver).not.toHaveBeenCalled();
  });
  it('invalid signature', async () => {
    expect((await notify({}, 'wrong')).status).toBe(401);
    expect(mock.remote).not.toHaveBeenCalled();
  });
  it.each([
    { type: 'payment' },
    { live_mode: false },
    { user_id: '43' },
    { application_id: '56' },
    { data: { ...event.data, currency_id: 'USD' } },
    { data: { ...event.data, id: 'ORDOTHER' } },
    { data: { ...event.data, external_reference: 'another' } },
  ])('reject event %o', async (patch) => {
    expect((await notify(patch)).status).toBeGreaterThanOrEqual(400);
    expect(mock.remote).not.toHaveBeenCalled();
  });
  it.each([
    { id: 'ORD000000000000' },
    { external_reference: '00000000-0000-4000-8000-000000000000' },
    { country_code: 'ARG' },
    { live_mode: false },
    { currency: 'USD' },
    { user_id: '11' },
    { integration_data: { application_id: '11' } },
    { total_amount: '15.01' },
    { total_paid_amount: '14.99' },
    { status: 'processing' },
    { transactions: { payments: [payment, payment] } },
    ...[
      { paid_amount: '0.00' },
      { amount: '12.00' },
      { status: 'pending' },
      { payment_method: { id: 'visa', type: 'credit_card' } },
    ].map((p) => ({ transactions: { payments: [{ ...payment, ...p }] } })),
  ])('reject GET %o', async (patch) => {
    mock.remote.mockResolvedValue({ ...order, ...patch });
    await notify();
    expect(mock.deliver).not.toHaveBeenCalled();
  });
  it.each(['canceled', 'cancelled', 'expired', 'refunded', 'charged_back'])(
    'revoke %s and never reopen',
    async (status) => {
      mock.remote.mockResolvedValueOnce({ ...order, status });
      expect((await notify({ action: 'order.' + status })).status).toBe(200);
      expect(mock.update).toHaveBeenCalledWith({ status: 'void' });
      mock.read.mockResolvedValue({ data: { ...row, status: 'void' } });
      await notify();
      expect(mock.deliver).not.toHaveBeenCalled();
    },
  );

  it.each(['canceled', 'failed', 'order.refunded'])('retry stale GET on %s', async (action) => {
    expect((await notify({ action })).status).toBe(503);
    expect(mock.deliver).not.toHaveBeenCalled();
  });
  it('expiration with bare failed action', async () => {
    mock.remote.mockResolvedValue({ ...order, status: 'failed', status_detail: 'expired' });
    expect((await notify({ action: 'failed' })).status).toBe(200);
    expect(mock.update).toHaveBeenCalledWith({ status: 'void' });
    expect(mock.deliver).not.toHaveBeenCalled();
  });
});

describe('per-order price transition', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.update.mockReturnValue({ eq: () => ({ error: null }) });
  });
  it('creates a new R$10 order with the same idempotency reference', async () => {
    mock.remote.mockResolvedValue({ id, external_reference: ref, total_amount: '10.00' });
    expect(await createOrder(ref, row.email, 1000)).toBe(id);
    expect(mock.remote).toHaveBeenCalledWith(
      '/v1/orders',
      ref,
      expect.objectContaining({ total_amount: '10.00' }),
    );
  });
  it('settles only a R$10 provider payment bound to a R$10 ledger row', async () => {
    mock.read.mockResolvedValue({ data: { ...row, price_cents: 1000 } });
    mock.remote.mockResolvedValue({
      ...order,
      total_amount: '10.00',
      total_paid_amount: '10.00',
      transactions: { payments: [{ ...payment, amount: '10.00', paid_amount: '10.00' }] },
    });
    expect((await notify()).status).toBe(200);
    expect(mock.deliver).toHaveBeenCalledExactlyOnceWith(ref, row.identity_id, row.cnpj, id);
  });
  it('rejects R$10 payment against a legacy R$15 order', async () => {
    mock.read.mockResolvedValue({ data: row });
    mock.remote.mockResolvedValue({
      ...order,
      total_amount: '10.00',
      total_paid_amount: '10.00',
      transactions: { payments: [{ ...payment, amount: '10.00', paid_amount: '10.00' }] },
    });
    expect((await notify()).status).toBe(503);
    expect(mock.deliver).not.toHaveBeenCalled();
  });
  it('rejects a R$15 payment against a R$10 order and missing price', async () => {
    mock.remote.mockResolvedValue(order);
    for (const price of [1000, null, undefined]) {
      mock.read.mockResolvedValue({ data: { ...row, price_cents: price } });
      expect((await notify()).status).toBe(503);
    }
    expect(mock.deliver).not.toHaveBeenCalled();
  });
});

describe('unclaimed paid orders', () => {
  const pending = { ...row, identity_id: null, price_cents: 1000 };
  const remote = {
    ...order,
    total_amount: '10.00',
    total_paid_amount: '10.00',
    transactions: { payments: [{ ...payment, amount: '10.00', paid_amount: '10.00' }] },
  };
  beforeEach(() => {
    vi.resetAllMocks();
    mock.read.mockResolvedValue({ data: pending });
    mock.remote.mockResolvedValue(remote);
  });
  it('records confirmed payment without granting access or assigning identity', async () => {
    const chain = { eq: vi.fn(), is: vi.fn(), select: vi.fn(), maybeSingle: vi.fn() };
    chain.eq.mockReturnValue(chain);
    chain.is.mockReturnValue(chain);
    chain.select.mockReturnValue(chain);
    chain.maybeSingle.mockResolvedValue({ data: { id: ref }, error: null });
    mock.update.mockReturnValue(chain);
    expect((await notify()).status).toBe(200);
    expect(mock.update).toHaveBeenCalledExactlyOnceWith({ status: 'settled_unclaimed' });
    expect(chain.eq).toHaveBeenCalledWith('price_cents', 1000);
    expect(chain.eq).toHaveBeenCalledWith('status', 'pending');
    expect(chain.is).toHaveBeenCalledWith('identity_id', null);
    expect(mock.deliver).not.toHaveBeenCalled();
  });
  it('never settles based on event alone or an amount mismatch', async () => {
    mock.remote
      .mockResolvedValueOnce({
        ...remote,
        status: 'action_required',
        status_detail: 'waiting_transfer',
      })
      .mockResolvedValueOnce(order);
    expect((await notify()).status).toBe(503);
    expect((await notify()).status).toBe(503);
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.deliver).not.toHaveBeenCalled();
  });
  it('acknowledges duplicate delivery after settlement without a second update', async () => {
    mock.read.mockResolvedValue({ data: { ...pending, status: 'settled_unclaimed' } });
    expect((await notify()).status).toBe(200);
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.deliver).not.toHaveBeenCalled();
  });
});
