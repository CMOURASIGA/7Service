import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { rtcReady } from './rtc-ready';
vi.mock('server-only', () => ({}));
const probe = vi.fn();
beforeEach(() => {
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('CFISCAL_RTC_ORIGIN', 'https://rtc.invalid');
  vi.stubEnv('CFISCAL_RTC_TOKEN', 'synthetic');
  vi.stubGlobal('fetch', probe.mockReset());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it('accepts only affirmative proof for the selected engine', async () => {
  probe.mockResolvedValueOnce(Response.json({ ready: true }));
  expect(await rtcReady('regular')).toBe(true);
  expect(probe).toHaveBeenCalledExactlyOnceWith(
    'https://rtc.invalid/ready/regime-geral',
    expect.anything(),
  );
  probe.mockResolvedValueOnce(Response.json({ ok: true }));
  await expect(rtcReady('simples')).rejects.toThrow();
});
it('separates temporary delay from rejected credentials', async () => {
  probe
    .mockRejectedValueOnce(new DOMException('slow', 'TimeoutError'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await rtcReady('regular')).toBe(false);
  expect(await rtcReady('regular')).toBe(false);
  await expect(rtcReady('regular')).rejects.toThrow();
});
