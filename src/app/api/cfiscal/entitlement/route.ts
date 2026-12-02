import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { decideCfiscalEntitlement } from '@/lib/cfiscal/entitlement-policy';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };

/** Consulta autenticada, fail-closed, sem dados fiscais do cliente. */
export async function GET() {
  const serverNow = new Date();
  const deny = (reason: string, status = 200) =>
    NextResponse.json(
      { authorized: false, reason, serverNow: serverNow.toISOString() },
      { status, headers: noStore },
    );

  if (process.env.CFISCAL_CHECKOUT_MODE !== 'test') return deny('commercial_flow_disabled', 503);
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return deny('unauthorized', 401);

  const admin = createAdminClient() as unknown as SupabaseClient;
  const { data: identity, error: identityError } = await admin
    .from('identities')
    .select('id')
    .eq('auth_user_id', auth.user.id)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  if (identityError) return deny('identity_lookup_failed', 503);
  if (!identity) return deny('identity_not_registered', 403);

  const { data: licenses, error: licenseError } = await admin
    .from('cfiscal_license_periods')
    .select('order_id,client_id,status,starts_at,ends_at')
    .eq('identity_id', identity.id)
    .eq('status', 'ACTIVE')
    .gt('ends_at', serverNow.toISOString())
    .order('ends_at', { ascending: false })
    .limit(10);
  if (licenseError) return deny('license_store_unavailable', 503);
  if (!licenses?.length) return deny('not_licensed');

  for (const license of licenses) {
    const [orderResult, acceptanceResult, membershipResult] = await Promise.all([
      admin
        .from('cfiscal_checkout_orders')
        .select('status')
        .eq('id', license.order_id)
        .eq('identity_id', identity.id)
        .maybeSingle(),
      admin
        .from('cfiscal_terms_acceptances')
        .select('archive_status,drive_file_id')
        .eq('order_id', license.order_id)
        .eq('identity_id', identity.id)
        .maybeSingle(),
      admin
        .from('client_memberships')
        .select('id')
        .eq('identity_id', identity.id)
        .eq('client_id', license.client_id)
        .eq('status', 'ACTIVE')
        .maybeSingle(),
    ]);
    if (orderResult.error || acceptanceResult.error || membershipResult.error)
      return deny('entitlement_lookup_failed', 503);

    const result = decideCfiscalEntitlement({
      license,
      orderStatus: orderResult.data?.status ?? null,
      termsArchived:
        acceptanceResult.data?.archive_status === 'ARCHIVED' &&
        Boolean(acceptanceResult.data?.drive_file_id),
      membershipActive: Boolean(membershipResult.data),
      serverNow,
    });
    if (result.authorized) {
      return NextResponse.json(
        {
          authorized: true,
          product: 'CFISCAL',
          plan: 'CFISCAL-7D',
          multipleAnalyzedCompanies: true,
          expiresAt: result.expiresAt,
          serverNow: serverNow.toISOString(),
        },
        { status: 200, headers: noStore },
      );
    }
  }
  return deny('no_valid_entitlement');
}
