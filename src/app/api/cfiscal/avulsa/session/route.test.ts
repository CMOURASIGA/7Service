import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('pg', () => ({ Pool: vi.fn() }));
vi.mock('@/lib/auth/cfiscal-operational-provider', () => ({
  assertCfiscalOperationalAccessLabConfig: vi.fn(),
  createCfiscalOperationalAccessProvider: vi.fn(),
}));
vi.mock('@/lib/cfiscal/avulsa/access-auth-contract-bridge.mjs', () => ({
  AccessCustomerContractBridge: vi.fn(),
}));

import { Pool } from 'pg';
import {
  assertCfiscalOperationalAccessLabConfig,
  createCfiscalOperationalAccessProvider,
} from '@/lib/auth/cfiscal-operational-provider';
import { AccessCustomerContractBridge } from '@/lib/cfiscal/avulsa/access-auth-contract-bridge.mjs';
import { GET, POST } from './route';

const previous = new Map<string, string | undefined>();
const keys = [
  'CFISCAL_AVULSA_LAB_PG_URL',
  'CFISCAL_AVULSA_WEB_LAB_ENABLED',
  'CFISCAL_ACCESS_OPERATIONAL_AUTH_ENABLED',
];
const q = vi.fn();
const end = vi.fn();
const getVerifiedRequestIdentity = vi.fn();
const linkExisting = vi.fn();
const resolve = vi.fn();
const endpoint = 'http://127.0.0.1:3000/api/cfiscal/avulsa/session?cnpj=00000000000191';

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of keys) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env.CFISCAL_AVULSA_LAB_PG_URL =
    'postgres://local:synthetic@127.0.0.1:5432/cfiscal_avulsa_disposable';
  process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED = 'true';
  process.env.CFISCAL_ACCESS_OPERATIONAL_AUTH_ENABLED = 'true';
  vi.mocked(Pool).mockImplementation(function MockPool() {
    return { query: q, end };
  } as never);
  vi.mocked(createCfiscalOperationalAccessProvider).mockResolvedValue({
    getVerifiedRequestIdentity,
  } as never);
  vi.mocked(AccessCustomerContractBridge).mockImplementation(function MockBridge() {
    return { linkExisting, resolve };
  });
  getVerifiedRequestIdentity.mockResolvedValue({
    token: 'verified-access-cookie-token',
    user: { id: 'verified-uid-01', identityId: 'active-identity-01' },
  });
  resolve.mockResolvedValue({
    accountId: 'verified-uid-01',
    customerId: 'owner-01',
    email: 'user@example.invalid',
  });
  q.mockResolvedValue({ rowCount: 1, rows: [{ order_id: 'paid-order-synthetic' }] });
  end.mockResolvedValue(undefined);
  linkExisting.mockResolvedValue('owner-01');
});

afterEach(() => {
  for (const key of keys) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previous.clear();
});

describe('CFiscal Access Next request context: no real GoTrue claimed', () => {
  it('rejects gate by default before creating SSR Auth or PG connections', async () => {
    vi.mocked(assertCfiscalOperationalAccessLabConfig).mockImplementationOnce(() => {
      throw Error('cfiscal_operational_auth_disabled');
    });
    const response = await GET(new Request(endpoint));
    expect(response.status).toBe(503);
    expect(createCfiscalOperationalAccessProvider).not.toHaveBeenCalled();
    expect(Pool).not.toHaveBeenCalled();
  });
  it('rejects remote databases before reading authentication cookies', async () => {
    process.env.CFISCAL_AVULSA_LAB_PG_URL =
      'postgres://admin:secret@db.example.com:5432/cfiscal_avulsa_disposable';
    const response = await GET(new Request(endpoint));
    expect(response.status).toBe(503);
    expect(createCfiscalOperationalAccessProvider).not.toHaveBeenCalled();
    expect(Pool).not.toHaveBeenCalled();
  });
  it('requires original Auth verified ACTIVE user: no customer linked from browser data', async () => {
    getVerifiedRequestIdentity.mockResolvedValueOnce({ token: null, user: null });
    const response = await POST(
      new Request(endpoint + '&customerId=owner-01&email=fake@example.invalid', { method: 'POST' }),
    );
    expect(response.status).toBe(401);
    expect(AccessCustomerContractBridge).not.toHaveBeenCalled();
    expect(linkExisting).not.toHaveBeenCalled();
  });
  it('POST links only verified UID, and paid CNPJ reconsultation remains free', async () => {
    const response = await POST(
      new Request(endpoint + '&customerId=untrusted-owner&email=other@example.invalid', {
        method: 'POST',
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      authorized: true,
      consultation: 'paid',
      amountCents: 0,
      role: 'customer',
    });
    expect(linkExisting).toHaveBeenCalledWith({ token: 'verified-access-cookie-token' });
    expect(resolve).toHaveBeenCalledWith({ token: 'verified-access-cookie-token' });
    expect(q).toHaveBeenCalledWith(
      expect.stringContaining('WHERE r.customer_id=$1 AND r.cnpj=$2'),
      ['owner-01', '00000000000191'],
    );
  });
  it('GET does not provision link, and another customer with no right owes R$15', async () => {
    resolve.mockResolvedValueOnce({
      accountId: 'verified-uid-02',
      customerId: 'owner-02',
      email: 'second@example.invalid',
    });
    getVerifiedRequestIdentity.mockResolvedValueOnce({
      token: 'verified-uid-02-session',
      user: { id: 'verified-uid-02' },
    });
    q.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    const response = await GET(new Request(endpoint));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ consultation: 'not_paid', amountCents: 1500 });
    expect(linkExisting).not.toHaveBeenCalled();
    expect(q).toHaveBeenCalledWith(expect.any(String), ['owner-02', '00000000000191']);
  });
  it('rejects mismatched principal ID from bridge and preserves no rights leakage', async () => {
    resolve.mockResolvedValueOnce({
      accountId: 'someone-else',
      customerId: 'owner-01',
      email: 'wrong@example.invalid',
    });
    const response = await GET(new Request(endpoint));
    expect(response.status).toBe(403);
    expect(q).not.toHaveBeenCalled();
  });
});
