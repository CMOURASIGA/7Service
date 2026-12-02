/**
 * Checkout Pro adapter. Intended for server-side use ONLY.
 * No Checkout URL is supplied by the browser. Entitlements are NEVER granted
 * in this module: the approved payment must be independently verified and
 * matched to a persisted order in the Access database.
 */
import { CFISCAL_WEEKLY_OFFER } from './commercial-policy';

export type CheckoutPreferenceInput = {
  orderId: string;
  notificationUrl: string;
  successUrl: string;
  pendingUrl: string;
  failureUrl: string;
};

export type CheckoutPreferenceResult = {
  preferenceId: string;
  checkoutUrl: string;
};

function httpsUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password)
    throw new Error('Mercado Pago requer URLs HTTPS válidas sem credenciais');
  return url.href;
}

export function buildCfiscalPreference(input: CheckoutPreferenceInput) {
  if (!/^[a-f0-9-]{32,36}$/i.test(input.orderId))
    throw new Error('Pedido deve usar UUID gerado pelo servidor');
  return {
    items: [
      {
        id: CFISCAL_WEEKLY_OFFER.planCode,
        title: 'CFiscal - acesso por 7 dias',
        quantity: 1,
        currency_id: 'BRL',
        unit_price: CFISCAL_WEEKLY_OFFER.priceCents / 100,
      },
    ],
    external_reference: input.orderId,
    back_urls: {
      success: httpsUrl(input.successUrl),
      pending: httpsUrl(input.pendingUrl),
      failure: httpsUrl(input.failureUrl),
    },
    notification_url: httpsUrl(input.notificationUrl),
  };
}

export async function createCfiscalCheckoutPreference(
  input: CheckoutPreferenceInput,
  params: { accessToken: string; mode: 'test' | 'production'; fetchFn?: typeof fetch },
): Promise<CheckoutPreferenceResult> {
  if (!params.accessToken) throw new Error('Credencial privada do Mercado Pago ausente');
  const body = buildCfiscalPreference(input);
  const res = await (params.fetchFn || fetch)('https://api.mercadopago.com/checkout/preferences', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + params.accessToken,
      'Content-Type': 'application/json',
      'X-Idempotency-Key': input.orderId,
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error('Falha ao criar preferência Mercado Pago (HTTP ' + res.status + ')');
  const response = (await res.json()) as {
    id?: string;
    init_point?: string;
    sandbox_init_point?: string;
  };
  const checkoutUrl = params.mode === 'test' ? response.sandbox_init_point : response.init_point;
  if (
    !response.id ||
    !checkoutUrl ||
    !new URL(checkoutUrl).hostname.endsWith('mercadopago.com.br')
  ) {
    throw new Error('Retorno do Mercado Pago não contém preferência e URL válidas');
  }
  return { preferenceId: response.id, checkoutUrl };
}
