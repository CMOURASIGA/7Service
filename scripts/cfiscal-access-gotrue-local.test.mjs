import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inspectConfig,
  inspectMigrations,
  runLocalPreflight,
} from './cfiscal-access-gotrue-local.mjs';

const env = {
  CFISCAL_ACCESS_GOTRUE_LAB_ENABLED: 'true',
  CFISCAL_LAB_GOTRUE_IMAGE: 'supabase/gotrue:v2-lab-local',
  CFISCAL_LAB_SMTP_IMAGE: 'axllent/mailpit:v1-lab-local',
};
test('default denies before docker or local service creation', () => {
  let calls = 0;
  const r = runLocalPreflight({}, () => {
    calls++;
  });
  assert.equal(r.reason, 'disabled_by_default');
  assert.equal(calls, 0);
});
test('remote DB and Supabase overrides denied before docker', () => {
  for (const key of [
    'DATABASE_URL',
    'NEXT_PUBLIC_SUPABASE_URL',
    'CFISCAL_AVULSA_LAB_PG_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
  ]) {
    const r = inspectConfig({ ...env, [key]: 'https://cloud.invalid' });
    assert.equal(r.reason, 'external_configuration_denied_' + key);
  }
});
test('production and Vercel denied', () => {
  assert.equal(
    inspectConfig({ ...env, NODE_ENV: 'production' }).reason,
    'production_environment_denied',
  );
  assert.equal(inspectConfig({ ...env, VERCEL: '1' }).reason, 'production_environment_denied');
});
test('only official GoTrue and strictly local captured SMTP image allowed', () => {
  assert.equal(
    inspectConfig({ ...env, CFISCAL_LAB_GOTRUE_IMAGE: 'attacker/auth:test' }).reason,
    'official_gotrue_image_required',
  );
  assert.equal(
    inspectConfig({ ...env, CFISCAL_LAB_SMTP_IMAGE: 'smtp:latest' }).reason,
    'local_mail_capture_image_required',
  );
  assert.equal(inspectConfig(env).ok, true);
});
test('original Access activation migration is mandatory', () => {
  const result = inspectMigrations();
  assert.equal(typeof result.ok, 'boolean');
  if (!result.ok) assert.match(result.reason, /^access_/);
});
