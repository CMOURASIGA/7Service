import { NextRequest, NextResponse } from 'next/server';
import { verifyMercadoPagoOrderWebhook } from '@/lib/cfiscal/order-webhook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Pré-integração de Webhooks do Checkout Pro Orders, ambiente de teste.
 * Este endpoint nunca libera licenças. Só pode confirmar recebimento quando
 * o registro idempotente e a reconciliação com a Orders API forem implementados.
 */
export async function POST(request: NextRequest) {
  if (process.env.CFISCAL_CHECKOUT_MODE !== 'test') {
    return NextResponse.json({ error: 'webhook_inactive' }, { status: 503 });
  }
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET_TEST;
  if (!secret) {
    return NextResponse.json({ error: 'webhook_not_configured' }, { status: 503 });
  }
  const result = verifyMercadoPagoOrderWebhook(request.url, request.headers, secret);
  if (!result.valid) {
    return NextResponse.json({ error: result.reason }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  if (
    !body ||
    body.type !== 'order' ||
    body.live_mode !== false ||
    String(body.data?.id || '').toLowerCase() !== result.orderId.toLowerCase()
  ) {
    return NextResponse.json({ error: 'unexpected_event' }, { status: 400 });
  }
  // Fail closed: não responder 200 até a persistência confiável existir.
  // Assim o Mercado Pago pode reenviar o evento para processamento posterior.
  return NextResponse.json(
    { error: 'order_processing_not_enabled', licenseActivated: false },
    { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '900' } },
  );
}
