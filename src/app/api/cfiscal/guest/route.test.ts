import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
const m = vi.hoisted(() => ({
  release: vi.fn(),
  reserve: vi.fn(),
  read: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  remote: vi.fn(),
  copy: vi.fn(),
  ready: vi.fn(),
  seller: vi.fn(),
}));
vi.mock('@/lib/cfiscal/guest-gate', () => ({ guestSalesReleased: m.release }));
vi.mock('@/lib/cfiscal/pix', () => ({
  ledger: 'ledger',
  validCnpj: (v: string) => /^\d{14}$/.test(v),
  settings: () => ({ collector: '42', token: 'synthetic' }),
  database: () => ({
    rpc: m.reserve,
    from: (table: string) => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      is() {
        return this;
      },
      update(row: object) {
        m.update(row);
        return this;
      },
      maybeSingle() {
        return m.read(table);
      },
    }),
  }),
}));
vi.mock('@/lib/cfiscal/pix-orders', () => ({
  createOrder: m.create,
  readOrder: m.remote,
  copyCode: m.copy,
  decision: () => 'pending',
}));
vi.mock('@/lib/cfiscal/rtc-ready', () => ({ rtcReady: m.ready }));
vi.mock('@/lib/cfiscal/seller', () => ({ verifySeller: m.seller }));
const origin = 'https://example.invalid';
const fields = {
  firstName: 'Cliente',
  lastName: 'Teste',
  email: 'client@example.invalid',
  cnpj: '12345678000199',
};
const send = (input: object, token = '') =>
  POST(
    new Request(origin, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...(token ? { cookie: token } : {}) },
      body: JSON.stringify(input),
    }),
  );
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('CFISCAL_ORIGIN', origin);
  vi.stubEnv('CFISCAL_PIX_SALES', 'enabled');
  m.release.mockReturnValue(true);
  m.reserve.mockImplementation((fn: string) => ({
    data: fn === 'cfiscal_guest_provider_attempt' ? true : 'local-order',
  }));
  m.ready.mockResolvedValue(true);
  m.seller.mockResolvedValue(null);
  m.create.mockResolvedValue('ORDSYNTHETIC');
  m.remote.mockResolvedValue({ transactions: { payments: [] } });
  m.copy.mockReturnValue('fake-pix');
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? { data: { order_id: 'local-order' } }
      : {
          data: {
            id: 'local-order',
            email: fields.email,
            identity_id: null,
            status: 'pending',
            price_cents: 1000,
            payment: null,
            collector: '42',
          },
        },
  );
});
afterEach(() => vi.unstubAllEnvs());
it('keeps public purchases closed by default and does no work', async () => {
  m.release.mockReturnValue(false);
  expect((await send({ action: 'start', ...fields })).status).toBe(403);
  expect(m.reserve).not.toHaveBeenCalled();
  expect(m.create).not.toHaveBeenCalled();
});
it('validates registration, reserves only, and returns a secure opaque cookie', async () => {
  expect((await send({ action: 'start', ...fields, email: 'bad' })).status).toBe(400);
  const response = await send({ action: 'start', ...fields });
  expect((await response.json()).status).toBe('reserved');
  const cookie = response.headers.get('set-cookie') || '';
  expect(cookie).toMatch(/^__Host-cfiscal-guest=[A-Za-z0-9_-]{43}/);
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('Secure');
  expect(cookie).toContain('SameSite=strict');
  expect(m.reserve).toHaveBeenCalledOnce();
  const args = m.reserve.mock.calls[0][1];
  expect(args.p_token_hash).toMatch(/^[a-f0-9]{64}$/);
  expect(cookie).not.toContain(args.p_token_hash);
  expect(m.create).not.toHaveBeenCalled();
  expect((await send({ action: 'start', ...fields }, cookie.split(';')[0])).status).toBe(409);
});
it('requires the opaque checkout, ready engine and matching seller before creating an order', async () => {
  expect((await send({ action: 'buy', motor: 'simples' })).status).toBe(403);
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  m.ready.mockResolvedValueOnce(false);
  expect((await send({ action: 'buy', motor: 'simples' }, token)).status).toBe(503);
  m.seller.mockResolvedValueOnce('seller_mismatch_id');
  expect((await send({ action: 'buy', motor: 'simples' }, token)).status).toBe(503);
  expect(m.create).not.toHaveBeenCalled();
});
it('reuses an existing order without creating another and exposes no entitlement for settlement', async () => {
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? { data: { order_id: 'local-order' } }
      : {
          data: {
            id: 'local-order',
            email: fields.email,
            identity_id: null,
            status: 'pending',
            price_cents: 1000,
            payment: 'ORDSYNTHETIC',
            collector: '42',
          },
        },
  );
  expect((await (await send({ action: 'buy', motor: 'simples' }, token)).json()).pix).toBe(
    'fake-pix',
  );
  expect(m.create).not.toHaveBeenCalled();
  expect(m.remote).toHaveBeenCalledWith('ORDSYNTHETIC', 'local-order', 1000);
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? { data: { order_id: 'local-order' } }
      : {
          data: {
            id: 'local-order',
            identity_id: null,
            status: 'settled_unclaimed',
            price_cents: 1000,
            collector: '42',
          },
        },
  );
  expect(await (await send({ action: 'status' }, token)).json()).toEqual({ status: 'settled' });
});
it('creates one provider order only after the private reservation, then binds its reference', async () => {
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  let reads = 0;
  m.read.mockImplementation((table: string) => {
    if (table === 'cfiscal_guest_orders') return { data: { order_id: 'local-order' } };
    if (reads++ === 0)
      return {
        data: {
          id: 'local-order',
          email: fields.email,
          identity_id: null,
          status: 'pending',
          price_cents: 1000,
          payment: null,
          collector: '42',
        },
      };
    return { data: { payment: 'ORDSYNTHETIC' } };
  });
  expect((await (await send({ action: 'buy', motor: 'regular' }, token)).json()).pix).toBe(
    'fake-pix',
  );
  expect(m.create).toHaveBeenCalledExactlyOnceWith('local-order', fields.email, 1000);
  expect(m.update).toHaveBeenCalledWith({ payment: 'ORDSYNTHETIC' });
  expect(m.remote).toHaveBeenCalledWith('ORDSYNTHETIC', 'local-order', 1000);
});
it('does not call provider when the durable rate limit rejects the attempt', async () => {
  m.reserve.mockImplementation((fn: string) => ({
    data: fn === 'cfiscal_guest_provider_attempt' ? false : 'local-order',
  }));
  const response = await send(
    { action: 'buy', motor: 'regular' },
    '__Host-cfiscal-guest=' + 'A'.repeat(43),
  );
  expect(response.status).toBe(429);
  expect(m.create).not.toHaveBeenCalled();
  expect(m.seller).not.toHaveBeenCalled();
});
