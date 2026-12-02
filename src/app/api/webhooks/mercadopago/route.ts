import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { fetchCfiscalOrder, validateCfiscalOrderOwnership, validatePaidCfiscalOrder } from '@/lib/cfiscal/mercado-pago-orders';
import { verifyMercadoPagoOrderWebhook } from '@/lib/cfiscal/order-webhook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Orders Webhook do CFiscal em modo TESTE.
 * Segurança: assinatura HMAC + GET da order por token secreto + conferência
 * de ordem interna, valor, seller e aplicação. A ativação por RPC permanece
 * DESLIGADA por padrão até migração, refund e homologação comercial.
 */
export async function POST(request: NextRequest) {
  if (process.env.CFISCAL_CHECKOUT_MODE !== 'test') {
    return NextResponse.json({ error: 'webhook_inactive' }, { status: 503 });
  }
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET_TEST;
  if (!secret) {
    return NextResponse.json({ error: 'webhook_not_configured' }, { status: 503 });
  }
  const verified = verifyMercadoPagoOrderWebhook(request.url, request.headers, secret);
  if (!verified.valid) {
    return NextResponse.json({ error: verified.reason }, { status: 401 });
  }

  const body = await request.json().catch(() => null) as {
    id?: string | number;
    action?: string;
    type?: string;
    live_mode?: boolean;
    data?: { id?: string };
  } | null;
  if (!body || body.type !== 'order' || body.live_mode !== false ||
      String(body.data?.id || '').toLowerCase() !== verified.orderId.toLowerCase()) {
    return NextResponse.json({ error: 'unexpected_event' }, { status: 400 });
  }

  const token = process.env.MERCADOPAGO_ACCESS_TOKEN_TEST;
  const appId = process.env.CFISCAL_MP_APPLICATION_ID;
  const sellerId = process.env.CFISCAL_MP_SELLER_ID_TEST;
  if (!token || !appId || !sellerId) {
    return NextResponse.json({ error: 'order_reconciliation_not_configured' }, { status: 503 });
  }

  try {
    // Não confiar em valores, IDs ou status informados no body da notificação.
    const order = await fetchCfiscalOrder(verified.orderId, { accessToken: token });
    // Novo esquema CFiscal: tipagem gerada será sincronizada após aplicar migration em staging.
    const admin = createAdminClient() as unknown as SupabaseClient;
    const { data: purchase, error: findError } = await admin
      .from('cfiscal_checkout_orders')
      .select('id,identity_id,client_id,status')
      .eq('mp_order_id', verified.orderId)
      .maybeSingle();
    if (findError) throw new Error('commercial_database_not_ready');
    if (!purchase) return NextResponse.json({ error: 'unrecognized_purchase' }, { status: 422 });

    const expected = {
      orderId: purchase.id,
      applicationId: appId,
      sellerUserId: sellerId,
    };
    // Conciliar a titularidade antes de qualquer transição financeira.
    if (!validateCfiscalOrderOwnership(order, expected)) {
      return NextResponse.json({ error: 'order_ownership_mismatch' }, { status: 422 });
    }
    const paid = validatePaidCfiscalOrder(order, expected);
    const reversalReason = order.status === 'refunded' ||
      (order.status === 'processed' && order.status_detail === 'partially_refunded')
      ? 'REFUNDED'
      : order.status === 'canceled' ? 'CANCELLED' : null;
    const eventId = String(body.id || '');
    if (!/^[a-z0-9_-]{1,128}$/i.test(eventId)) {
      return NextResponse.json({ error: 'invalid_event_id' }, { status: 400 });
    }
    const { error: storeError } = await admin.from('cfiscal_webhook_events').upsert({
      event_provider_id: eventId,
      mp_order_id: verified.orderId,
      event_type: String(body.action || 'order.unknown').slice(0, 100),
      order_id: purchase.id,
      status: paid || reversalReason ? 'RETRY' : 'REJECTED',
      error_code: paid ? 'license_activation_not_enabled' :
        reversalReason ? 'reversal_not_enabled' : 'order_not_confirmed',
    }, { onConflict: 'event_provider_id' });
    if (storeError) throw new Error('event_persistence_failed');

    if (reversalReason) {
      if (process.env.CFISCAL_LICENSE_ACTIVATION_ENABLED !== 'true') {
        return NextResponse.json(
          { error: 'license_reversal_not_enabled', licenseActivated: false },
          { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '900' } },
        );
      }
      const { error: reversalError } = await admin.rpc('cfiscal_revoke_order', {
        p_order_id: purchase.id,
        p_mp_order_id: verified.orderId,
        p_reason: reversalReason,
      });
      if (reversalError) throw new Error('license_reversal_failed');
      const { error: completedError } = await admin.from('cfiscal_webhook_events')
        .update({ status: 'PROCESSED', processed_at: new Date().toISOString(), error_code: null })
        .eq('event_provider_id', eventId);
      if (completedError) throw new Error('reversal_event_update_failed');
      return NextResponse.json(
        { received: true, licenseActivated: false, reversed: true },
        { status: 200, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // Eventos pendentes não liberam acesso. Um novo webhook de aprovação
    // iniciará uma nova reconciliação. Não marcar PENDING como pago.
    if (!paid) {
      return NextResponse.json(
        { received: true, licenseActivated: false },
        { status: 200, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // Trava explícita para homologação: jamais ativar por uma simples mudança
    // de checkout. A operação só é executada após conferir a API Orders.
    if (process.env.CFISCAL_LICENSE_ACTIVATION_ENABLED !== 'true' ||
        process.env.CFISCAL_CHECKOUT_ENABLED !== 'true' ||
        process.env.CFISCAL_ARCHIVE_ENABLED !== 'true') {
      return NextResponse.json(
        { error: 'license_activation_not_enabled', licenseActivated: false },
        { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '900' } },
      );
    }

    // O RPC faz LOCK na identidade e no pedido, verifica aceite arquivado
    // e ativa exatamente 168h, de maneira idempotente, numa única transação.
    const { data: activation, error: activationError } = await admin.rpc(
      'cfiscal_finalize_paid_order',
      { p_order_id: purchase.id, p_mp_order_id: verified.orderId },
    );
    if (activationError || !activation) throw new Error('license_finalization_failed');

    const { error: completionError } = await admin.from('cfiscal_webhook_events')
      .update({
        status: 'PROCESSED',
        processed_at: new Date().toISOString(),
        error_code: null,
      }).eq('event_provider_id', eventId);
    if (completionError) throw new Error('event_completion_failed');

    return NextResponse.json(
      { received: true, licenseActivated: true },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    // Não revelar token, IDs de cliente ou respostas da API nos erros públicos.
    return NextResponse.json(
      { error: 'order_reconciliation_failed', licenseActivated: false },
      { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '900' } },
    );
  }
}
