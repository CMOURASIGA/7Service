/**
 * Política de licenciamento comercial do CFiscal.
 *
 * Esta biblioteca não concede acessos por si só. A ativação depende de confirmação
 * do pagamento, aceite juridicamente válido e persistência transacional no Access.
 * Datas da licença são calculadas pelo servidor em UTC, nunca no navegador.
 */
export const CFISCAL_WEEKLY_OFFER = Object.freeze({
  productCode: 'CFISCAL',
  planCode: 'CFISCAL-7D',
  priceCents: 10_000,
  currency: 'BRL',
  durationMs: 7 * 24 * 60 * 60 * 1000,
  renewal: 'MANUAL',
  billing: 'ONE_TIME',
  userSeats: 1,
  analyzedCompanies: 'MULTIPLE',
} as const);

export type CommercialPaymentStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'refunded'
  | 'charged_back';

export type CommercialAccessState =
  | 'AWAITING_PAYMENT'
  | 'AWAITING_ACCEPTANCE'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'SUSPENDED';

export type CommercialDecisionInput = {
  paymentStatus: CommercialPaymentStatus;
  hasAcceptedCurrentTerms: boolean;
  paidAmountCents: number;
  currency: string;
  paidPlanCode: string;
  purchaseUserId: string;
  authenticatedUserId: string;
  serverNow: Date;
  activatedAt: Date | null;
  expiresAt: Date | null;
};

export function decideCfiscalAccess(input: CommercialDecisionInput): CommercialAccessState {
  if (
    !input.authenticatedUserId ||
    input.authenticatedUserId !== input.purchaseUserId ||
    input.paidPlanCode !== CFISCAL_WEEKLY_OFFER.planCode ||
    input.paidAmountCents !== CFISCAL_WEEKLY_OFFER.priceCents ||
    input.currency !== CFISCAL_WEEKLY_OFFER.currency ||
    !Number.isFinite(input.serverNow.getTime())
  ) {
    return 'SUSPENDED';
  }

  if (
    input.paymentStatus === 'cancelled' ||
    input.paymentStatus === 'refunded' ||
    input.paymentStatus === 'charged_back' ||
    input.paymentStatus === 'rejected'
  ) {
    return 'SUSPENDED';
  }
  if (input.paymentStatus !== 'approved') return 'AWAITING_PAYMENT';
  if (!input.hasAcceptedCurrentTerms) return 'AWAITING_ACCEPTANCE';
  if (!input.activatedAt || !input.expiresAt) return 'AWAITING_ACCEPTANCE';
  if (input.expiresAt.getTime() <= input.serverNow.getTime()) return 'EXPIRED';
  return 'ACTIVE';
}

/** Vigência imutável por pedido confirmado, a ser persistida uma única vez pelo banco. */
export function newCfiscalPeriod(serverNow: Date) {
  if (!Number.isFinite(serverNow.getTime())) throw new Error('Data do servidor inválida');
  return {
    start: serverNow.toISOString(),
    end: new Date(serverNow.getTime() + CFISCAL_WEEKLY_OFFER.durationMs).toISOString(),
  };
}

/** Renovação manual aprovada com idempotência garantida na transação do Access. */
export function renewCfiscalPeriod(serverNow: Date, currentExpiry: Date | null) {
  if (!Number.isFinite(serverNow.getTime())) throw new Error('Data do servidor inválida');
  const base = currentExpiry && currentExpiry.getTime() > serverNow.getTime() ? currentExpiry : serverNow;
  return {
    // Renovação antecipada cria um novo período de 168h APÓS o período corrente.
    // Não forjar uma licença única mais longa, pois entitlement exige 168h exatas.
    start: base.toISOString(),
    end: new Date(base.getTime() + CFISCAL_WEEKLY_OFFER.durationMs).toISOString(),
  };
}
