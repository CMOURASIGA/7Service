import { expect, it, vi } from 'vitest';
import { guestSalesReleased } from './guest-gate';
it('keeps guest sales closed even if sales are enabled until delivery is implemented', () => {
  vi.stubEnv('CFISCAL_PIX_SALES', 'enabled');
  expect(guestSalesReleased()).toBe(false);
  vi.unstubAllEnvs();
});
