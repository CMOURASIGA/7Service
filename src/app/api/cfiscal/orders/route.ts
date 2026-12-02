import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { createCfiscalOrder } from '@/lib/cfiscal/mercado-pago-orders';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Checkout TESTE, bloqueado por padrão até a homologação do banco isolado,
 * termos jurídicos e credenciais. Nenhuma informação financeira vem do cliente.
 */
export async function POST(request: NextRequest) {
  if (process.env.CFISCAL_CHECKOUT_MODE !== 'test' ||
      process.env.CFISCAL_CHECKOUT_ENABLED !== 'true') {
    return NextResponse.json(
      { error: 'checkout_not_enabled' },
      { status: 503, headers: noStore },
    );
  }

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user?.email) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStore });
  }
  const body = await request.json().catch(() => null);
  const clientId = typeof body?.clientId === 'string' ? body.clientId : '';
  if (!uuid.test(clientId)) {
    return NextResponse.json({ error: 'invalid_client' }, { status: 400, headers: noStore });
  }

  // O tenant é contratante do Access. Os vários CNPJs analisados no CFiscal
  // são dados locais, não licenças administrativas das organizações analisadas.
  const admin = createAdminClient() as unknown as SupabaseClient;
  const { data: identity, error: identityError } = await admin
    .from('identities')
    .select('id')
    .eq('auth_user_id', auth.user.id)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  if (identityError) return NextResponse.json({ error: 'identity_unavailable' }, { status: 503, headers: noStore });
  if (!identity) return NextResponse.json({ error: 'identity_required' }, { status: 403, headers: noStore });

  const { data: membership, error: membershipError } = await admin
    .from('client_memberships')
    .select('id')
    .eq('identity_id', identity.id)
    .eq('client_id', clientId)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  if (membershipError) return NextResponse.json({ error: 'membership_unavailable' }, { status: 503, headers: noStore });
  if (!membership) return NextResponse.json({ error: 'client_forbidden' }, { status: 403, headers: noStore });

  const token = process.env.MERCADOPAGO_ACCESS_TOKEN_TEST;
  if (!token) return NextResponse.json({ error: 'payment_not_configured' }, { status: 503, headers: noStore });

  // Proteção adicional: a publicação dos termos é um pré-requisito para
  // oferecer a cobrança. O usuário ainda deve confirmar o aceite por pedido.
  const { data: activeTerms, error: termsError } = await admin
    .from('cfiscal_terms_versions')
    .select('id')
    .eq('is_active', true)
    .maybeSingle();
  if (termsError || !activeTerms) {
    return NextResponse.json({ error: 'terms_not_approved' }, { status: 503, headers: noStore });
  }

  const orderId = crypto.randomUUID();
  const { error: insertError } = await admin.from('cfiscal_checkout_orders').insert({
    id: orderId,
    identity_id: identity.id,
    client_id: clientId,
    status: 'PENDING',
  });
  if (insertError) return NextResponse.json({ error: 'order_not_saved' }, { status: 503, headers: noStore });

  try {
    const baseUrl = new URL(request.url).origin;
    const payment = await createCfiscalOrder({
      orderId,
      payerEmail: auth.user.email,
      successUrl: baseUrl + '/meus-sistemas?cfiscal_payment=return',
      pendingUrl: baseUrl + '/meus-sistemas?cfiscal_payment=pending',
      failureUrl: baseUrl + '/meus-sistemas?cfiscal_payment=failed',
    }, { accessToken: token });

    const { error: updateError } = await admin.from('cfiscal_checkout_orders')
      .update({ mp_order_id: payment.id, checkout_url: payment.checkoutUrl })
      .eq('id', orderId).eq('status', 'PENDING');
    if (updateError) throw new Error('order_update_failed');

    return NextResponse.json(
      { orderId, checkoutUrl: payment.checkoutUrl, termsAcceptanceRequired: true },
      { status: 201, headers: noStore },
    );
  } catch {
    // Fail closed: nenhum link é devolvido se MP e Access não concordarem.
    return NextResponse.json({ error: 'checkout_unavailable' }, { status: 503, headers: noStore });
  }
}
