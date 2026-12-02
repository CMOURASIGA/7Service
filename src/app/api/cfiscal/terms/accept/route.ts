import { createHash } from 'node:crypto';

import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Aceite com vinculação ao pedido e à identidade Supabase autenticada.
 * Recibo arquivado no Drive em etapa separada, ainda não implementada.
 * O status PENDING não deve ser apresentado como comprovante arquivado.
 */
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
  if (authError || !auth.user) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStore });
  }
  const data = await request.json().catch(() => null);
  const orderId = typeof data?.orderId === 'string' ? data.orderId : '';
  const versionId = typeof data?.termsVersionId === 'string' ? data.termsVersionId : '';
  const contractAccepted = data?.contractAccepted === true;
  const risksAcknowledged = data?.risksAcknowledged === true;
  if (!uuid.test(orderId) || !uuid.test(versionId) || !contractAccepted || !risksAcknowledged) {
    return NextResponse.json({ error: 'acceptance_incomplete' }, { status: 400, headers: noStore });
  }

  const admin = createAdminClient() as unknown as SupabaseClient;
  const { data: identity, error: identityError } = await admin
    .from('identities')
    .select('id')
    .eq('auth_user_id', auth.user.id)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  if (identityError)
    return NextResponse.json(
      { error: 'identity_lookup_failed' },
      { status: 503, headers: noStore },
    );
  if (!identity)
    return NextResponse.json({ error: 'identity_forbidden' }, { status: 403, headers: noStore });

  const { data: order, error: orderError } = await admin
    .from('cfiscal_checkout_orders')
    .select('id,identity_id,status')
    .eq('id', orderId)
    .eq('identity_id', identity.id)
    .maybeSingle();
  if (orderError)
    return NextResponse.json({ error: 'order_lookup_failed' }, { status: 503, headers: noStore });
  if (!order || order.status !== 'PENDING') {
    return NextResponse.json({ error: 'order_not_available' }, { status: 403, headers: noStore });
  }
  const { data: terms, error: termsError } = await admin
    .from('cfiscal_terms_versions')
    .select('id,version,sha256')
    .eq('id', versionId)
    .eq('is_active', true)
    .maybeSingle();
  if (termsError || !terms)
    return NextResponse.json(
      { error: 'terms_version_not_active' },
      { status: 409, headers: noStore },
    );

  const timestamp = new Date().toISOString();
  const canonicalReceipt = JSON.stringify({
    orderId,
    identityId: identity.id,
    termsVersionId: versionId,
    termsSha256: terms.sha256,
    contractAccepted: true,
    risksAcknowledged: true,
    acceptedAt: timestamp,
  });
  const receiptHash = createHash('sha256').update(canonicalReceipt).digest('hex');
  const { data: existing } = await admin
    .from('cfiscal_terms_acceptances')
    .select('id,receipt_sha256,archive_status')
    .eq('order_id', orderId)
    .maybeSingle();
  if (existing) {
    return NextResponse.json(
      {
        accepted: true,
        receiptHash: existing.receipt_sha256,
        archiveStatus: existing.archive_status,
      },
      { headers: noStore },
    );
  }
  const { error: insertError } = await admin.from('cfiscal_terms_acceptances').insert({
    order_id: orderId,
    identity_id: identity.id,
    terms_version_id: terms.id,
    accepted_at: timestamp,
    receipt_sha256: receiptHash,
    archive_status: 'PENDING',
  });
  if (insertError) {
    return NextResponse.json(
      { error: 'acceptance_not_persisted' },
      { status: 503, headers: noStore },
    );
  }
  return NextResponse.json(
    { accepted: true, receiptHash, archiveStatus: 'PENDING' },
    { status: 201, headers: noStore },
  );
}
