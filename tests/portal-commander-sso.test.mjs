import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
test('portal launches only central authorized Commander with no token in URL', () => {
  const page = read('src/app/meus-sistemas/page.tsx');
  const launch = read('src/features/portal/components/commander-launch-button.tsx');
  const customerPortal = read('src/features/portal/components/customer-portal.tsx');
  assert.match(customerPortal, /item\.productCode === 'COMMANDER7'/);
  assert.match(customerPortal, /item\.status === 'ACTIVE'/);
  assert.match(page, /NEXT_PUBLIC_COMMANDER_SSO_ORIGIN/);
  assert.match(launch, /supabase\.auth\.getUser\(\)/);
  // The SSO handshake uses an origin-bound postMessage, never tokens in URLs.
  assert.match(launch, /event.origin !== origin/);
  assert.match(launch, /event.source !== popup/);
  assert.match(launch, /SEVENSERVICE_CENTRAL_SESSION/);
  assert.match(launch, /popup\.postMessage/);
  assert.doesNotMatch(launch, /searchParams\.set/);
});

test('customer portal blocks future and expired grants before offering Commander', () => {
  const page = read('src/app/meus-sistemas/page.tsx');
  const endpoint = read('src/app/api/integrations/7commander/regrant-decision/route.ts');
  const shared = read('src/lib/integrations/subscription-validity.ts');
  assert.match(page, /valid_from,valid_until/);
  assert.match(page, /grantInAccessWindow/);
  assert.match(endpoint, /grantInAccessWindow/);
  assert.match(shared, /today < from/);
  assert.match(shared, /today > until/);
});
