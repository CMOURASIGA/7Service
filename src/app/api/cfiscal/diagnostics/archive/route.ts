import { randomUUID } from 'node:crypto';

import { NextResponse } from 'next/server';

import { requirePermission } from '@/lib/auth/session';
import { getCfiscalReceiptHash, uploadCfiscalTermsReceipt } from '@/lib/cfiscal/drive-archive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };

/**
 * Diagnostic-only: protected by an active Access internal operator and
 * explicitly limited to test mode. No Supabase commercial tables, checkout,
 * real identity or customer data. Creates a synthetic archive receipt.
 * The owner may delete this disposable test document from Google Drive.
 */
export async function POST() {
  if (process.env.CFISCAL_CHECKOUT_MODE !== 'test') {
    return NextResponse.json({ error: 'test_mode_only' }, { status: 503, headers });
  }
  try {
    await requirePermission('clients.view');
  } catch {
    return NextResponse.json({ error: 'not_authorized' }, { status: 403, headers });
  }

  const endpoint = process.env.CFISCAL_GOOGLE_ARCHIVE_URL;
  const secret = process.env.CFISCAL_GOOGLE_ARCHIVE_SECRET;
  if (!endpoint || !secret || secret.length < 32) {
    return NextResponse.json({ error: 'archive_not_configured' }, { status: 503, headers });
  }

  const receipt = {
    orderId: randomUUID(),
    identityId: randomUUID(),
    termsVersionId: randomUUID(),
    termsSha256: 'a'.repeat(64),
    contractAccepted: true as const,
    risksAcknowledged: true as const,
    acceptedAt: new Date().toISOString(),
  };
  try {
    const expectedHash = getCfiscalReceiptHash(receipt);
    const { fileId } = await uploadCfiscalTermsReceipt({
      receipt,
      expectedHash,
      endpoint,
      secret,
    });
    return NextResponse.json(
      {
        ok: true,
        testOnly: true,
        fileId,
        filename: 'CFISCAL-ACEITE-' + receipt.orderId.toLowerCase() + '.json',
        receiptSha256: expectedHash,
        manualCleanupRequired: true,
        paymentsEnabled: false,
      },
      { status: 201, headers },
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: 'archive_diagnostic_failed',
      },
      { status: 503, headers },
    );
  }
}
