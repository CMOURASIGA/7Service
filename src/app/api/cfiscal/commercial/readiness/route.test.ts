import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  permission: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({ auth: { getUser: mocks.getUser } })),
}));
vi.mock('@/lib/auth/session', () => ({
  requirePermission: mocks.permission,
}));

import { GET } from './route';

describe('GET commercial readiness, internal only', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    mocks.getUser.mockReset();
    mocks.permission.mockReset();
  });

  it('denies missing auth before assessing any settings', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(mocks.permission).not.toHaveBeenCalled();
  });

  it('fails closed on authorization errors', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: null });
    mocks.permission.mockRejectedValue(new Error('access denied'));
    const res = await GET();
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('synthetic');
  });

  it('provides only aggregate fields to authorized operators', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: null });
    mocks.permission.mockResolvedValue(undefined);
    vi.stubEnv('CFISCAL_GOOGLE_ARCHIVE_SECRET', 'test-sensitive-value-very-long-12345');
    const res = await GET();
    expect(res.status).toBe(200);
    const body = JSON.stringify(await res.json());
    expect(body).toContain('externallyVerified');
    expect(body).not.toContain('test-sensitive-value');
    expect(mocks.permission).toHaveBeenCalledWith('clients.view');
  });

  it('is disabled in production even when an operator would be authorized', async () => {
    vi.stubEnv('APP_ENV', 'production');
    const res = await GET();
    expect(res.status).toBe(404);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });
});
