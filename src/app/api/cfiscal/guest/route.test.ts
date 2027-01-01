import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
const m = vi.hoisted(() => ({
  release: vi.fn(),
  reserve: vi.fn(),
  read: vi.fn(),
  gt: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  remote: vi.fn(),
  search: vi.fn(),
  copy: vi.fn(),
  ready: vi.fn(),
  seller: vi.fn(),
  invite: vi.fn(),
  authRpc: vi.fn(),
  otp: vi.fn(),
  getUser: vi.fn(),
  inviteGuest: vi.fn(),
}));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (callback: () => unknown) => callback(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    rpc: m.authRpc,
    auth: { signInWithOtp: m.otp, getUser: m.getUser },
  }),
}));
vi.mock('@/lib/cfiscal/guest-gate', () => ({ guestSalesReleased: m.release }));
vi.mock('@/lib/cfiscal/pix', () => ({
  ledger: 'ledger',
  validCnpj: (v: string) => /^\d{14}$/.test(v),
  settings: () => ({ collector: '42', token: 'synthetic', origin: 'https://example.invalid' }),
  database: () => ({
    rpc: m.reserve,
    auth: { admin: { inviteUserByEmail: m.invite } },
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
      gt(key: string, value: unknown) {
        m.gt(key, value);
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
  findExistingOrder: m.search,
  copyCode: m.copy,
  decision: () => 'pending',
}));
vi.mock('@/lib/cfiscal/rtc-ready', () => ({ rtcReady: m.ready }));
vi.mock('@/lib/cfiscal/guest-invite', () => ({ maybeInviteGuest: m.inviteGuest }));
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
    data: [
      'cfiscal_guest_provider_attempt',
      'cfiscal_guest_bind_recovered',
      'cfiscal_guest_delivery_possible',
    ].includes(fn)
      ? true
      : fn === 'cfiscal_begin_guest_invite'
        ? null
        : 'local-order',
  }));
  m.authRpc.mockResolvedValue({ data: true });
  m.getUser.mockResolvedValue({
    data: {
      user: {
        id: '00000000-0000-4000-8000-000000000001',
        email: fields.email,
        email_confirmed_at: '2027-01-01',
      },
    },
  });
  m.otp.mockResolvedValue({});
  m.invite.mockResolvedValue({});
  m.ready.mockResolvedValue(true);
  m.seller.mockResolvedValue(null);
  m.create.mockResolvedValue('ORDSYNTHETIC');
  m.remote.mockResolvedValue({ transactions: { payments: [] } });
  m.copy.mockReturnValue('fake-pix');
  m.search.mockResolvedValue(null);
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? { data: { order_id: 'local-order', provider_attempts: 0 } }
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
      ? { data: { order_id: 'local-order', provider_attempts: 0 } }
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
      ? { data: { order_id: 'local-order', provider_attempts: 0 } }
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
    if (table === 'cfiscal_guest_orders')
      return { data: { order_id: 'local-order', provider_attempts: 0 } };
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
    data: fn === 'cfiscal_guest_provider_attempt' ? false : true,
  }));
  const response = await send(
    { action: 'buy', motor: 'regular' },
    '__Host-cfiscal-guest=' + 'A'.repeat(43),
  );
  expect(response.status).toBe(429);
  expect(m.create).not.toHaveBeenCalled();
});

it('recovers only through the verified session RPC and rotates the private token', async () => {
  m.authRpc.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ data: true });
  expect((await send({ action: 'recover', cnpj: fields.cnpj })).status).toBe(403);
  const recovered = await send({ action: 'recover', cnpj: fields.cnpj });
  expect((await recovered.json()).status).toBe('recovered');
  expect(recovered.headers.get('set-cookie')).toMatch(/^__Host-cfiscal-guest=/);
});
it('sends an invitation only after the database admits a settled order and hides account state', async () => {
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? { data: { order_id: 'local-order', provider_attempts: 0 } }
      : {
          data: {
            id: 'local-order',
            identity_id: null,
            status: 'settled_unclaimed',
            payment: 'ORDSYNTHETIC',
            price_cents: 1000,
            collector: '42',
          },
        },
  );
  m.reserve.mockImplementation((fn: string) => ({
    data: fn === 'cfiscal_begin_guest_invite' ? fields.email : true,
  }));
  const response = await send({ action: 'status' }, token);
  expect(await response.json()).toEqual({ status: 'settled' });
  expect(m.inviteGuest).toHaveBeenCalledExactlyOnceWith('local-order', false);
});

it('gives the same response whether recovery email is eligible or not and limits mail through SQL', async () => {
  m.reserve
    .mockImplementationOnce(() => ({ data: false }))
    .mockImplementationOnce(() => ({ data: true }));
  const fields = {
    action: 'recovery_email',
    email: 'owner@example.invalid',
    cnpj: '12345678000199',
  };
  expect(await (await send(fields)).json()).toEqual({ status: 'recovery_requested' });
  expect(m.otp).not.toHaveBeenCalled();
  expect(await (await send(fields)).json()).toEqual({ status: 'recovery_requested' });
  expect(m.otp).toHaveBeenCalledOnce();
});

