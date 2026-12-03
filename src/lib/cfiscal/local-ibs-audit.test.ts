import { describe, expect, it } from 'vitest';

import { auditIbsTotal, parseMoneyCents } from './local-ibs-audit';

describe('CFiscal | arithmetic executed in the browser', () => {
  it('validates a matching synthetic note without floating-point drift', () => {
    expect(auditIbsTotal('1,20', '0,60', '0,60')).toEqual({
      ibsDeclared: 120,
      state: 60,
      municipal: 60,
      sum: 120,
      difference: 0,
      status: 'Valores coincidentes',
    });
    expect(auditIbsTotal('0.30', '0.10', '0.20')?.difference).toBe(0);
  });

  it('shows fiscal divergence in integer cents', () => {
    expect(auditIbsTotal('1.48', '0.24', '0.24')).toMatchObject({
      difference: 100,
      status: 'Divergência',
    });
  });

  it.each(['', '-1', '1.234', '1.2.3', 'abc', '999999999999999'])(
    'does not accept malformed monetary amount %s',
    (amount) => {
      expect(parseMoneyCents(amount)).toBeNull();
      expect(auditIbsTotal(amount, '0,20', '0,20')).toBeNull();
    },
  );
});
