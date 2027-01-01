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
  const applicationId = e.CFISCAL_MP_APPLICATION_ID;
  const token = e.CFISCAL_MP_TOKEN;
  if (
    e.VERCEL_ENV !== 'production' ||
    !origin ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin ||
    !collector ||
    !/^[1-9]\d+$/.test(collector) ||
    !secret ||
    !applicationId ||
    !/^[1-9]\d+$/.test(applicationId) ||
    !token?.startsWith('APP_USR-')
  )
    throw Error('inactive');
  return { origin, collector, applicationId, secret, token };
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

export async function prepareGuestIdentity(): Promise<boolean> {
  const client = (await createClient()) as unknown as SupabaseClient;
  const { data, error } = await client.rpc('cfiscal_prepare_guest_identity', { p_pending: false });
  return !error && data === true;
}

export async function claimSettled(id: string): Promise<boolean> {
  const client = (await createClient()) as unknown as SupabaseClient;
  const { data, error } = await client.rpc('cfiscal_claim_settled_order', { p_order: id });
  if (error) throw Error('claim');
  return data === true;
}

export async function deliver(id: string, identityId: string, cnpj: string, payment: string) {
  const db = database();
  const paid = await db
    .from(ledger)
    .update({ status: 'paid' })
    .eq('id', id)
    .eq('identity_id', identityId)
    .eq('cnpj', cnpj)
    .eq('payment', payment)
    .eq('status', 'pending')
    .select('id')
    .single();
  if (paid.error) throw Error('settlement');
}
