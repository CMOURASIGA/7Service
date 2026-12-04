import { describe, expect, it } from 'vitest';

import { assessCfiscalSandboxConfiguration } from './sandbox-readiness';

const complete = {
  CFISCAL_GOOGLE_ARCHIVE_URL: 'https://script.google.com/macros/s/AKfycbytrustedtestid/exec',
  CFISCAL_GOOGLE_ARCHIVE_SECRET: 'x'.repeat(64),
  MERCADOPAGO_ACCESS_TOKEN_TEST: 'masked-test-token',
  CFISCAL_MP_APPLICATION_ID: 'synthetic-app',
  CFISCAL_MP_SELLER_ID_TEST: 'synthetic-seller',
  MERCADOPAGO_WEBHOOK_SECRET_TEST: 'masked-webhook-secret',
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'synthetic-anon',
  SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
  CFISCAL_CHECKOUT_MODE: 'test',
  CFISCAL_CHECKOUT_ENABLED: 'true',
  CFISCAL_ARCHIVE_ENABLED: 'true',
  CFISCAL_LICENSE_ACTIVATION_ENABLED: 'true',
};

describe('CFiscal sandbox readiness never authorizes payment', () => {
  it('distinguishes configured from externally verified', () => {
    const result = assessCfiscalSandboxConfiguration(complete);
    expect(result.status).toBe('CONFIGURED_UNVERIFIED');
    expect(result.externallyVerified).toBe(false);
    expect(JSON.stringify(result)).not.toContain('masked');
    expect(JSON.stringify(result)).not.toContain('trustedtestid');
  });

  it('blocks missing archive configuration without inventing an archive success', () => {
    const result = assessCfiscalSandboxConfiguration({
      ...complete,
      CFISCAL_GOOGLE_ARCHIVE_URL: undefined,
    });
    expect(result.status).toBe('BLOCKED');
    expect(result.checks.archive).toEqual({
      configured: false,
      reason: 'archive_not_configured',
    });
  });

  it('blocks payment configuration or disabled gates', () => {
    const result = assessCfiscalSandboxConfiguration({
      ...complete,
      MERCADOPAGO_WEBHOOK_SECRET_TEST: undefined,
      CFISCAL_LICENSE_ACTIVATION_ENABLED: 'false',
    });
    expect(result.status).toBe('BLOCKED');
    expect(result.checks.webhook.configured).toBe(false);
    expect(result.checks.gates.licenseActivationEnabled).toBe(false);
  });

  it('rejects an untrusted archive target without exposing its contents', () => {
    const result = assessCfiscalSandboxConfiguration({
      ...complete,
      CFISCAL_GOOGLE_ARCHIVE_URL: 'https://script.google.com.bad.example/macros/s/foo/exec',
    });
    expect(result.checks.archive).toEqual({
      configured: false,
      reason: 'archive_endpoint_not_trusted',
    });
  });
});
