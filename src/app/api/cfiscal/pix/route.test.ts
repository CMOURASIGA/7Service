import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
const m = vi.hoisted(() => ({
  user: vi.fn(),
  claim: vi.fn(),
  read: vi.fn(),
  remote: vi.fn(),
  provider: vi.fn(),
  copy: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  ready: vi.fn(),
  seller: vi.fn(),
}));
vi.mock('@/lib/cfiscal/pix', () => ({
  currentCustomer: m.user,
  claimSettled: m.claim,
  mercado: m.provider,
  ledger: 'ledger',
  validCnpj: (v: string) => /^\d{14}$/.test(v),

  settings: () => ({ collector: '42', token: 'synthetic', applicationId: '55' }),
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
  readOrder: m.remote,
  copyCode: m.copy,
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
    CFISCAL_GUEST_FLOW: '',
    CFISCAL_PILOT_IDENTITY_ID: pilotId,
    CFISCAL_PILOT_CNPJ: cnpj,
  }))
    vi.stubEnv(key, value);
  m.user.mockResolvedValue({ id: pilotId, email });
  m.read.mockResolvedValue({ data: null });
  m.ready.mockResolvedValue(true);
  m.copy.mockReturnValue('synthetic');
  m.remote.mockResolvedValue({ transactions: {} });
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
  expect(m.insert).toHaveBeenCalledWith({
    email,
    cnpj,
    identity_id: pilotId,
    collector: '42',
    price_cents: 1000,
  });
  expect(m.create).toHaveBeenCalledExactlyOnceWith('local', email, 1000);
});
it('resumes only the same pending order', async () => {
  const row = { status: 'pending', cnpj, email, collector: '42', payment: 'synthetic' };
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

const image =
  'iVBORw0KGgoAAAANSUhEUgAAASIAAAEiAQMAAABncE31AAAABlBMVEX///8AAABVwtN+AAAACXBIWXMAAAPoAAAD6AG1e1JrAAABLklEQVRoge2YSw6DMAxELXGAHImr+0gcAGkqO6aB0paNzaKd2RCStxrLn0SEoiiK+h8htIrMywRo23aUVLUT6p+2CrBM8NX+gJQUOtEsGp3yX1thJaU3OiGWHRErUrjVCdj2dRyVFNKckK0yqXhXuKhfSkqynAgZ5ehF3wapNCeGvp0NkcpzAjEDATLbOGorDxOpVu8Eoij1/3kkC6lqJ9QAP3tWJo8VqVbthPhOXAAsJ5xaXkvTTCrfCUQLfk6iPhK9v/2ClGQ6ceoPLm8Nu7MhUnlOIBQpEl1h8KRQ54T2kGyDkKPn6CmpCifa9uoT46h3hVOEGqlCJxA5MfXs+PwmOpHSZCfk+PRDSuqdEFO/ANhzs98HDqlBqsqvUGRHB86VKUQKiU5QFEVRv64HCuHXAIvDBTMAAAAASUVORK5CYII=';
it.each([
  image,
  undefined,
  null,
  'https://example.invalid',
  'data:image/png;base64,' + image,
  Buffer.from('<svg onload="alert(1)"/>').toString('base64'),
  image + '!!!!',
  'A'.repeat(350000),
  image.slice(0, -8),
])('reopens only the bound order with optional raster #%#', async (raw) => {
  const actual = await vi.importActual<typeof import('@/lib/cfiscal/pix-orders')>(
    '@/lib/cfiscal/pix-orders',
  );
  m.remote.mockImplementation(actual.readOrder);
  m.copy.mockImplementation(actual.copyCode);
  const row = {
    status: 'pending',
    cnpj,
    email,
    identity_id: pilotId,
    id: '00000000-0000-4000-8000-000000000002',
    collector: '42',
    price_cents: 1500,
    payment: 'ORD0000000000001',
  };
  m.read.mockResolvedValue({ data: row });
  const waiting = { status: 'action_required', status_detail: 'waiting_transfer' };
  m.provider.mockResolvedValue({
    ...waiting,
    id: row.payment,
    external_reference: row.id,
    user_id: 42,
    integration_data: { application_id: 55 },
    country_code: 'BRA',
    currency_id: 'BRL',
    live_mode: true,
    type: 'online',
    processing_mode: 'automatic',
    total_amount: '15.00',
    transactions: {
      payments: [
        {
          ...waiting,
          id: 'PAY1',
          amount: '15.00',
          payment_method: {
            id: 'pix',
            type: 'bank_transfer',
            qr_code: 'synthetic',
            qr_code_base64: raw,
          },
        },
      ],
    },
  });
  const result = await send({ action: 'check', check: true });
  expect(result).toEqual({
    status: 'pending',
    pix: 'synthetic',
    ...(raw === image ? { qr: 'data:image/png;base64,' + image } : {}),
  });
  expect(m.provider).toHaveBeenCalledExactlyOnceWith('/v1/orders/' + row.payment);
  expect(m.create).not.toHaveBeenCalled();
  expect(m.update).not.toHaveBeenCalled();
  expect(m.insert).not.toHaveBeenCalled();
  expect(m.seller).toHaveBeenCalledExactlyOnceWith(
    'https://api.mercadolibre.com/users/me',
    expect.objectContaining({ method: 'GET' }),
  );
});
it('hides both codes after confirmation, binding mismatch or failed GET', async () => {
  const row = {
    status: 'pending',
    cnpj,
    email,
    identity_id: pilotId,
    id: 'local',
    collector: '42',
    payment: 'existing',
  };
  const check = { action: 'check', check: true };
  m.read
    .mockResolvedValueOnce({ data: { ...row, status: 'paid' } })
    .mockResolvedValueOnce({ data: { ...row, cnpj: '1'.repeat(14) } })
    .mockResolvedValueOnce({ data: row });
  expect(await send(check)).toEqual({ status: 'ready' });
  expect(await send(check)).toEqual({ status: 'unavailable' });
  expect(m.remote).not.toHaveBeenCalled();
  m.remote.mockRejectedValueOnce(Error('mismatch'));
  expect(await send(check)).toEqual({ status: 'unavailable' });
  expect(m.create).not.toHaveBeenCalled();
  expect(m.update).not.toHaveBeenCalled();
  expect(m.insert).not.toHaveBeenCalled();
});

it('requires an active session and the same paid pair for area access', async () => {
  const area = { action: 'area', check: true, cnpj };
  m.user.mockResolvedValueOnce(null);
  expect((await request(area)).status).toBe(401);
  const paid = { identity_id: pilotId, cnpj, status: 'paid' };
  for (const data of [
    null,
    { ...paid, status: 'pending' },
    { ...paid, identity_id: 'other' },
    { ...paid, cnpj: '1'.repeat(14) },
  ]) {
    m.read.mockResolvedValueOnce({ data });
    expect((await request(area)).status).toBe(403);
  }
  vi.stubEnv('CFISCAL_PIX_SALES', 'disabled');
  m.read.mockResolvedValueOnce({ data: paid });
  expect(await send(area)).toEqual({ status: 'ready', cnpj });
  for (const spy of [m.create, m.insert, m.update, m.seller, m.remote])
    expect(spy).not.toHaveBeenCalled();
});

it('claims a settled order only after the verified identity matches the email and CNPJ lookup', async () => {
  m.read
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { id: 'settled', status: 'settled_unclaimed' } });
  m.claim.mockResolvedValueOnce(true);
  expect(await send({ action: 'check', check: true })).toEqual({ status: 'ready' });
  expect(m.claim).toHaveBeenCalledExactlyOnceWith('settled');
  expect(m.create).not.toHaveBeenCalled();
  expect(m.insert).not.toHaveBeenCalled();
});
it('does not issue a second order for an unclaimed pending payment', async () => {
  m.read
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { id: 'pending', status: 'pending' } });
  expect(await send()).toEqual({ status: 'pending' });
  expect(m.claim).not.toHaveBeenCalled();
  expect(m.create).not.toHaveBeenCalled();
  expect(m.insert).not.toHaveBeenCalled();
});
it('fails closed when a settled order cannot be claimed', async () => {
  m.read
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { id: 'settled', status: 'settled_unclaimed' } });
  m.claim.mockResolvedValueOnce(false);
  expect((await request({ action: 'check' })).status).toBe(503);
  expect(m.create).not.toHaveBeenCalled();
});
