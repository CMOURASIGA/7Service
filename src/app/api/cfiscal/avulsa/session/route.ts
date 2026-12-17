import { NextResponse } from 'next/server';
import { Pool } from 'pg';

import {
  assertCfiscalOperationalAccessLabConfig,
  createCfiscalOperationalAccessProvider,
} from '@/lib/auth/cfiscal-operational-provider';
// JS bridge from the already approved isolated commercial contract.
import { AccessCustomerContractBridge } from '@/lib/cfiscal/avulsa/access-auth-contract-bridge.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers });

function localDisposableDatabase() {
  const raw = process.env.CFISCAL_AVULSA_LAB_PG_URL;
  if (!raw) throw Error('cfiscal_disposable_pg_missing');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Error('cfiscal_disposable_pg_invalid');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:')
    throw Error('cfiscal_pg_protocol_denied');
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    !url.port ||
    url.pathname !== '/cfiscal_avulsa_disposable' ||
    url.search ||
    url.hash
  )
    throw Error('cfiscal_operational_pg_must_be_local_disposable');
  return raw;
}

async function run(request: Request, link: boolean) {
  try {
    // Gating always precedes creating a connection or reading a session.
    assertCfiscalOperationalAccessLabConfig();
    const connectionString = localDisposableDatabase();
    const cnpj = new URL(request.url).searchParams.get('cnpj')?.replace(/\D/g, '');
    if (!cnpj || !/^\d{14}$/.test(cnpj)) return json({ error: 'cnpj_invalido' }, 400);

    // The original Access Next SSR client owns the cookies of THIS request.
    const provider = await createCfiscalOperationalAccessProvider();
    const principal = await provider.getVerifiedRequestIdentity();
    if (!principal.token || !principal.user?.id) return json({ authorized: false }, 401);

    const pool = new Pool({
      connectionString,
      max: 2,
      connectionTimeoutMillis: 1200,
      idleTimeoutMillis: 500,
    });
    try {
      const bridge = new AccessCustomerContractBridge({ pool, auth: provider, mailbox: [] });
      if (link) await bridge.linkExisting({ token: principal.token });
      const identity = await bridge.resolve({ token: principal.token });
      if (!identity || identity.accountId !== principal.user.id)
        return json({ authorized: false }, 403);
      const rights = await pool.query(
        `SELECT r.order_id FROM cfiscal_avulsa_lab.rights r
         WHERE r.customer_id=$1 AND r.cnpj=$2 LIMIT 1`,
        [identity.customerId, cnpj],
      );
      if (rights.rowCount !== 1)
        return json({ authorized: true, consultation: 'not_paid', amountCents: 1500 });
      return json({
        authorized: true,
        consultation: 'paid',
        amountCents: 0,
        orderId: rights.rows[0].order_id,
        role: 'customer',
      });
    } finally {
      await pool.end();
    }
  } catch (error) {
    // No details in HTTP. Tests may inspect a sanitized error class only.
    if (process.env.VITEST === 'true')
      console.error(
        'CFISCAL_REQUEST_TEST_ERROR',
        error instanceof Error ? error.message : 'unknown',
      );
    return json({ authorized: false }, 503);
  }
}

// GET never creates a customer link, orders or rights.
// POST links an already ACTIVE Access identity only to its existing paid owner.
export async function GET(request: Request) {
  return run(request, false);
}
export async function POST(request: Request) {
  return run(request, true);
}
