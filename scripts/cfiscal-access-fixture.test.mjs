import assert from 'node:assert/strict';
import test from 'node:test';
import { validInvitation } from './cfiscal-access-browser-fixture.mjs';
const base = 'http://127.0.0.1:54381/verify?type=invite&token=synthetic&redirect_to=';
const local = 'http://127.0.0.1:54384/aceitar-convite';
test('accepts only the invite token for this local portal', () => {
  assert.equal(new URL(validInvitation(base + encodeURIComponent(local))).pathname, '/verify');
});
test('rejects public origins, recovery, empty token and redirects outside the portal', () => {
  const good = base + encodeURIComponent(local);
  for (const raw of [
    base + encodeURIComponent('https://portal.consultservices.com.br/aceitar-convite'),
    good.replace('127.0.0.1', 'example.invalid'),
    good.replace('type=invite', 'type=recovery'),
    good.replace('token=synthetic', 'token='),
    good.replace('/verify', '/other'),
  ]) {
    assert.throws(() => validInvitation(raw), /invalid_local_invitation/);
  }
});
