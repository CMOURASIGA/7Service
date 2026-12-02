import { describe, expect, it } from 'vitest';

import { decideCfiscalEntitlement } from './entitlement-policy';

const license = {
  status: 'ACTIVE',
  order_id: 'order-1',
  client_id: 'client-1',
  starts_at: '2026-12-02T15:00:00.000Z',
  ends_at: '2026-12-09T15:00:00.000Z',
};
const base = {
  license,
  orderStatus: 'APPROVED',
  membershipActive: true,
  termsArchived: true,
  serverNow: new Date('2026-12-04T15:00:00.000Z'),
};

describe('CFiscal entitlement', () => {
  it('aceita licença válida de 168h com pedido e aceite', () => {
    expect(decideCfiscalEntitlement(base)).toMatchObject({
      authorized: true,
      expiresAt: license.ends_at,
    });
  });
  it('não libera sem licença, pagamento confirmado, associação ou arquivamento', () => {
    for (const different of [
      { license: null },
      { orderStatus: 'PENDING' },
      { orderStatus: 'REFUNDED' },
      { membershipActive: false },
      { termsArchived: false },
      { license: { ...license, status: 'REVOKED' } },
    ]) {
      expect(decideCfiscalEntitlement({ ...base, ...different }).authorized).toBe(false);
    }
  });
  it('expira no limite exato e não aceita período forjado', () => {
    expect(
      decideCfiscalEntitlement({
        ...base,
        serverNow: new Date(license.ends_at),
      }).authorized,
    ).toBe(false);
    expect(
      decideCfiscalEntitlement({
        ...base,
        license: { ...license, ends_at: '2027-12-09T15:00:00.000Z' },
      }).authorized,
    ).toBe(false);
  });
});
