import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';
const m = vi.hoisted(() => ({
  released: vi.fn(),
  customer: vi.fn(),
  read: vi.fn(),
  eq: vi.fn(),
  claim: vi.fn(),
}));
vi.mock('@/lib/cfiscal/guest-gate', () => ({ guestSalesReleased: m.released }));
vi.mock('@/lib/cfiscal/pix', () => ({
  currentCustomer: m.customer,
  claimSettled: m.claim,
  ledger: 'ledger',
  database: () => ({
    from: () => ({
      select() {
        return this;
      },
      eq(k: string, v: unknown) {
        m.eq(k, v);
        return this;
      },
      is() {
        return this;
      },
      order() {
        return this;
      },
      limit() {
        return this;
      },
      maybeSingle: m.read,
    }),
  }),
}));
const request = () =>
  new Request('https://example.invalid/api/cfiscal/first-access', {
    method: 'POST',
    headers: { origin: 'https://example.invalid' },
  });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('CFISCAL_ORIGIN', 'https://example.invalid');
  vi.stubEnv('CFISCAL_PIX_SALES', 'enabled');
  m.released.mockReturnValue(true);
  m.customer.mockResolvedValue({ id: 'user-one', email: 'buyer@example.invalid' });
  m.claim.mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());
it('requires a verified active identity and a paid guest order', async () => {
  m.customer.mockResolvedValueOnce(null);
  expect((await POST(request())).status).toBe(401);
  m.read.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: null });
  expect((await POST(request())).status).toBe(404);
  expect(m.claim).not.toHaveBeenCalled();
});
it('claims only the authenticated mailbox and preserves the selected regime', async () => {
  m.read
    .mockResolvedValueOnce({ data: { id: 'order', cnpj: '11222333000181' } })
    .mockResolvedValueOnce({ data: { motor: 'simples' } });
  expect(await (await POST(request())).json()).toEqual({
    cnpj: '11222333000181',
    motor: 'simples',
  });
  expect(m.eq).toHaveBeenCalledWith('email', 'buyer@example.invalid');
  expect(m.claim).toHaveBeenCalledExactlyOnceWith('order');
});
it('reopens an already claimed guest license without claiming or charging again', async () => {
  m.read
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { id: 'order', cnpj: '11222333000181' } })
    .mockResolvedValueOnce({ data: { motor: 'regular' } });
  expect(await (await POST(request())).json()).toEqual({
    cnpj: '11222333000181',
    motor: 'regular',
  });
  expect(m.eq).toHaveBeenCalledWith('identity_id', 'user-one');
  expect(m.claim).not.toHaveBeenCalled();
});
it('does not provide a right if claim fails or the paid record is not a guest purchase', async () => {
  m.read
    .mockResolvedValueOnce({ data: { id: 'order', cnpj: '11222333000181' } })
    .mockResolvedValueOnce({ data: { motor: 'simples' } });
  m.claim.mockResolvedValueOnce(false);
  expect((await POST(request())).status).toBe(403);
  m.read
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { id: 'old', cnpj: '11222333000181' } })
    .mockResolvedValueOnce({ data: null });
  expect((await POST(request())).status).toBe(404);
});
it('delivers a previously settled purchase when new sales are disabled', async () => {
  vi.stubEnv('CFISCAL_PIX_SALES', 'disabled');
  m.read
    .mockResolvedValueOnce({ data: { id: 'order', cnpj: '11222333000181' } })
    .mockResolvedValueOnce({ data: { motor: 'simples' } });
  expect(await (await POST(request())).json()).toEqual({
    cnpj: '11222333000181',
    motor: 'simples',
  });
  expect(m.claim).toHaveBeenCalledOnce();
});
