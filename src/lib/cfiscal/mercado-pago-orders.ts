import 'server-only';

import { CFISCAL_WEEKLY_OFFER } from './commercial-policy';

/**
 * Checkout Pro via Orders API, não o fluxo legado de Preferences.
 * Use somente do backend do Access após persistir o pedido com UUID no banco.
 * O checkout_url e o redirecionamento jamais confirmam pagamento.
 */
const ORDERS_URL = 'https://api.mercadopago.com/v1/orders';

export type CreateCfiscalOrderInput = {
  orderId: string;
  payerEmail: string;
  successUrl: string;
  pendingUrl: string;
  failureUrl: string;
};

export type MercadoPagoOrder = {
  id: string;
  status: string;
  status_detail?: string;
  external_reference: string;
  total_amount: string;
  total_paid_amount?: string;
  currency: string;
  checkout_url?: string;
  live_mode?: boolean;
  user_id?: string | number;
  integration_data?: { application_id?: string | number };
  transactions?: { payments?: Array<{ status?: string; status_detail?: string }> };
};

function https(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error('URL de retorno precisa usar HTTPS sem credenciais');
  return url.toString();
}

export function buildCfiscalOrder(input: CreateCfiscalOrderInput) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      input.orderId,
    )
  )
    throw new Error('O pedido precisa ter UUID gerado no servidor');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.payerEmail)) throw new Error('E-mail inválido');
  return {
    type: 'online',
    processing_mode: 'manual',
    total_amount: (CFISCAL_WEEKLY_OFFER.priceCents / 100).toFixed(2),
    external_reference: input.orderId,
    description: 'CFiscal - acesso por 7 dias, renovação manual',
    payer: { email: input.payerEmail },
    items: [
      {
        title: 'CFiscal - licença nominal de 7 dias para múltiplas empresas',
        unit_price: (CFISCAL_WEEKLY_OFFER.priceCents / 100).toFixed(2),
        quantity: 1,
      },
    ],
    config: {
      online: {
        success_url: https(input.successUrl),
        pending_url: https(input.pendingUrl),
        failure_url: https(input.failureUrl),
      },
    },
  };
}

export async function createCfiscalOrder(
  input: CreateCfiscalOrderInput,
  params: { accessToken: string; fetchFn?: typeof fetch },
): Promise<{ id: string; checkoutUrl: string }> {
  if (!params.accessToken) throw new Error('Token privado do Mercado Pago não configurado');
  const response = await (params.fetchFn ?? fetch)(ORDERS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      'X-Idempotency-Key': input.orderId,
    },
    body: JSON.stringify(buildCfiscalOrder(input)),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Mercado Pago Orders HTTP ${response.status}`);
  const order = (await response.json()) as MercadoPagoOrder;
  if (
    !/^ORD(TST)?[A-Z0-9]{10,}$/i.test(order.id || '') ||
    order.external_reference !== input.orderId ||
    order.total_amount !== '100.00' ||
    !order.checkout_url
  )
    throw new Error('Resposta da order não corresponde ao pedido ou plano');
  const checkoutUrl = new URL(order.checkout_url);
  if (
    checkoutUrl.protocol !== 'https:' ||
    !['www.mercadopago.com.br', 'sandbox.mercadopago.com.br'].includes(checkoutUrl.hostname)
  )
    throw new Error('URL de checkout inesperada');
  return { id: order.id, checkoutUrl: checkoutUrl.toString() };
}

export async function fetchCfiscalOrder(
  orderId: string,
  params: { accessToken: string; fetchFn?: typeof fetch },
): Promise<MercadoPagoOrder> {
  if (!/^ORD(TST)?[A-Z0-9]{10,}$/i.test(orderId)) throw new Error('Order ID inválido');
  if (!params.accessToken) throw new Error('Token privado não configurado');
  const response = await (params.fetchFn ?? fetch)(`${ORDERS_URL}/${encodeURIComponent(orderId)}`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Falha ao consultar order HTTP ${response.status}`);
  const order = (await response.json()) as MercadoPagoOrder;
  if (order.id !== orderId) throw new Error('Identificador divergente no retorno da API');
  return order;
}

export type CfiscalOrderExpected = {
  orderId: string;
  applicationId: string;
  sellerUserId: string;
};

/** Validação do titular sem exigir estado de pagamento, para tratar estornos. */
export function validateCfiscalOrderOwnership(
  order: MercadoPagoOrder,
  expected: CfiscalOrderExpected,
): boolean {
  return (
    order.external_reference === expected.orderId &&
    order.total_amount === '100.00' &&
    order.currency === 'BRL' &&
    String(order.integration_data?.application_id || '') === expected.applicationId &&
    String(order.user_id || '') === expected.sellerUserId &&
    order.live_mode === false
  );
}

export function validatePaidCfiscalOrder(
  order: MercadoPagoOrder,
  expected: CfiscalOrderExpected,
): boolean {
  // Um reembolso parcial pode manter status 'processed'. Exigir 'accredited'.
  return (
    validateCfiscalOrderOwnership(order, expected) &&
    order.status === 'processed' &&
    order.status_detail === 'accredited' &&
    order.total_paid_amount === '100.00' &&
    Array.isArray(order.transactions?.payments) &&
    order.transactions.payments.some(
      (p) => p.status === 'processed' && p.status_detail === 'accredited',
    )
  );
}

/** Classifica reversões usando o estado atual consultado na Orders API.
 * Uma contestação suspende o direito de acesso até reconciliação posterior.
 */
export function classifyCfiscalOrderReversal(
  order: MercadoPagoOrder,
): 'REFUNDED' | 'CANCELLED' | 'CHARGED_BACK' | null {
  if (order.status === 'charged_back') return 'CHARGED_BACK';
  if (
    order.status === 'refunded' ||
    (order.status === 'processed' && order.status_detail === 'partially_refunded')
  ) {
    return 'REFUNDED';
  }
  if (order.status === 'canceled') return 'CANCELLED';
  return null;
}
