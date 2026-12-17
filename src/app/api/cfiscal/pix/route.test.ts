import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
const m = vi.hoisted(() => ({
  user: vi.fn(),
  read: vi.fn(),
  insert: vi.fn(),
  create: vi.fn(),
  ready: vi.fn(),
  seller: vi.fn(),
}));
vi.mock('@/lib/cfiscal/pix', () => ({
  currentCustomer: m.user,
  ledger: 'ledger',
  validCnpj: (v: string) => /^\d{14}$/.test(v),
  mercado: m.seller,
  settings: () => ({ collector: '42' }),
  database: () => ({
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      neq() {
        return this;
      },
      is() {
        return this;
      },
      update() {
        return this;
      },
      maybeSingle: m.read,
      insert(row: object) {
        m.insert(row);
        return this;
      },
      single: () => ({ data: { ...m.insert.mock.calls[0][0], id: 'local' } }),
    }),
  }),
}));
vi.mock('@/lib/cfiscal/pix-orders', () => ({
  createOrder: m.create,
  readOrder: vi.fn(),
  copyCode: () => 'synthetic',
}));
vi.mock('@/lib/cfiscal/rtc-ready', () => ({ rtcReady: m.ready }));
const origin = 'https://pilot.invalid',
  email = 'pilot@example.invalid',
  cnpj = '0'.repeat(14);
async function send(fields: object = {}) {
  return (
    await POST(
      new Request(origin, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'buy', check: false, email, cnpj, ...fields }),
      }),
    )
  ).json();
}
beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries({
    VERCEL_ENV: 'production',
    CFISCAL_ORIGIN: origin,
    CFISCAL_PIX_SALES: 'pilot',
    CFISCAL_PILOT_IDENTITY_ID: 'pilot',
    CFISCAL_PILOT_CNPJ: cnpj,
  }))
    vi.stubEnv(key, value);
  m.user.mockResolvedValue({ id: 'pilot', email });
  m.read.mockResolvedValue({ data: null });
  m.ready.mockResolvedValue(true);
  m.seller.mockResolvedValue({ id: '42', site_id: 'MLB' });
  m.create.mockResolvedValue('synthetic');
});
afterEach(() => {
  vi.unstubAllEnvs();
});
it('blocks self-reported email and another session', async () => {
  m.user.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'other', email });
  expect((await send()).status).toBe('login');
  expect((await send()).status).toBe('inactive');
  expect((await send({ email: 'other@example.invalid' })).status).toBe('account');
  expect((await send({ cnpj: '1'.repeat(14) })).status).toBe('inactive');
  expect(m.seller).not.toHaveBeenCalled();
  expect(m.create).not.toHaveBeenCalled();
});
it.each(['disabled', 'enabled', ''])('keeps rights without sales in %s', async (mode) => {
  vi.stubEnv('CFISCAL_PIX_SALES', mode);
  expect((await send()).status).toBe('inactive');
  m.read.mockResolvedValue({ data: { status: 'paid' } });
  expect((await send()).status).toBe('ready');
  expect(m.create).not.toHaveBeenCalled();
});
it('requires readiness and explicit purchase before binding', async () => {
  expect((await send({ action: 'check' })).status).toBe('eligible');
  m.ready.mockResolvedValueOnce(false);
  expect((await send()).status).toBe('warming');
  expect(m.insert).not.toHaveBeenCalled();
  expect((await send()).pix).toBe('synthetic');
  expect(m.insert).toHaveBeenCalledWith({ email, cnpj, identity_id: 'pilot', collector: '42' });
  expect(m.create).toHaveBeenCalledExactlyOnceWith('local', email);
});
it('resumes only the same pending order', async () => {
  const row = { status: 'pending', email, collector: '42', payment: 'synthetic' };
  m.read
    .mockResolvedValueOnce({ data: row })
    .mockResolvedValueOnce({ data: { ...row, identity_id: 'pilot' } });
  expect((await send()).status).toBe('account');
  expect((await send()).pix).toBe('synthetic');
  expect(m.create).not.toHaveBeenCalled();
});
