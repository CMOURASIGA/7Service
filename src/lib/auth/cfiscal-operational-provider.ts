import 'server-only';

import { createClient } from '@/lib/supabase/server';

// Operational Access client contract: exactly the same SSR client as
// /entrar and /api/auth/internal-access, but WITHOUT internal/admin authorization.
// It does not create a separate password database or use service-role access.
const localHost = new Set(['127.0.0.1', 'localhost', '[::1]']);
const syntheticEmail = (value: string) =>
  typeof value === 'string' && /^[^\s@]+@[^\s@]+\.invalid$/i.test(value.trim());

export function assertCfiscalOperationalAccessLabConfig(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.CFISCAL_ACCESS_OPERATIONAL_AUTH_ENABLED !== 'true')
    throw Error('cfiscal_operational_auth_disabled');
  if (
    env.CFISCAL_AVULSA_WEB_LAB_ENABLED !== 'true' ||
    env.NODE_ENV === 'production' ||
    env.APP_ENV === 'production' ||
    env.NEXT_PUBLIC_APP_ENV === 'production' ||
    env.VERCEL ||
    env.VERCEL_ENV
  )
    throw Error('cfiscal_operational_auth_lab_only');
  const rawUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!rawUrl) throw Error('access_auth_local_url_missing');
  let authUrl: URL;
  try {
    authUrl = new URL(rawUrl);
  } catch {
    throw Error('access_auth_local_url_invalid');
  }
  // Never let Next's original createClient() connect to a cloud Supabase project.
  if (
    authUrl.protocol !== 'http:' ||
    !localHost.has(authUrl.hostname) ||
    !authUrl.port ||
    authUrl.username ||
    authUrl.password ||
    authUrl.search ||
    authUrl.hash ||
    authUrl.pathname !== '/'
  )
    throw Error('access_auth_remote_or_nonlocal_denied');
  if (
    !env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY.length < 8
  )
    throw Error('access_auth_local_anon_key_missing');
}

/**
 * Adapter callable from a Next.js server request with its own SSR cookies.
 * Authentication is performed by the ORIGINAL Access Supabase SSR client.
 * The CFiscal rights bridge remains responsible for checked auth_user_id ->
 * customer_id authorization. Never use requirePermission(), internal_users or
 * Supabase admin/service role to grant a customer entitlement.
 *
 * Passing a JWT to getUser() always asks the Auth service to validate it;
 * no JWT decoding or browser-supplied email is trusted for entitlements.
 */
export async function createCfiscalOperationalAccessProvider() {
  assertCfiscalOperationalAccessLabConfig();
  const client = await createClient();

  return {
    getUser(accessToken: string) {
      if (typeof accessToken !== 'string' || !accessToken) {
        return Promise.resolve({ data: { user: null }, error: { message: 'missing_token' } });
      }
      return client.auth.getUser(accessToken);
    },
    signInWithPassword({ email, password }: { email: string; password: string }) {
      if (!syntheticEmail(email) || typeof password !== 'string')
        return Promise.resolve({ data: { session: null }, error: { message: 'lab_only' } });
      // Same auth method as src/app/entrar/page.tsx.
      return client.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
    },
    async createInvitedUser({ email, password }: { email: string; password: string }) {
      if (!syntheticEmail(email) || typeof password !== 'string' || password.length < 12)
        return { data: { user: null }, error: { message: 'lab_only' } };
      // Public, unprivileged signup. NOT admin.createUser() and no copied password.
      // A local Auth service must explicitly confirm the synthetic email through
      // its local-only confirmation/mailbox flow. Otherwise fail closed.
      const result = await client.auth.signUp({
        email: email.trim().toLowerCase(),
        password,
      });
      if (result.error || !result.data.user?.email_confirmed_at)
        return {
          data: { user: null },
          error: { message: 'access_local_email_confirmation_required' },
        };
      return { data: { user: result.data.user }, error: null };
    },
  };
}
