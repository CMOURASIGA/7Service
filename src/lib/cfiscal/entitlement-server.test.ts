import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ from: mocks.from }),
}));

import { resolveCfiscalAccess } from './entitlement-server';

function result(data: unknown, error: unknown = null) {
  const query: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'gt', 'order']) {
    query[method] = vi.fn(() => query);
  }
  query.maybeSingle = vi.fn(async () => ({ data, error }));
  query.limit = vi.fn(async () => ({ data, error }));
  return query;
}

const license = {
  order_id: 'order-1',
  client_id: 'client-1',
  status: 'ACTIVE',
  starts_at: '2026-12-03T00:00:00.000Z',
  ends_at: '2026-12-10T00:00:00.000Z',
};

describe('CFiscal centralized server-side entitlement', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('CFISCAL_CHECKOUT_MODE', 'test');
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'auth-user' } }, error: null });
  });

  it('rejeita sessao ausente antes de consultar tabelas privilegiadas', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    const decision = await resolveCfiscalAccess();
    expect(decision).toMatchObject({ authorized: false, reason: 'unauthorized', httpStatus: 401 });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('nao autoriza sem registro de licenca', async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === 'identities') return result({ id: 'identity-1' });
      if (table === 'cfiscal_license_periods') return result([]);
      throw new Error('Unexpected table ' + table);
    });
    expect(await resolveCfiscalAccess()).toMatchObject({
      authorized: false,
      reason: 'not_licensed',
      httpStatus: 403,
    });
  });

  it('recusa licenca quando associacao deixa de estar ativa', async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === 'identities') return result({ id: 'identity-1' });
      if (table === 'cfiscal_license_periods') return result([license]);
      if (table === 'cfiscal_checkout_orders') return result({ status: 'APPROVED' });
      if (table === 'cfiscal_terms_acceptances')
        return result({ archive_status: 'ARCHIVED', drive_file_id: 'archive-1' });
      if (table === 'client_memberships') return result(null);
      throw new Error('Unexpected table ' + table);
    });
    expect(await resolveCfiscalAccess()).toMatchObject({
      authorized: false,
      reason: 'no_valid_entitlement',
    });
  });

  it('CT-AC-007: libera licenca de 168h com aceite e membership validos', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));
      mocks.from.mockImplementation((table: string) => {
        if (table === 'identities') return result({ id: 'identity-1' });
        if (table === 'cfiscal_license_periods') return result([license]);
        if (table === 'cfiscal_checkout_orders') return result({ status: 'APPROVED' });
        if (table === 'cfiscal_terms_acceptances')
          return result({ archive_status: 'ARCHIVED', drive_file_id: 'archive-1' });
        if (table === 'client_memberships') return result({ id: 'membership-1' });
        throw new Error('Unexpected table ' + table);
      });
      expect(await resolveCfiscalAccess()).toMatchObject({
        authorized: true,
        expiresAt: '2026-12-10T00:00:00.000Z',
      });
      expect(mocks.from).toHaveBeenCalledWith('cfiscal_license_periods');
    } finally {
      vi.useRealTimers();
    }
  });

  it('CT-AC-008: revogacao ou reembolso invalida acesso imediatamente', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));
      for (const status of ['REFUNDED', 'CHARGED_BACK', 'CANCELLED']) {
        mocks.from.mockImplementation((table: string) => {
          if (table === 'identities') return result({ id: 'identity-1' });
          if (table === 'cfiscal_license_periods') return result([license]);
          if (table === 'cfiscal_checkout_orders') return result({ status });
          if (table === 'cfiscal_terms_acceptances')
            return result({ archive_status: 'ARCHIVED', drive_file_id: 'archive-1' });
          if (table === 'client_memberships') return result({ id: 'membership-1' });
          throw new Error('Unexpected table ' + table);
        });
        expect(await resolveCfiscalAccess()).toMatchObject({
          authorized: false,
          reason: 'no_valid_entitlement',
        });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['disabled', 'production', ''])(
    'consulta licenca vigente mesmo com checkout mode=%s',
    async (mode) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));
        vi.stubEnv('CFISCAL_CHECKOUT_MODE', mode);
        mocks.from.mockImplementation((table: string) => {
          if (table === 'identities') return result({ id: 'identity-1' });
          if (table === 'cfiscal_license_periods') return result([license]);
          if (table === 'cfiscal_checkout_orders') return result({ status: 'APPROVED' });
          if (table === 'cfiscal_terms_acceptances')
            return result({ archive_status: 'ARCHIVED', drive_file_id: 'archive-1' });
          if (table === 'client_memberships') return result({ id: 'membership-1' });
          throw new Error('Unexpected table ' + table);
        });
        expect(await resolveCfiscalAccess()).toMatchObject({
          authorized: true,
          expiresAt: '2026-12-10T00:00:00.000Z',
        });
        expect(mocks.getUser).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('continua bloqueando usuario sem sessao quando checkout esta desligado', async () => {
    vi.stubEnv('CFISCAL_CHECKOUT_MODE', 'disabled');
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect(await resolveCfiscalAccess()).toMatchObject({
      authorized: false,
      reason: 'unauthorized',
      httpStatus: 401,
    });
  });
});
