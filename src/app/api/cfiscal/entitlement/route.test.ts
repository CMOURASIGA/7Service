import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock('@/lib/cfiscal/entitlement-server', () => ({
  resolveCfiscalAccess: mocks.resolve,
}));

import { GET } from './route';

describe('CFiscal entitlement HTTP contract', () => {
  beforeEach(() => mocks.resolve.mockReset());

  it('recusa sessao ausente sem conceder produto', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: false,
      reason: 'unauthorized',
      serverNow: '2026-12-03T12:00:00.000Z',
      httpStatus: 401,
    });
    const response = await GET();
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({
      authorized: false,
      reason: 'unauthorized',
      serverNow: '2026-12-03T12:00:00.000Z',
    });
  });

  it('recusa ausencia de licenca sem transferir informacao fiscal', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: false,
      reason: 'not_licensed',
      serverNow: '2026-12-03T12:00:00.000Z',
      httpStatus: 403,
    });
    const response = await GET();
    expect(response.status).toBe(403);
    expect((await response.json()).authorized).toBe(false);
  });

  it('expõe somente prazo de licenca ativa autorizado pelo servidor', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: true,
      expiresAt: '2026-12-10T12:00:00.000Z',
      serverNow: '2026-12-03T12:00:00.000Z',
    });
    const response = await GET();
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({
      authorized: true,
      product: 'CFISCAL',
      expiresAt: '2026-12-10T12:00:00.000Z',
    });
    expect(JSON.stringify(result)).not.toMatch(/token|service_role|checkoutUrl/i);
  });
});
