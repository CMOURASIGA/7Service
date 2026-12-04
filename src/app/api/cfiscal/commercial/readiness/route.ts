import { NextResponse } from 'next/server';

import { requirePermission } from '@/lib/auth/session';
import { isAppError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { assessCfiscalSandboxConfiguration } from '@/lib/cfiscal/sandbox-readiness';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

/** Private, read-only configuration inventory for authorized Access operators.
 * Never returns env values, endpoints, tokens, IDs, cookies or provider data.
 * Disabled in production, even for internal administrators.
 */
export async function GET() {
  if (process.env.NODE_ENV === 'production' && process.env.VERCEL_ENV === 'production') {
    return NextResponse.json({ error: 'sandbox_only' }, { status: 404, headers: noStore });
  }
  if (process.env.APP_ENV === 'production' || process.env.NEXT_PUBLIC_APP_ENV === 'production') {
    return NextResponse.json({ error: 'sandbox_only' }, { status: 404, headers: noStore });
  }

  try {
    const auth = await createClient();
    const { data, error } = await auth.auth.getUser();
    if (error || !data.user)
      return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStore });

    await requirePermission('clients.view');
    return NextResponse.json(assessCfiscalSandboxConfiguration(process.env), {
      status: 200,
      headers: noStore,
    });
  } catch (error) {
    if (isAppError(error) && (error.code === 'FORBIDDEN' || error.code === 'UNAUTHENTICATED')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: noStore });
    }
    return NextResponse.json({ error: 'preflight_unavailable' }, { status: 503, headers: noStore });
  }
}
