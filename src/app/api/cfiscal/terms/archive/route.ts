import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  getCfiscalReceiptHash,
  type CfiscalTermsReceipt,
  uploadCfiscalTermsReceipt,
} from '@/lib/cfiscal/drive-archive';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Só arquiva comprovantes de aceite válidos já persistidos e pertencentes à
 * identidade autenticada. Não contém XMLs ou dados fiscais do cliente.
 */
export async function POST(request: NextRequest) {
  if (
    process.env.CFISCAL_CHECKOUT_MODE !== 'test' ||
    process.env.CFISCAL_ARCHIVE_ENABLED !== 'true'
  ) {
    return NextResponse.json({ error: 'archive_disabled' }, { status: 503, headers: noStore });
  }
  const endpoint = process.env.CFISCAL_GOOGLE_ARCHIVE_URL || '';
  const secret = process.env.CFISCAL_GOOGLE_ARCHIVE_SECRET || '';
  if (!endpoint || secret.length < 32) {
    return NextResponse.json(
      { error: 'archive_not_configured' },
      { status: 503, headers: noStore },
    );
  }

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStore });
  }
  const body = await request.json().catch(() => null);
  const orderId = typeof body?.orderId === 'string' ? body.orderId : '';
  if (!uuid.test(orderId)) {
    return NextResponse.json({ error: 'invalid_order' }, { status: 400, headers: noStore });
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
    .select('id,identity_id,status,client_id')
    .eq('id', orderId)
    .eq('identity_id', identity.id)
    .maybeSingle();
  if (orderError) {
    return NextResponse.json({ error: 'order_lookup_failed' }, { status: 503, headers: noStore });
  }
  if (!order || order.status !== 'PENDING') {
    return NextResponse.json({ error: 'order_forbidden' }, { status: 403, headers: noStore });
  }
  const { data: member, error: memberError } = await admin
    .from('client_memberships')
    .select('id')
    .eq('identity_id', identity.id)
    .eq('client_id', order.client_id)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  if (memberError || !member) {
    return NextResponse.json({ error: 'membership_forbidden' }, { status: 403, headers: noStore });
  }

  const { data: acceptance, error: acceptanceError } = await admin
    .from('cfiscal_terms_acceptances')
    .select(
      'id,identity_id,terms_version_id,accepted_at,receipt_sha256,archive_status,drive_file_id',
    )
    .eq('order_id', orderId)
    .eq('identity_id', identity.id)
    .maybeSingle();
  if (acceptanceError)
    return NextResponse.json(
      { error: 'acceptance_lookup_failed' },
      { status: 503, headers: noStore },
    );
  if (!acceptance?.receipt_sha256) {
    return NextResponse.json({ error: 'acceptance_required' }, { status: 409, headers: noStore });
  }
  if (acceptance.archive_status === 'ARCHIVED' && acceptance.drive_file_id) {
    return NextResponse.json(
      {
        archived: true,
        fileId: acceptance.drive_file_id,
        receiptHash: acceptance.receipt_sha256,
      },
      { status: 200, headers: noStore },
    );
  }
  const { data: terms, error: termsError } = await admin
    .from('cfiscal_terms_versions')
    .select('id,sha256,version')
    .eq('id', acceptance.terms_version_id)
    .maybeSingle();
  if (termsError || !terms) {
    return NextResponse.json({ error: 'terms_lookup_failed' }, { status: 503, headers: noStore });
  }
  const date = new Date(acceptance.accepted_at);
  if (!Number.isFinite(date.getTime())) {
    return NextResponse.json(
      { error: 'acceptance_time_invalid' },
      { status: 503, headers: noStore },
    );
  }
  const receipt: CfiscalTermsReceipt = {
    orderId,
    identityId: identity.id,
    termsVersionId: terms.id,
    termsSha256: terms.sha256,
    contractAccepted: true,
    risksAcknowledged: true,
    acceptedAt: date.toISOString(),
  };
  if (getCfiscalReceiptHash(receipt) !== acceptance.receipt_sha256) {
    return NextResponse.json(
      { error: 'acceptance_integrity_failed' },
      { status: 409, headers: noStore },
    );
  }
  try {
    const uploaded = await uploadCfiscalTermsReceipt({
      receipt,
      expectedHash: acceptance.receipt_sha256,
      endpoint,
      secret,
    });
    const { data: saved, error: saveError } = await admin
      .from('cfiscal_terms_acceptances')
      .update({
        archive_status: 'ARCHIVED',
        archived_at: new Date().toISOString(),
        drive_file_id: uploaded.fileId,
      })
      .eq('id', acceptance.id)
      .eq('order_id', orderId)
      .eq('receipt_sha256', acceptance.receipt_sha256)
      .eq('archive_status', 'PENDING')
      .select('drive_file_id,archive_status')
      .maybeSingle();
    if (saveError || !saved || saved.archive_status !== 'ARCHIVED') {
      return NextResponse.json(
        { error: 'archive_confirmation_not_saved' },
        { status: 503, headers: noStore },
      );
    }
    return NextResponse.json(
      {
        archived: true,
        fileId: saved.drive_file_id,
        receiptHash: acceptance.receipt_sha256,
      },
      { status: 201, headers: noStore },
    );
  } catch {
    return NextResponse.json({ error: 'archive_unavailable' }, { status: 503, headers: noStore });
  }
}
