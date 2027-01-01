import { afterEach, expect, it, vi } from 'vitest';
import { guestSalesReleased, pilotGuestMatches } from './guest-gate';
afterEach(() => vi.unstubAllEnvs());
it('fails closed when the pilot configuration is missing', () => {
  vi.stubEnv('CFISCAL_GUEST_PILOT', 'true');
  expect(guestSalesReleased()).toBe(false);
});
it('permits only the exact configured pilot pair', () => {
  vi.stubEnv('CFISCAL_GUEST_PILOT', 'true');
  vi.stubEnv('CFISCAL_PILOT_IDENTITY_ID', '00000000-0000-4000-8000-000000000001');
  vi.stubEnv('CFISCAL_GUEST_PILOT_EMAIL', 'client@example.invalid');
  vi.stubEnv('CFISCAL_GUEST_PILOT_CNPJ', '12345678000199');
  expect(pilotGuestMatches('client@example.invalid', '12345678000199')).toBe(true);
  expect(pilotGuestMatches('other@example.invalid', '12345678000199')).toBe(false);
  expect(pilotGuestMatches('client@example.invalid', '22345678000199')).toBe(false);
});
