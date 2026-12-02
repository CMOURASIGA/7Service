import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { createCfiscalOrder } from '@/lib/cfiscal/mercado-pago-orders';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  if (
    process.env.CFISCAL_CHECKOUT_MODE !== 'test' ||
    process.env.CFISCAL_CHECKOUT_ENABLED !== 'true'
  ) {
    return NextResponse.json(
      { error: 'commercial_flow_disabled' },
      { status: 503, headers: noStore },
    );
  }
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user?.email) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStore });
  }
  const data = await request.json().catch(() => null);
  const orderId = typeof data?.orderId === 'string' ? data.orderId : '';
  if (!uuid.test(orderId)) {
    return NextResponse.json({ error: 'invalid_order_id' }, { status: 400, headers: noStore });
  }

  const admin = createAdminClient() as unknown as SupabaseClient;
  const { data: identity, error: identityError } = await admin
    .from('identities')
    .select('id')
    .eq('auth_user_id', auth.user.id)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  if (identityError || !identity) {
    return NextResponse.json(
      { error: 'identity_not_authorized' },
      { status: 403, headers: noStore },
    );
  }
  const { data: order, error: orderError } = await admin
    .from('cfiscal_checkout_orders')
    .select('id,identity_id,client_id,status,mp_order_id,checkout_url')
    .eq('id', orderId)
    .eq('identity_id', identity.id)
    .maybeSingle();
  if (orderError)
    return NextResponse.json({ error: 'database_unavailable' }, { status: 503, headers: noStore });
  if (!order || order.status !== 'PENDING') {
    return NextResponse.json({ error: 'order_not_available' }, { status: 403, headers: noStore });
  }
  const { data: membership, error: membershipError } = await admin
    .from('client_memberships')
    .select('id')
    .eq('identity_id', identity.id)
    .eq('client_id', order.client_id)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  if (membershipError || !membership) {
    return NextResponse.json(
      { error: 'membership_not_authorized' },
      { status: 403, headers: noStore },
    );
  }

  // O Drive será a evidência externa do aceite: pagamento não começa sem
  // arquivo confirmado no Drive e hash persistido no Access.
  const { data: acceptance, error: acceptanceError } = await admin
    .from('cfiscal_terms_acceptances')
    .select('id,archive_status,drive_file_id,receipt_sha256')
    .eq('order_id', orderId)
    .eq('identity_id', identity.id)
    .maybeSingle();
  if (
    acceptanceError ||
    !acceptance ||
    acceptance.archive_status !== 'ARCHIVED' ||
    !acceptance.drive_file_id ||
    !acceptance.receipt_sha256
  ) {
    return NextResponse.json(
      { error: 'terms_receipt_not_archived' },
      { status: 409, headers: noStore },
    );
  }

  // Checkout URL já gerada é idempotente para a mesma compra.
  if (order.mp_order_id && order.checkout_url) {
    return NextResponse.json(
      { orderId, checkoutUrl: order.checkout_url },
      { status: 200, headers: noStore },
    );
  }
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN_TEST;
  const origin = process.env.CFISCAL_CHECKOUT_RETURN_ORIGIN;
  if (!token || !origin || !origin.startsWith('https://')) {
    return NextResponse.json(
      { error: 'checkout_not_configured' },
      { status: 503, headers: noStore },
    );
  }
  const base = new URL(origin);
  if (base.pathname !== '/' || base.search || base.hash) {
    return NextResponse.json({ error: 'invalid_return_origin' }, { status: 503, headers: noStore });
  }
  try {
    const payment = await createCfiscalOrder(
      {
        orderId,
        payerEmail: auth.user.email,
        successUrl: base.origin + '/meus-sistemas?cfiscal_payment=return',
        pendingUrl: base.origin + '/meus-sistemas?cfiscal_payment=pending',
        failureUrl: base.origin + '/meus-sistemas?cfiscal_payment=failed',
      },
      { accessToken: token },
    );

    const { data: stored, error: storedError } = await admin
      .from('cfiscal_checkout_orders')
      .update({ mp_order_id: payment.id, checkout_url: payment.checkoutUrl })
      .eq('id', orderId)
      .eq('status', 'PENDING')
      .is('mp_order_id', null)
      .select('id')
      .maybeSingle();
    if (storedError || !stored) throw new Error('order_not_persisted');
    return NextResponse.json(
      { orderId, checkoutUrl: payment.checkoutUrl },
      { status: 201, headers: noStore },
    );
  } catch {
    return NextResponse.json({ error: 'checkout_failed' }, { status: 503, headers: noStore });
  }
}