it('requires the checkout token to be unexpired on the server', async () => {
  m.read.mockResolvedValueOnce({ data: null });
  const response = await send({ action: 'status' }, '__Host-cfiscal-guest=' + 'A'.repeat(43));
  expect(response.status).toBe(403);
  expect(m.gt).toHaveBeenCalledWith('token_expires_at', expect.any(String));
  expect(m.create).not.toHaveBeenCalled();
});
it('when sales are disabled, blocks reservation and creation while preserving existing payment and recovery', async () => {
  vi.stubEnv('CFISCAL_PIX_SALES', 'disabled');
  expect((await send({ action: 'start', ...fields })).status).toBe(403);
  expect(m.reserve).not.toHaveBeenCalled();
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  expect((await send({ action: 'buy', motor: 'regular' }, token)).status).toBe(403);
  expect(m.create).not.toHaveBeenCalled();
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? { data: { order_id: 'local-order', provider_attempts: 0 } }
      : {
          data: {
            id: 'local-order',
            identity_id: null,
            status: 'pending',
            price_cents: 1000,
            payment: 'ORDSYNTHETIC',
            collector: '42',
          },
        },
  );
  expect((await (await send({ action: 'status' }, token)).json()).pix).toBe('fake-pix');
  expect(m.create).not.toHaveBeenCalled();
  expect((await (await send({ action: 'recover', cnpj: fields.cnpj })).json()).status).toBe(
    'recovered',
  );
});

it('holds a previously attempted unbound order for review without requesting payment', async () => {
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? {
          data: {
            order_id: 'local-order',
            provider_attempts: 3,
            created_at: '2027-01-01T00:00:00Z',
          },
        }
      : {
          data: {
            id: 'local-order',
            identity_id: null,
            status: 'pending',
            price_cents: 1000,
            payment: null,
            collector: '42',
          },
        },
  );
  for (const action of ['status', 'buy']) {
    const response = await send({ action, motor: 'simples' }, token);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ status: 'review' });
  }
  expect(m.create).not.toHaveBeenCalled();
  expect(m.seller).not.toHaveBeenCalled();
});
it('does not count motor warming as a provider attempt', async () => {
  m.ready.mockResolvedValue(false);
  const response = await send(
    { action: 'buy', motor: 'simples' },
    '__Host-cfiscal-guest=' + 'A'.repeat(43),
  );
  expect(await response.json()).toEqual({ status: 'warming' });
  expect(m.reserve).not.toHaveBeenCalledWith('cfiscal_guest_provider_attempt', expect.anything());
  expect(m.create).not.toHaveBeenCalled();
});

it('recovers a matched existing order with the private checkout and never creates another', async () => {
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? {
          data: {
            order_id: 'local-order',
            provider_attempts: 3,
            created_at: '2027-01-01T00:00:00Z',
          },
        }
      : {
          data: {
            id: 'local-order',
            identity_id: null,
            status: 'pending',
            price_cents: 1000,
            payment: null,
            collector: '42',
          },
        },
  );
  m.search.mockResolvedValue({ id: 'ORDSYNTHETIC', transactions: { payments: [] } });
  const response = await send({ action: 'status' }, token);
  expect((await response.json()).status).toBe('pending');
  expect(m.reserve).toHaveBeenCalledWith(
    'cfiscal_guest_bind_recovered',
    expect.objectContaining({ p_paid: false }),
  );
  expect(m.create).not.toHaveBeenCalled();
});
it('does not count failed seller verification as a provider attempt', async () => {
  m.seller.mockResolvedValue('mismatch');
  const response = await send(
    { action: 'buy', motor: 'simples' },
    '__Host-cfiscal-guest=' + 'A'.repeat(43),
  );
  expect((await response.json()).status).toBe('not_created');
  expect(m.reserve).not.toHaveBeenCalledWith('cfiscal_guest_provider_attempt', expect.anything());
  expect(m.create).not.toHaveBeenCalled();
});

it('does not create payment when delivery cannot currently be assured', async () => {
  m.reserve.mockImplementation((fn: string) => ({
    data: fn === 'cfiscal_guest_delivery_possible' ? false : true,
  }));
  const response = await send(
    { action: 'buy', motor: 'simples' },
    '__Host-cfiscal-guest=' + 'A'.repeat(43),
  );
  expect(await response.json()).toEqual({ status: 'not_created' });
  expect(m.ready).not.toHaveBeenCalled();
  expect(m.seller).not.toHaveBeenCalled();
  expect(m.create).not.toHaveBeenCalled();
});

it('requires verified ownership before checking delivery eligibility or creating a Pix', async () => {
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  for (const user of [
    null,
    { email: 'other@example.invalid', email_confirmed_at: '2027-01-01' },
    { email: fields.email, email_confirmed_at: null },
  ]) {
    m.getUser.mockResolvedValueOnce({ data: { user } });
    const response = await send({ action: 'buy', motor: 'simples' }, token);
    expect(await response.json()).toEqual({ status: 'verify_email' });
  }
  expect(m.reserve).not.toHaveBeenCalledWith('cfiscal_guest_delivery_possible', expect.anything());
  expect(m.create).not.toHaveBeenCalled();
});
it('sends only the mailbox attached to the cookie, returning the same result when limited', async () => {
  const token = '__Host-cfiscal-guest=' + 'A'.repeat(43);
  m.read.mockImplementation((table: string) =>
    table === 'cfiscal_guest_orders'
      ? { data: { order_id: 'local-order', provider_attempts: 0 } }
      : {
          data: {
            id: 'local-order',
            email: fields.email,
            cnpj: fields.cnpj,
            identity_id: null,
            status: 'pending',
            price_cents: 1000,
            payment: null,
            collector: '42',
          },
        },
  );
  m.reserve
    .mockImplementationOnce(() => ({ data: true }))
    .mockImplementationOnce(() => ({ data: false }));
  expect(
    await (await send({ action: 'verify_email', email: 'other@example.invalid' }, token)).json(),
  ).toEqual({ status: 'verification_requested' });
  expect(m.otp).toHaveBeenCalledOnce();
  expect(m.otp.mock.calls[0][0].email).toBe(fields.email);
  expect(await (await send({ action: 'verify_email' }, token)).json()).toEqual({
    status: 'verification_requested',
  });
  expect(m.otp).toHaveBeenCalledOnce();
  expect(m.create).not.toHaveBeenCalled();
});
