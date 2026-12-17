import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
const m = vi.hoisted(() => ({
  user: vi.fn(),
  app: vi.fn(),
  read: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  ready: vi.fn(),
  seller: vi.fn(),
}));
vi.mock('@/lib/cfiscal/pix', () => ({
  currentCustomer: m.user,
  ledger: 'ledger',
  validCnpj: (v: string) => /^\d{14}$/.test(v),

  settings: () => ({ collector: '42', token: 'synthetic', applicationId: m.app() }),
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
        m.update();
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
const pilotId = '00000000-0000-4000-8000-000000000001';
const origin = 'https://pilot.invalid',
  email = 'pilot@example.invalid',
  cnpj = '0'.repeat(14);
async function send(fields: object = {}) {
  return (await request(fields)).json();
}
async function request(fields: object = {}) {
  return await POST(
    new Request(origin, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'buy', check: false, email, cnpj, ...fields }),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries({
    VERCEL_ENV: 'production',
    CFISCAL_ORIGIN: origin,
    CFISCAL_PIX_SALES: 'pilot',
    CFISCAL_PILOT_IDENTITY_ID: pilotId,
    CFISCAL_PILOT_CNPJ: cnpj,
  }))
    vi.stubEnv(key, value);
  m.app.mockReturnValue('11');
  m.user.mockResolvedValue({ id: pilotId, email, sessionEmail: email });
  m.read.mockResolvedValue({ data: null });
  m.ready.mockResolvedValue(true);
  vi.stubGlobal('fetch', m.seller);
  m.seller.mockImplementation(() => Response.json({ id: 42, site_id: 'MLB' }));
  m.create.mockResolvedValue('synthetic');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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
it.each(['disabled', 'enabled'])('keeps rights without sales in %s', async (mode) => {
  vi.stubEnv('CFISCAL_PIX_SALES', mode);
  expect((await send()).status).toBe('closed');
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
  expect(m.insert).toHaveBeenCalledWith({ email, cnpj, identity_id: pilotId, collector: '42' });
  expect(m.create).toHaveBeenCalledExactlyOnceWith('local', email);
});
it('resumes only the same pending order', async () => {
  const row = { status: 'pending', email, collector: '42', payment: 'synthetic' };
  m.read
    .mockResolvedValueOnce({ data: row })
    .mockResolvedValueOnce({ data: { ...row, identity_id: pilotId } });
  expect((await send()).status).toBe('account');
  expect((await send()).pix).toBe('synthetic');
  expect(m.create).not.toHaveBeenCalled();
});

it('distinguishes pilot denial from a service failure before purchase', async () => {
  m.user.mockResolvedValueOnce({ id: 'other', email });
  const denied = await request();
  expect(denied.status).toBe(403);
  expect((await denied.json()).status).toBe('inactive');
  m.read.mockResolvedValueOnce({ error: true });
  const failed = await request();
  expect(failed.status).toBe(503);
  expect((await failed.json()).status).toBe('unavailable');
  m.ready.mockRejectedValueOnce(Error('rtc'));
  expect((await send()).status).toBe('unavailable');
  expect(m.create).not.toHaveBeenCalled();
  expect(m.insert).not.toHaveBeenCalled();
});
it('wakes without reserving an order and checks again before buy', async () => {
  expect(await send({ action: 'wake' })).toEqual({ ready: true, status: 'ready' });
  m.ready.mockResolvedValueOnce(false);
  expect((await send()).status).toBe('warming');
  expect(m.create).not.toHaveBeenCalled();
});

it('logs only static failure categories and never relaxes the exact pair', async () => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const [key, value, reason] of [
      ['CFISCAL_PIX_SALES', '', 'mode_missing'],
      ['CFISCAL_PIX_SALES', 'pilot ', 'mode_invalid'],
      ['CFISCAL_PILOT_IDENTITY_ID', '', 'pilot_missing'],
      ['CFISCAL_PILOT_IDENTITY_ID', pilotId + ' ', 'pilot_identity_invalid'],
      ['CFISCAL_PILOT_CNPJ', cnpj + ' ', 'pilot_company_invalid'],
    ]) {
      const previous = process.env[key];
      vi.stubEnv(key, value);
      expect((await request()).status).toBe(503);
      expect(log).toHaveBeenCalledExactlyOnceWith('cfiscal.pix.' + reason);
      log.mockClear();
      vi.stubEnv(key, previous);
    }
    m.read.mockRejectedValueOnce(Error('private'));
    expect((await request()).status).toBe(503);
    expect(log).toHaveBeenCalledExactlyOnceWith('cfiscal.pix.ledger_read');
    log.mockClear();
    expect((await request({ cnpj: '1'.repeat(14) })).status).toBe(403);
    expect(log).toHaveBeenCalledExactlyOnceWith('cfiscal.pix.pilot_mismatch');
    expect(m.create).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

it('preflights with one fixed GET only, then rechecks on purchase', async () => {
  const check = await send({ action: 'check', check: true });
  expect(check).toEqual({ status: 'eligible' });
  expect(m.seller).toHaveBeenCalledExactlyOnceWith('https://api.mercadolibre.com/users/me', {
    method: 'GET',
    headers: { Authorization: 'Bearer synthetic' },
    cache: 'no-store',
    redirect: 'error',
    signal: expect.any(AbortSignal),
  });
  expect(m.insert).not.toHaveBeenCalled();
  expect(m.update).not.toHaveBeenCalled();
  expect(m.create).not.toHaveBeenCalled();
  m.seller.mockResolvedValueOnce(Response.json({ id: 43, site_id: 'MLB' }));
  expect(await send()).toEqual({ status: 'not_created' });
  expect(m.seller).toHaveBeenCalledTimes(2);
  expect(m.insert).not.toHaveBeenCalled();
  expect(m.create).not.toHaveBeenCalled();
});
it.each([
  [401, {}, 'seller_auth_denied'],
  [403, {}, 'seller_auth_denied'],
  [429, {}, 'seller_rate_limited'],
  [503, {}, 'seller_provider_unavailable'],
  [200, { id: 43, site_id: 'MLB' }, 'seller_mismatch_id'],
  [200, { id: '42', site_id: 'MLA' }, 'seller_mismatch_site'],
  [200, { id: [42], site_id: 'MLB' }, 'seller_response'],
  [200, {}, 'seller_response'],
  [302, {}, 'seller_response'],
] as const)('fails closed for %s %j', async (status, body, reason) => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    m.seller.mockImplementation(() => Response.json(body, { status }));
    for (const action of ['check', 'buy']) {
      const response = await request({ action, check: action === 'check' });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ status: 'not_created' });
      expect(log).toHaveBeenCalledExactlyOnceWith('cfiscal.pix.' + reason);
      log.mockClear();
    }
    expect(m.insert).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
it('never declares no charge for a previously reserved order', async () => {
  m.read.mockResolvedValue({
    data: { email, identity_id: pilotId, collector: '42', payment: 'synthetic' },
  });
  m.seller.mockRejectedValue(Error('private'));
  expect(await send({ action: 'check' })).toEqual({ status: 'unavailable' });
  expect(m.create).not.toHaveBeenCalled();
});

it('temporary diagnostic logs only verified ID on explicit check, never on buy or login', async () => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    m.app.mockReturnValue('42');
    m.seller.mockImplementation(() =>
      Response.json({ id: 73, email, site_id: 'MLB', private: 'secret' }),
    );
    for (const fields of [
      {},
      { action: 'login', check: true },
      { action: 'check', check: false },
    ]) {
      expect(await send(fields)).toEqual({ status: 'unavailable' });
    }
    expect(m.seller).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    const res = await request({ action: 'check', check: true });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'unavailable' });
    expect(log).toHaveBeenCalledExactlyOnceWith('cfiscal.pix.diagnostic_verified_seller', '73');
    expect(m.seller).toHaveBeenCalledExactlyOnceWith(
      'https://api.mercadolibre.com/users/me',
      expect.objectContaining({ method: 'GET', redirect: 'error', cache: 'no-store' }),
    );
    expect(m.create).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
it('withholds ID on failed gates and never allows the application ID as a receiver', async () => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const check = { action: 'check', check: true };
    const seller = { id: 73, email, site_id: 'MLB' };
    m.seller.mockResolvedValueOnce(Response.json(seller));
    await send(check);
    expect(log.mock.calls).toEqual([['cfiscal.pix.seller_mismatch_id']]);
    log.mockClear();
    m.app.mockReturnValue('42');
    for (const change of [
      { email: email.toUpperCase() },
      { email: undefined },
      { site_id: 'MLA' },
      { id: 42 },
      { id: '073' },
      { id: 0 },
      { id: Number.MAX_SAFE_INTEGER + 1 },
      { id: '99999999999999999999' },
    ]) {
      m.seller.mockResolvedValueOnce(Response.json({ ...seller, ...change }));
      expect(await send(check)).toEqual({ status: 'unavailable' });
    }
    m.seller.mockClear();
    m.user
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'other', email, sessionEmail: email });
    await send(check);
    await send(check);
    await send({ ...check, cnpj: '1'.repeat(14) });
    expect(m.seller).not.toHaveBeenCalled();
    expect(
      log.mock.calls.every((args) => args.length === 1 && args[0] === 'cfiscal.pix.pilot_mismatch'),
    ).toBe(true);
    expect(m.create).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
