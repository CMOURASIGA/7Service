import { checkCfiscalArchiveReadiness } from './drive-archive';

/**
 * Administrative configuration-only preflight. Never pings providers, reads
 * financial records, or activates payments/licenses. A configured sandbox
 * must still undergo external, segregated end-to-end homologation.
 */
export type SandboxConfiguration = {
  status: 'CONFIGURED_UNVERIFIED' | 'BLOCKED';
  environment: 'non_production';
  checks: {
    archive: { configured: boolean; reason: string | null };
    mercadoPago: { configured: boolean };
    webhook: { configured: boolean };
    database: { configured: boolean };
    gates: {
      checkoutTestMode: boolean;
      checkoutEnabled: boolean;
      archiveEnabled: boolean;
      licenseActivationEnabled: boolean;
    };
  };
  externallyVerified: false;
};

export function assessCfiscalSandboxConfiguration(
  env: Record<string, string | undefined>,
): SandboxConfiguration {
  const archive = checkCfiscalArchiveReadiness({
    endpoint: env.CFISCAL_GOOGLE_ARCHIVE_URL,
    secret: env.CFISCAL_GOOGLE_ARCHIVE_SECRET,
  });
  const mercadoPago = Boolean(
    env.MERCADOPAGO_ACCESS_TOKEN_TEST &&
    env.CFISCAL_MP_APPLICATION_ID &&
    env.CFISCAL_MP_SELLER_ID_TEST,
  );
  const webhook = Boolean(env.MERCADOPAGO_WEBHOOK_SECRET_TEST);
  const database = Boolean(
    env.NEXT_PUBLIC_SUPABASE_URL &&
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY &&
    env.SUPABASE_SERVICE_ROLE_KEY,
  );
  const gates = {
    checkoutTestMode: env.CFISCAL_CHECKOUT_MODE === 'test',
    checkoutEnabled: env.CFISCAL_CHECKOUT_ENABLED === 'true',
    archiveEnabled: env.CFISCAL_ARCHIVE_ENABLED === 'true',
    licenseActivationEnabled: env.CFISCAL_LICENSE_ACTIVATION_ENABLED === 'true',
  };
  // Readiness is a configuration inventory, not permission to collect money.
  const complete =
    archive.ready && mercadoPago && webhook && database && Object.values(gates).every(Boolean);
  return {
    status: complete ? 'CONFIGURED_UNVERIFIED' : 'BLOCKED',
    environment: 'non_production',
    checks: {
      archive: {
        configured: archive.ready,
        reason: archive.ready ? null : archive.reason,
      },
      mercadoPago: { configured: mercadoPago },
      webhook: { configured: webhook },
      database: { configured: database },
      gates,
    },
    externallyVerified: false,
  };
}
