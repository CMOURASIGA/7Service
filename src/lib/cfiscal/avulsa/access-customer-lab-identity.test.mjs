import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AccessCustomerLabIdentity } from './access-customer-lab-identity.mjs';
let time = 1000;
const login = new AccessCustomerLabIdentity({
  secret: 'lab-only-synthetic-signer-32bytes-20261211',
  clock: () => time,
  ttlMs: 1000,
  users: [
    {
      customerId: 'customer-a',
      accountId: 'acc-a',
      email: 'a@example.invalid',
      password: 'synthetic-password-a',
    },
    {
      customerId: 'customer-b',
      accountId: 'acc-b',
      email: 'b@example.invalid',
      password: 'synthetic-password-b',
    },
  ],
});
test('cliente A entra, assinatura identifica tenant e conta distinta', () => {
  const a = login.login({ email: 'a@example.invalid', password: 'synthetic-password-a' });
  const b = login.login({ email: 'b@example.invalid', password: 'synthetic-password-b' });
  assert.equal(login.resolve(a).customerId, 'customer-a');
  assert.equal(login.resolve(b).customerId, 'customer-b');
  assert.notEqual(login.resolve(a).accountId, login.resolve(b).accountId);
});
test('login admin, token alterado e credenciais incorretas não autorizam cliente', () => {
  const a = login.login({ email: 'a@example.invalid', password: 'synthetic-password-a' });
  assert.equal(login.resolve({ token: 'admin-session' }), null);
  assert.equal(login.resolve({ token: a.token + 'tampered' }), null);
  assert.throws(
    () => login.login({ email: 'b@example.invalid', password: 'wrong-password' }),
    /credenciais_invalidas/,
  );
});
test('sessão expirada e sem segredo válido falha fechada', () => {
  const a = login.login({ email: 'a@example.invalid', password: 'synthetic-password-a' });
  time = 2000;
  assert.equal(login.resolve(a), null);
  assert.throws(() => new AccessCustomerLabIdentity({ secret: 'short' }), /segredo_local_invalido/);
  time = 1000;
});
