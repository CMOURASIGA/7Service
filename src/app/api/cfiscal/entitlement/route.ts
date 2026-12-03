import { NextResponse } from 'next/server';

import { resolveCfiscalAccess } from '@/lib/cfiscal/entitlement-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };

/** Consulta autenticada, fail-closed, sem dados fiscais ou dados de pagamento. */
export async function GET() {
  const decision = await resolveCfiscalAccess();
  if (!decision.authorized)
    return NextResponse.json(
      { authorized: false, reason: decision.reason, serverNow: decision.serverNow },
      { status: decision.httpStatus, headers: noStore },
    );
  return NextResponse.json(
    {
      authorized: true,
      product: 'CFISCAL',
      plan: 'CFISCAL-7D',
      multipleAnalyzedCompanies: true,
      expiresAt: decision.expiresAt,
      serverNow: decision.serverNow,
    },
    { status: 200, headers: noStore },
  );
}
