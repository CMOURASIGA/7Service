import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';
const m = vi.hoisted(() => ({ gate: vi.fn(), exchange: vi.fn() }));
vi.mock('@/lib/cfiscal/guest-gate', () => ({ guestSalesReleased: m.gate }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession: m.exchange } }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('CFISCAL_ORIGIN', 'https://portal.example.invalid');
  vi.stubEnv('CFISCAL_PIX_SALES', 'enabled');
  m.gate.mockReturnValue(true);
});
afterEach(() => vi.unstubAllEnvs());
it('uses only the configured origin even when request host is different', async () => {
  m.exchange.mockResolvedValue({ error: null });
  const response = await GET(
    new NextRequest('https://untrusted.invalid/cfiscal/recover-confirm?code=fake'),
  );
  expect(response.headers.get('location')).toBe(
    'https://portal.example.invalid/cfiscal/cadastro?recuperacao=confirmada',
  );
  expect(m.exchange).toHaveBeenCalledWith('fake');
});
it('fails closed if origin is invalid or the code is missing', async () => {
  const noCode = await GET(new NextRequest('https://untrusted.invalid/cfiscal/recover-confirm'));
  expect(noCode.headers.get('location')).toBe(
    'https://portal.example.invalid/cfiscal/cadastro?recuperacao=erro',
  );
  expect(m.exchange).not.toHaveBeenCalled();
  vi.stubEnv('CFISCAL_ORIGIN', 'http://invalid');
  expect(
    (await GET(new NextRequest('https://untrusted.invalid/cfiscal/recover-confirm?code=fake')))
      .status,
  ).toBe(503);
});
it('allows verified recovery to finish while new sales are disabled', async () => {
  vi.stubEnv('CFISCAL_PIX_SALES', 'disabled');
  m.exchange.mockResolvedValue({ error: null });
  const response = await GET(
    new NextRequest('https://untrusted.invalid/cfiscal/recover-confirm?code=fake'),
  );
  expect(response.headers.get('location')).toBe(
    'https://portal.example.invalid/cfiscal/cadastro?recuperacao=confirmada',
  );
});
