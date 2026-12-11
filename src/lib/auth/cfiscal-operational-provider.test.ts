import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { createClient } from '@/lib/supabase/server';
import {
  assertCfiscalOperationalAccessLabConfig,
  createCfiscalOperationalAccessProvider,
} from './cfiscal-operational-provider';

const base = {
  NODE_ENV: 'test',
  APP_ENV: 'development',
  NEXT_PUBLIC_APP_ENV: 'development',
  CFISCAL_AVULSA_WEB_LAB_ENABLED: 'true',
  CFISCAL_ACCESS_OPERATIONAL_AUTH_ENABLED: 'true',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321/',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'synthetic-public-local-key-only',
} as NodeJS.ProcessEnv;

const keys = Object.keys(base).concat(['VERCEL', 'VERCEL_ENV']);
const previous = new Map<string, string | undefined>();

beforeEach(() => {
  for (const key of keys) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(base)) if (value) process.env[key] = value;
  vi.resetAllMocks();
});
afterEach(() => {
  for (const key of keys) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previous.clear();
});

describe('Access operational adapter: config and original SSR client contract, NO GoTrue process', () => {
  it('denies by default and refuses cloud, nonlocal, production and Vercel configuration', () => {
    expect(() =>
      assertCfiscalOperationalAccessLabConfig({
        ...base,
        CFISCAL_ACCESS_OPERATIONAL_AUTH_ENABLED: undefined,
      }),
    ).toThrow('cfiscal_operational_auth_disabled');
    for (const url of [
      'https://my-project.supabase.co/',
      'http://127.0.0.1.evil.example:54321/',
      'http://192.168.1.5:54321/',
      'http://localhost:54321/a',
      'http://localhost:54321/?next=unsafe',
      'https://127.0.0.1:54321/',
      'http://user:password@localhost:54321/',
    ]) {
      expect(() =>
        assertCfiscalOperationalAccessLabConfig({ ...base, NEXT_PUBLIC_SUPABASE_URL: url }),
      ).toThrow('access_auth_remote_or_nonlocal_denied');
    }
    expect(() => assertCfiscalOperationalAccessLabConfig({ ...base, VERCEL: '1' })).toThrow(
      'cfiscal_operational_auth_lab_only',
    );
    expect(() =>
      assertCfiscalOperationalAccessLabConfig({ ...base, NODE_ENV: 'production' }),
    ).toThrow('cfiscal_operational_auth_lab_only');
    expect(() => assertCfiscalOperationalAccessLabConfig(base)).not.toThrow();
  });

  it('delegates verified identity to original createClient().auth.getUser(token)', async () => {
    const getUser = vi.fn().mockResolvedValue({
      data: {
        user: {
          id: 'auth-user-id-stable',
          email: 'new@example.invalid',
          email_confirmed_at: '2026-12-11T00:00:00Z',
        },
      },
      error: null,
    });
    vi.mocked(createClient).mockResolvedValue({ auth: { getUser } } as never);
    const provider = await createCfiscalOperationalAccessProvider();
    const result = await provider.getUser('local-auth-verified-token');
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(getUser).toHaveBeenCalledExactlyOnceWith('local-auth-verified-token');
    expect(result.data.user?.id).toBe('auth-user-id-stable');
    expect(await provider.getUser('')).toMatchObject({ data: { user: null } });
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it('reuses original customer signInWithPassword without service role or browser-derived customer id', async () => {
    const signInWithPassword = vi.fn().mockResolvedValue({
      data: { session: { access_token: 'local-only-session' } },
      error: null,
    });
    vi.mocked(createClient).mockResolvedValue({ auth: { signInWithPassword } } as never);
    const provider = await createCfiscalOperationalAccessProvider();
    await provider.signInWithPassword({
      email: ' New@Example.Invalid ',
      password: 'synthetic-password',
    });
    expect(signInWithPassword).toHaveBeenCalledExactlyOnceWith({
      email: 'new@example.invalid',
      password: 'synthetic-password',
    });
    await provider.signInWithPassword({
      email: 'person@example.com',
      password: 'synthetic-password',
    });
    expect(signInWithPassword).toHaveBeenCalledTimes(1);
  });

  it('validates SSR cookie token by original getUser and ACTIVE Access identity', async () => {
    const getSession = vi.fn().mockResolvedValue({
      data: { session: { access_token: 'synthetic-local-cookie' } },
      error: null,
    });
    const getUser = vi.fn().mockResolvedValue({
      data: {
        user: {
          id: 'active-user-stable',
          email: 'client@example.invalid',
          email_confirmed_at: '2026-12-11T19:30:00.000Z',
        },
      },
      error: null,
    });
    const maybeSingle = vi.fn().mockResolvedValue({
      data: { id: 'active-identity', status: 'ACTIVE' },
      error: null,
    });
    const eq = vi.fn().mockReturnValue({ maybeSingle });
    const select = vi.fn().mockReturnValue({ eq });
    const from = vi.fn().mockReturnValue({ select });
    vi.mocked(createClient).mockResolvedValue({
      auth: { getSession, getUser },
      from,
    } as never);
    const provider = await createCfiscalOperationalAccessProvider();
    const session = await provider.getVerifiedRequestIdentity();
    expect(session).toMatchObject({
      token: 'synthetic-local-cookie',
      user: { id: 'active-user-stable', identityId: 'active-identity' },
    });
    expect(getUser).toHaveBeenCalledExactlyOnceWith('synthetic-local-cookie');
    expect(from).toHaveBeenCalledExactlyOnceWith('identities');
    expect(eq).toHaveBeenCalledExactlyOnceWith('auth_user_id', 'active-user-stable');
  });

  it('refuses pending invitation, unverified e-mail and expired SSR token', async () => {
    const getSession = vi.fn().mockResolvedValue({
      data: { session: { access_token: 'synthetic-local-cookie' } },
      error: null,
    });
    const getUser = vi.fn().mockResolvedValue({
      data: {
        user: {
          id: 'pending-user',
          email_confirmed_at: '2026-12-11T19:30:00.000Z',
        },
      },
      error: null,
    });
    const maybeSingle = vi.fn().mockResolvedValue({
      data: { id: 'pending-identity', status: 'PENDING_INVITE' },
      error: null,
    });
    const eq = vi.fn().mockReturnValue({ maybeSingle });
    const select = vi.fn().mockReturnValue({ eq });
    const from = vi.fn().mockReturnValue({ select });
    vi.mocked(createClient).mockResolvedValue({ auth: { getSession, getUser }, from } as never);
    const provider = await createCfiscalOperationalAccessProvider();
    expect((await provider.getVerifiedRequestIdentity()).user).toBeNull();
    getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'expired' } });
    expect((await provider.getVerifiedRequestIdentity()).user).toBeNull();
    getUser.mockResolvedValueOnce({ data: { user: { id: 'pending-user' } }, error: null });
    expect((await provider.getVerifiedRequestIdentity()).user).toBeNull();
  });

  it('does not introduce signUp/admin.createUser and fails closed until original invite activation exists', async () => {
    const signUp = vi.fn(),
      createUser = vi.fn();
    vi.mocked(createClient).mockResolvedValue({ auth: { signUp, admin: { createUser } } } as never);
    const provider = await createCfiscalOperationalAccessProvider();
    const response = await provider.createInvitedUser({
      email: 'invited@example.invalid',
      password: 'synthetic-password-2026',
    });
    expect(response.error?.message).toBe('access_original_invitation_activation_service_required');
    expect(signUp).not.toHaveBeenCalled();
    expect(createUser).not.toHaveBeenCalled();
  });
});
