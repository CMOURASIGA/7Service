import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { decideCfiscalEntitlement } from './entitlement-policy';

export type CfiscalAccessDecision =
  | { authorized: true; expiresAt: string; serverNow: string }
  | { authorized: false; reason: string; serverNow: string; httpStatus: number };

/**
 * Unica fonte de autorizacao comercial do CFiscal no Access.
 * Nao recebe identityId, clientId, datas ou flags vindos do navegador.
 * Nao habilita checkout nem concede licencas.
 */
export async function resolveCfiscalAccess(): Promise<CfiscalAccessDecision> {
  const serverNow = new Date();
  const now = serverNow.toISOString();
  const deny = (reason: string, httpStatus = 403): CfiscalAccessDecision => ({
    authorized: false,
    reason,
    serverNow: now,
    httpStatus,
  });

  // Licenças já concedidas são consultadas independentemente do modo de checkout.
  // CFISCAL_CHECKOUT_MODE e as flags financeiras continuam controlando somente
  // contratação, cobrança e ativação nas respectivas rotas.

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
  if (!identity) return deny('identity_not_registered');

  const { data: licenses, error: licenseError } = await admin
    .from('cfiscal_license_periods')
    .select('order_id,client_id,status,starts_at,ends_at')
    .eq('identity_id', identity.id)
    .eq('status', 'ACTIVE')
    .gt('ends_at', now)
    .order('ends_at', { ascending: false })
    .limit(100);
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

    const decision = decideCfiscalEntitlement({
      license,
      orderStatus: orderResult.data?.status ?? null,
      termsArchived:
        acceptanceResult.data?.archive_status === 'ARCHIVED' &&
        Boolean(acceptanceResult.data?.drive_file_id),
      membershipActive: Boolean(membershipResult.data),
      serverNow,
    });
    if (decision.authorized && decision.expiresAt)
      return { authorized: true, expiresAt: decision.expiresAt, serverNow: now };
  }
  return deny('no_valid_entitlement');
}
