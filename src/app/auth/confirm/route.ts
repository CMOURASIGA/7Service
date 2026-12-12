import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const code = params.get('code');
  const tokenHash = params.get('token_hash');
  const type = params.get('type');
  // Never honor an arbitrary redirect URL from the email.
  const destination = type === 'recovery' ? '/redefinir-senha' : '/aceitar-convite';
  // Next dev can canonicalize its own URL to localhost. The disposable
  // CFiscal lab uses a fixed numeric loopback origin for Auth cookies.
  const lab =
    process.env.CFISCAL_ACCESS_GOTRUE_LAB_ENABLED === 'true' &&
    process.env.NODE_ENV === 'development' &&
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.APP_ENV === 'development' &&
    process.env.NEXT_PUBLIC_APP_ENV === 'development' &&
    process.env.NEXT_PUBLIC_SUPABASE_URL === 'http://127.0.0.1:54381' &&
    request.nextUrl.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(request.nextUrl.hostname) &&
    request.nextUrl.port === '54384';
  const redirectOrigin = lab ? 'http://127.0.0.1:54384' : request.url;
  const fail = () =>
    NextResponse.redirect(new URL('/login?auth_error=invalid_link', redirectOrigin));
  if (!code && (!tokenHash || !['invite', 'recovery'].includes(type ?? ''))) return fail();

  const supabase = await createClient();
  const { error } = code
    ? await supabase.auth.exchangeCodeForSession(code)
    : await supabase.auth.verifyOtp({
        token_hash: tokenHash!,
        type: type as 'invite' | 'recovery',
      });
  if (error) return fail();
  return NextResponse.redirect(new URL(destination, redirectOrigin));
}
