import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/auth/session';
import { isAppError } from '@/lib/errors';
import { isSameBrowserOrigin } from '@/lib/auth/same-browser-origin';
import { operationPattern, runCfiscalArchiveProbe } from '@/lib/cfiscal/archive-probe';

export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

export async function POST(request: NextRequest) {
  // Hard fail in production and by default in preview. Test-only operator
  // must explicitly enable this diagnostic, separate from checkout gates.
  if (
    process.env.VERCEL_ENV === 'production' ||
    process.env.APP_ENV === 'production' ||
    process.env.NEXT_PUBLIC_APP_ENV === 'production'
  )
    return NextResponse.json(
      { error: 'archive_probe_unavailable' },
      { status: 404, headers: noStore },
    );

  if (process.env.CFISCAL_ARCHIVE_PROBE_ENABLED !== 'true')
    return NextResponse.json(
      { error: 'archive_probe_disabled' },
      { status: 503, headers: noStore },
    );

  try {
    const auth = await createClient();
    const { data, error } = await auth.auth.getUser();
    if (error || !data.user)
      return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStore });
    await requirePermission('clients.view');

    if (!isSameBrowserOrigin(request))
      return NextResponse.json({ error: 'invalid_origin' }, { status: 403, headers: noStore });

    const rawBody = await request.text();
    if (rawBody.length !== 0)
      return NextResponse.json({ error: 'empty_body_required' }, { status: 400, headers: noStore });

    const endpoint = process.env.CFISCAL_ARCHIVE_TEST_URL;
    const secret = process.env.CFISCAL_ARCHIVE_TEST_SECRET;
    const expectedFolderId = process.env.CFISCAL_ARCHIVE_TEST_FOLDER_ID;
    if (!endpoint || !secret || !expectedFolderId)
      return NextResponse.json(
        { error: 'archive_probe_not_configured' },
        { status: 503, headers: noStore },
      );

    const operationId = request.headers.get('Idempotency-Key') ?? '';
    const action = request.headers.get('X-Archive-Action') ?? 'archive';
    if (!operationPattern.test(operationId) || (action !== 'archive' && action !== 'lookup'))
      return NextResponse.json(
        { error: 'invalid_probe_operation' },
        { status: 400, headers: noStore },
      );
    const result = await runCfiscalArchiveProbe({
      endpoint,
      secret,
      expectedFolderId,
      operationId,
      owner: data.user.id,
      action,
    });
    const codes = {
      ARCHIVE_RESPONSE_VERIFIED: 200,
      ARCHIVE_UNCONFIRMED: 202,
      ARCHIVE_CONFLICT: 409,
      ARCHIVE_NOT_FOUND: 404,
    };
    return NextResponse.json(result, { status: codes[result.status], headers: noStore });
  } catch (error) {
    if (isAppError(error) && (error.code === 'FORBIDDEN' || error.code === 'UNAUTHENTICATED'))
      return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: noStore });
    // Never reflect Google, HMAC, Drive, Supabase or internal error details.
    return NextResponse.json(
      { error: 'archive_probe_unconfirmed' },
      { status: 502, headers: noStore },
    );
  }
}
