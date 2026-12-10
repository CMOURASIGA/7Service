import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  permission: vi.fn(),
  run: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({ auth: { getUser: mocks.getUser } })),
}));
vi.mock('@/lib/auth/session', () => ({ requirePermission: mocks.permission }));
vi.mock('@/lib/cfiscal/archive-probe', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cfiscal/archive-probe')>()),
  runCfiscalArchiveProbe: mocks.run,
}));
import { POST } from './route';

function request(input = '') {
  return new NextRequest('https://localhost:3000/api/cfiscal/commercial/archive-probe', {
    method: 'POST',
    headers: {
      'Idempotency-Key': '019afed0-0000-7000-8000-000000000001',
      origin: 'https://localhost:3000',
      host: 'localhost:3000',
    },
    ...(input ? { body: input } : {}),
  });
}

describe('Archive probe is disabled unless explicitly configured', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    // Never depend on real Vercel preview env during prebuild tests.
    // Prevent configured or secret-bearing environments from affecting mock assertions.
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('APP_ENV', 'homologation');
    vi.stubEnv('NEXT_PUBLIC_APP_ENV', 'homologation');
    vi.stubEnv('CFISCAL_ARCHIVE_PROBE_ENABLED', 'false');
    vi.stubEnv('CFISCAL_ARCHIVE_TEST_URL', '');
    vi.stubEnv('CFISCAL_ARCHIVE_TEST_SECRET', '');
    vi.stubEnv('CFISCAL_ARCHIVE_TEST_FOLDER_ID', '');
    mocks.getUser.mockReset();
    mocks.permission.mockReset();
    mocks.run.mockReset();
  });

  it('denies production and disabled preview without accessing providers', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect((await POST(request())).status).toBe(404);
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect((await POST(request())).status).toBe(503);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('denies unauthenticated operator even with probe flag enabled', async () => {
    vi.stubEnv('CFISCAL_ARCHIVE_PROBE_ENABLED', 'true');
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await POST(request())).status).toBe(401);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('requires empty request and all isolated settings', async () => {
    vi.stubEnv('CFISCAL_ARCHIVE_PROBE_ENABLED', 'true');
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'test-user' } }, error: null });
    mocks.permission.mockResolvedValue(undefined);
    expect((await POST(request('unexpected'))).status).toBe(400);
    expect((await POST(request())).status).toBe(503);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('never creates payment or activates license and does not leak configuration', async () => {
    vi.stubEnv('CFISCAL_ARCHIVE_PROBE_ENABLED', 'true');
    vi.stubEnv('CFISCAL_ARCHIVE_TEST_URL', 'https://script.google.com/macros/s/test/exec');
    vi.stubEnv('CFISCAL_ARCHIVE_TEST_SECRET', 'super-secret-very-long-value');
    vi.stubEnv('CFISCAL_ARCHIVE_TEST_FOLDER_ID', '1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6');
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'test-user' } }, error: null });
    mocks.permission.mockResolvedValue(undefined);
    mocks.run.mockResolvedValue({
      status: 'ARCHIVE_RESPONSE_VERIFIED',
      synthetic: true,
      folderEchoMatched: true,
      folderIndependentlyVerified: false,
      paymentCreated: false,
      licenseActivated: false,
      fileId: 'synthetic-file-id-12345',
      receiptSha256: 'a'.repeat(64),
    });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const result = await response.json();
    expect(result.paymentCreated).toBe(false);
    expect(result.licenseActivated).toBe(false);
    expect(JSON.stringify(result)).not.toContain('super-secret');
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.permission).toHaveBeenCalledWith('clients.view');
  });
});
