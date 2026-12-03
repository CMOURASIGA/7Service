import { describe, expect, it } from 'vitest';

import { formatRemaining, remainingSeconds } from './license-clock';

describe('CFiscal license remaining time is based on Access serverNow', () => {
  it('shows exactly 168 hours of a seven-day license', () => {
    expect(
      remainingSeconds({
        authorized: true,
        serverNow: '2026-12-03T12:00:00.000Z',
        expiresAt: '2026-12-10T12:00:00.000Z',
      }),
    ).toBe(604800);
    expect(formatRemaining(604800)).toBe('7d 0h 0min');
  });

  it('does not authorize an expired or unverified license', () => {
    expect(
      remainingSeconds({
        authorized: true,
        serverNow: '2026-12-10T12:00:00.000Z',
        expiresAt: '2026-12-10T12:00:00.000Z',
      }),
    ).toBe(0);
    expect(remainingSeconds({ authorized: false, serverNow: null, expiresAt: null })).toBeNull();
    expect(formatRemaining(null)).toBe('Licença não verificada');
    expect(formatRemaining(0)).toBe('Licença vencida');
  });

  it('rejects invalid timestamps instead of assuming entitlement', () => {
    expect(
      remainingSeconds({ authorized: true, serverNow: 'broken', expiresAt: 'broken' }),
    ).toBeNull();
  });

  it('displays hours and minutes without receiving fiscal data', () => {
    expect(formatRemaining(3900)).toBe('1h 5min');
    expect(formatRemaining(59)).toBe('0min');
  });
});
