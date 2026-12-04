import { NextRequest, NextResponse } from 'next/server';

import { parseCfiscalOperation } from '@/lib/cfiscal/commercial-operation';
import { resolveCfiscalAccess } from '@/lib/cfiscal/entitlement-server';
import { isSameBrowserOrigin } from '@/lib/auth/same-browser-origin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

/**
 * Access é autoridade para cada operação comercial.
 * Os valores e XMLs do cliente nunca trafegam para este endpoint.
 * Uma resposta 200 permite executar no browser a operação solicitada,
 * mas nunca autoriza endpoints comerciais subsequentes sem nova checagem.
 */
export async function POST(request: NextRequest) {
  const decision = await resolveCfiscalAccess();
  if (!decision.authorized) {
    return NextResponse.json(
      { authorized: false, reason: decision.reason },
      { status: decision.httpStatus, headers },
    );
  }

  // Cookies de sessao nao podem ser usados para executar operacoes de outro origin.
  if (request.headers.has('origin') && !isSameBrowserOrigin(request)) {
    return NextResponse.json({ error: 'invalid_origin' }, { status: 403, headers });
  }

  const contentType = request.headers.get('content-type') || '';
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return NextResponse.json({ error: 'json_required' }, { status: 415, headers });
  }
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > 256)) {
    return NextResponse.json({ error: 'invalid_request' }, { status: 413, headers });
  }

  const raw = await request.text().catch(() => '');
  if (new TextEncoder().encode(raw).length > 256) {
    return NextResponse.json({ error: 'invalid_request' }, { status: 413, headers });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400, headers });
  }
  const operation = parseCfiscalOperation(payload);
  if (!operation) {
    return NextResponse.json({ error: 'operation_not_allowed' }, { status: 400, headers });
  }
  return NextResponse.json(
    { authorized: true, operation, expiresAt: decision.expiresAt },
    { status: 200, headers },
  );
}
