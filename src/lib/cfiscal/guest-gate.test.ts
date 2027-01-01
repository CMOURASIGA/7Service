import { afterEach, expect, it, vi } from 'vitest';
import { guestSalesReleased } from './guest-gate';
afterEach(() => vi.unstubAllEnvs());
it('fails closed without the explicit flow flag', () => {
  vi.stubEnv('CFISCAL_GUEST_FLOW', '');
  vi.stubEnv('CFISCAL_PIX_SALES', 'enabled');
  expect(guestSalesReleased()).toBe(false);
});
it('keeps fulfillment available independently of pausing sales', () => {
  vi.stubEnv('CFISCAL_GUEST_FLOW', 'enabled');
  vi.stubEnv('CFISCAL_PIX_SALES', 'disabled');
  expect(guestSalesReleased()).toBe(true);
});
