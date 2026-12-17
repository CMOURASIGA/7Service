import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export const database = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;
export const ledger = 'cfiscal_pix_avulso';

export function settings() {
  const e = process.env;
  const origin = e.CFISCAL_ORIGIN;
  const collector = e.CFISCAL_MP_COLLECTOR;
  const secret = e.CFISCAL_MP_WEBHOOK_SECRET;
  const token = e.CFISCAL_MP_TOKEN;
  if (
    e.VERCEL_ENV !== 'production' ||
    !origin ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin ||
    !collector ||
    !/^[1-9]\d+$/.test(collector) ||
    !secret ||
    !token ||
    !e.CFISCAL_RTC_TOKEN ||
    !e.CFISCAL_RTC_ORIGIN?.startsWith('https://') ||
    new URL(e.CFISCAL_RTC_ORIGIN).origin !== e.CFISCAL_RTC_ORIGIN ||
    new URL(e.CFISCAL_RTC_ORIGIN).hostname.includes('cfiscal-preview')
  )
    throw Error('inactive');
  return { origin, collector, secret, token };
}

export async function mercado(path: string, key?: string, body?: object) {
  const res = await fetch('https://api.mercadopago.com' + path, {
    method: key ? 'POST' : 'GET',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: 'Bearer ' + settings().token,
      'Content-Type': 'application/json',
      ...(key ? { 'X-Idempotency-Key': key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw Error('provider');
  return res.json();
}

export function validCnpj(value: string) {
  if (!/^\d{14}$/.test(value) || /^(\d)\1+$/.test(value)) return false;
  for (const n of [12, 13]) {
    const sum = [...value.slice(0, n)].reduce(
      (s, d, i) => s + Number(d) * (((n - i - 1) % 8) + 2),
      0,
    );
    const remainder = sum % 11;
    if ((remainder < 2 ? 0 : 11 - remainder) !== Number(value[n])) return false;
  }
  return true;
}

export async function currentCustomer() {
  const auth = await createClient();
  const {
    data: { user },
    error,
  } = await auth.auth.getUser();
  if (error || !user?.email_confirmed_at || !user.email) return null;
  const { data, error: failed } = await auth
    .from('identities')
    .select('id,email,status')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (failed || data?.status !== 'ACTIVE' || data.email.toLowerCase() !== user.email.toLowerCase())
    return null;
  return data;
}

export async function findIdentity(db: SupabaseClient, email: string) {
  const { data, error } = await db
    .from('identities')
    .select('id,status,auth_user_id,email')
    .ilike(
      'email',
      email.replace(/[\\%_*]/g, (char) => '\\' + char),
    )
    .maybeSingle();
  if (
    error ||
    (data &&
      (data.email.toLowerCase() !== email ||
        !['ACTIVE', 'PENDING_INVITE'].includes(data.status) ||
        (data.status === 'ACTIVE' && !data.auth_user_id)))
  )
    throw Error('identity');
  return data;
}

export async function deliver(id: string, email: string, payment: string) {
  const db = database();
  let identity = await findIdentity(db, email);
  if (!identity) {
    const created = await db
      .from('identities')
      .insert({
        first_name: 'Cliente',
        last_name: 'CFiscal',
        email,
        client_id: null,
        status: 'PENDING_INVITE',
      })
      .select('id,status,auth_user_id,email')
      .single();
    if (!created.data || created.error) throw Error('retry');
    identity = created.data;
  }
  if (!identity || !['PENDING_INVITE', 'ACTIVE'].includes(identity.status)) throw Error('blocked');
  if (!identity.auth_user_id && identity.status === 'PENDING_INVITE') {
    const invitation = await db.auth.admin.inviteUserByEmail(email, {
      redirectTo: settings().origin + '/aceitar-convite',
    });
    const user = invitation.data.user;
    if (invitation.error || !user || user.email?.toLowerCase() !== email) throw Error('invite');
    const linked = await db
      .from('identities')
      .update({ auth_user_id: user.id })
      .eq('id', identity.id)
      .eq('email', identity.email)
      .eq('status', 'PENDING_INVITE')
      .is('auth_user_id', null)
      .select('id')
      .single();
    if (linked.error) throw Error('link');
  } else if (!identity.auth_user_id) throw Error('unlinked');
  const paid = await db
    .from(ledger)
    .update({ status: 'paid', identity_id: identity.id })
    .eq('id', id)
    .eq('email', email)
    .eq('payment', payment)
    .eq('status', 'pending')
    .select('id')
    .single();
  if (paid.error) throw Error('settlement');
}
