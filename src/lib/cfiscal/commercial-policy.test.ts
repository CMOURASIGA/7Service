import { describe, expect, it } from 'vitest';
import {
  CFISCAL_WEEKLY_OFFER,
  decideCfiscalAccess,
  newCfiscalPeriod,
  renewCfiscalPeriod,
} from './commercial-policy';

const start = new Date('2026-12-02T12:00:00.000Z');
const period = newCfiscalPeriod(start);
const base = {
  paymentStatus: 'approved' as const,
  hasAcceptedCurrentTerms: true,
  paidAmountCents: 10000,
  currency: 'BRL',
  paidPlanCode: 'CFISCAL-7D',
  purchaseUserId: 'user-a',
  authenticatedUserId: 'user-a',
  serverNow: start,
  activatedAt: start,
  expiresAt: new Date(period.end),
};

describe('CFiscal | licenciamento semanal', () => {
  it('mantém R$100, uma licença nominal e várias empresas', () => {
    expect(CFISCAL_WEEKLY_OFFER.priceCents).toBe(10000);
    expect(CFISCAL_WEEKLY_OFFER.durationMs).toBe(604800000);
    expect(CFISCAL_WEEKLY_OFFER.userSeats).toBe(1);
    expect(CFISCAL_WEEKLY_OFFER.analyzedCompanies).toBe('MULTIPLE');
    expect(CFISCAL_WEEKLY_OFFER.renewal).toBe('MANUAL');
  });
  it('ativa por 168 horas contadas da decisão do servidor', () => {
    expect(period.start).toBe('2026-12-02T12:00:00.000Z');
    expect(period.end).toBe('2026-12-09T12:00:00.000Z');
    expect(decideCfiscalAccess(base)).toBe('ACTIVE');
    expect(decideCfiscalAccess({ ...base, serverNow: new Date(period.end) })).toBe('EXPIRED');
  });
  it('não ativa compra sem aceite ou pagamento confirmado', () => {
    expect(decideCfiscalAccess({ ...base, hasAcceptedCurrentTerms: false })).toBe(
      'AWAITING_ACCEPTANCE',
    );
    expect(decideCfiscalAccess({ ...base, paymentStatus: 'pending' })).toBe('AWAITING_PAYMENT');
    expect(decideCfiscalAccess({ ...base, paymentStatus: 'refunded' })).toBe('SUSPENDED');
    expect(decideCfiscalAccess({ ...base, paymentStatus: 'charged_back' })).toBe('SUSPENDED');
  });
  it('rejeita tentativa de usar licença de outra identidade, preço ou plano', () => {
    expect(decideCfiscalAccess({ ...base, authenticatedUserId: 'user-b' })).toBe('SUSPENDED');
    expect(decideCfiscalAccess({ ...base, paidAmountCents: 9999 })).toBe('SUSPENDED');
    expect(decideCfiscalAccess({ ...base, paidPlanCode: 'CFISCAL-INVALID' })).toBe('SUSPENDED');
  });
  it('renovação antecipada soma 7 dias ao prazo atual; vencida começa no momento atual', () => {
    const early = renewCfiscalPeriod(new Date('2026-12-08T12:00:00Z'), new Date(period.end));
    expect(early.start).toBe('2026-12-09T12:00:00.000Z');
    expect(early.end).toBe('2026-12-16T12:00:00.000Z');
    expect(renewCfiscalPeriod(new Date('2026-12-20T12:00:00Z'), new Date(period.end)).end).toBe(
      '2026-12-27T12:00:00.000Z',
    );
  });
});
