import { beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ gate: vi.fn(), customer: vi.fn() }));
vi.mock('@/lib/cfiscal/guest-gate', () => ({ guestSalesReleased: m.gate }));
vi.mock('@/lib/cfiscal/pix', () => ({ currentCustomer: m.customer }));
import Cadastro from './page';
beforeEach(() => {
  vi.stubEnv('CFISCAL_PILOT_IDENTITY_ID', 'operator');
  m.gate.mockReturnValue(true);
  m.customer.mockReset();
});
it('keeps the entry closed for anonymous visitors and other identities', async () => {
  m.customer.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'other' });
  expect(JSON.stringify(await Cadastro())).toContain('temporariamente indisponíveis');
  expect(JSON.stringify(await Cadastro())).toContain('temporariamente indisponíveis');
});
it('shows the form only for the configured authenticated operator', async () => {
  m.customer.mockResolvedValueOnce({ id: 'operator' });
  const page = await Cadastro();
  expect(page.type).not.toBe('main');
});
