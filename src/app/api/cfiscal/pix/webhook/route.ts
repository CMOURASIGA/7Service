import { database, deliver, ledger, mercado, settings } from '@/lib/cfiscal/pix';
import { verifyPixWebhook } from '@/lib/cfiscal/order-webhook';

export async function POST(req: Request) {
  try {
    const config = settings();
    const check = verifyPixWebhook(req.url, req.headers, config.secret);
    if (!check.valid) return new Response(null, { status: 401 });
    const event = await req.json();
    const payment = check.orderId;
    if (event.type !== 'payment' || event.live_mode !== true || String(event.data?.id) !== payment)
      return new Response(null, { status: 400 });
    const p = await mercado('/v1/payments/' + payment);
    if (
      String(p.id) !== payment ||
      p.live_mode !== true ||
      p.payment_method_id !== 'pix' ||
      p.currency_id !== 'BRL' ||
      p.transaction_amount !== 15 ||
      String(p.collector_id) !== config.collector ||
      !p.external_reference
    )
      return new Response(null, { status: 422 });
    const db = database();
    const { data: order, error } = await db
      .from(ledger)
      .select('*')
      .eq('id', p.external_reference)
      .eq('collector', config.collector)
      .single();
    if (error || !order || !order.payment) throw Error('retry');
    if (order.payment !== payment) return new Response(null, { status: 409 });
    if (
      ['refunded', 'charged_back', 'cancelled', 'rejected'].includes(p.status) ||
      p.transaction_amount_refunded > 0
    ) {
      const revoked = await db.from(ledger).update({ status: 'void' }).eq('payment', payment);
      if (revoked.error) throw Error('reversal');
    } else if (
      p.status === 'approved' &&
      p.status_detail === 'accredited' &&
      p.transaction_amount_refunded === 0 &&
      p.transaction_details?.total_paid_amount === 15 &&
      order.status === 'pending'
    ) {
      await deliver(order.id, order.email, payment);
    }
    return new Response(null, { status: 200 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
