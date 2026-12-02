import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { requirePermission } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };
const tables = [
  'cfiscal_checkout_orders',
  'cfiscal_terms_versions',
  'cfiscal_terms_acceptances',
  'cfiscal_webhook_events',
  'cfiscal_license_periods',
] as const;

/**
 * Diagnóstico estritamente read-only da persistência do Access.
 * Só operador interno autorizado. Nunca lê conteúdo ou dados financeiros.
 * Não dispara pagamento, não gera pedido e não ativa licenças.
 */
export async function GET() {
  try {
    await requirePermission('clients.view');
  } catch {
    return NextResponse.json({ error: 'not_authorized' }, { status: 403, headers });
  }

  const admin = createAdminClient() as unknown as SupabaseClient;
  const checks = await Promise.all(
    tables.map(async (name) => {
      try {
        // LIMIT 0 não lê dados de clientes, mas valida a existência do recurso.
        const { error } = await admin.from(name).select('id').limit(0);
        return { table: name, available: !error };
      } catch {
        return { table: name, available: false };
      }
    }),
  );

  const schemaAvailable = checks.every((check) => check.available);
  const flags = {
    checkout: process.env.CFISCAL_CHECKOUT_ENABLED === 'true',
    archive: process.env.CFISCAL_ARCHIVE_ENABLED === 'true',
    activation: process.env.CFISCAL_LICENSE_ACTIVATION_ENABLED === 'true',
  };
  const allCommercialFlagsDisabled = !flags.checkout && !flags.archive && !flags.activation;

  return NextResponse.json(
    {
      check: 'CFISCAL_ACCESS_COMMERCIAL_READINESS',
      readOnly: true,
      noCustomerDataRead: true,
      cfiscalOwnDatabase: false,
      accessDatabase: { schemaAvailable, tables: checks },
      controls: { allCommercialFlagsDisabled, flags },
      canExecuteTransactionalTests: schemaAvailable,
      commercialGoLiveApproved: false,
    },
    { status: 200, headers },
  );
}
