import { maybeInviteGuest } from '@/lib/cfiscal/guest-invite';
import { database, deliver, ledger, settings } from '@/lib/cfiscal/pix';
import { verifyMercadoPagoOrderWebhook } from '@/lib/cfiscal/order-webhook';
import { decision, readOrder } from '@/lib/cfiscal/pix-orders';

export async function POST(req: Request) {
  try {
    const config = settings();
    const check = verifyMercadoPagoOrderWebhook(req.url, req.headers, config.secret);
    if (!check.valid) return new Response(null, { status: 401 });
    const event = await req.json();
    const payment = check.orderId.toUpperCase();
    if (
      event.type !== 'order' ||
      event.api_version !== 'v1' ||
      !/^(?:order\.[a-z_]+|canceled|failed)$/.test(event.action) ||
      event.live_mode !== true ||
      event.data?.id !== payment ||
      payment.startsWith('ORDTST') ||
      String(event.user_id) !== config.collector ||
      String(event.application_id) !== config.applicationId ||
      event.data.currency_id !== 'BRL'
    )
      return new Response(null, { status: 400 });
    const db = database();
    const { data: order, error } = await db
      .from(ledger)
      .select('id,identity_id,cnpj,status,payment,collector,price_cents')
      .eq('payment', payment)
      .eq('collector', config.collector)
      .single();
    if (error || !order) throw Error('binding pending');
    if (
      !order.cnpj ||
      order.payment !== payment ||
      order.collector !== config.collector ||
      event.data.external_reference !== order.id
    )
      return new Response(null, { status: 409 });
    const remote = await readOrder(payment, order.id, order.price_cents);
    const state = decision(remote);
    const reversal =
      /^(?:order\.)?(?:canceled|failed|expired|refunded|charged_back|partially_refunded|cancelled)$/.test(
        event.action,
      ) || event.data.status_detail === 'expired';
    if (reversal && state !== 'void') return new Response(null, { status: 503 });
    if (state === 'void') {
      const revoked = await db.from(ledger).update({ status: 'void' }).eq('payment', payment);
      if (revoked.error) throw Error('reversal');
    } else if (
      state === 'paid' &&
      order.status === 'pending' &&
      event.action === 'order.processed' &&
      event.data.status === 'processed'
    ) {
      if (order.identity_id) {
        await deliver(order.id, order.identity_id, order.cnpj, payment);
      } else {
        // Reconciliation is performed only after an independently verified order.
        // A settled order remains inaccessible until a verified identity claims it.
        const settled = await db
          .from(ledger)
          .update({ status: 'settled_unclaimed' })
          .eq('id', order.id)
          .eq('payment', payment)
          .eq('collector', config.collector)
          .eq('price_cents', order.price_cents)
          .eq('status', 'pending')
          .is('identity_id', null)
          .select('id')
          .maybeSingle();
        if (settled.error || !settled.data) return new Response(null, { status: 503 });
        await maybeInviteGuest(order.id);
      }
    } else if (
      state === 'pending' &&
      event.action === 'order.processed' &&
      order.status === 'pending'
    ) {
      return new Response(null, { status: 503 });
    }
    if (state === 'paid' && order.status === 'settled_unclaimed' && !order.identity_id)
      await maybeInviteGuest(order.id);
    return new Response(null, { status: 200 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
