import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCfiscalLabWeb, createDefaultCfiscalLabIdentity } from './cfiscal-lab-web.mjs';
import {
  AccessCustomerContractBridge,
  DisposableAccessAuthContract,
} from './access-auth-contract-bridge.mjs';
const url = process.env.CFISCAL_AVULSA_LAB_PG_URL;
if (!url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname))
  throw Error('postgres_lab_obrigatorio_sem_skip');
const cnpj = '00000000000191';
let pool, app, auth, bridge, mailbox, approved;
async function api(cookie, action, body = {}) {
  const r = await fetch(app.baseUrl + '/api/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  return {
    status: r.status,
    data: await r.json(),
    cookie: r.headers.get('set-cookie')?.split(';')[0],
  };
}
async function paid(customerId, email, n = cnpj) {
  const id = randomUUID(),
    txid = 'lab-' + id;
  await pool.query(
    'INSERT INTO cfiscal_avulsa_lab.orders(id,customer_id,email,cnpj,txid) VALUES($1,$2,$3,$4,$5)',
    [id, customerId, email, n, txid],
  );
  approved.add('credit-' + id);
  await app.service.settle({
    orderId: id,
    creditId: 'credit-' + id,
    txid,
    amountCents: 1500,
    source: 'psp_sandbox',
    creditedAt: new Date().toISOString(),
  });
  return id;
}
before(async () => {
  process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED = 'true';
  const { Pool } = await import('pg');
  pool = new Pool({ connectionString: url, max: 6 });
  const sql = await readFile(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '../../../../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
    ),
    'utf8',
  );
  await pool.query(sql);
  await pool.query(`TRUNCATE cfiscal_avulsa_lab.access_customer_links,
 cfiscal_avulsa_lab.audit,cfiscal_avulsa_lab.customer_accounts,cfiscal_avulsa_lab.outbox,
 cfiscal_avulsa_lab.invites,cfiscal_avulsa_lab.reports,cfiscal_avulsa_lab.receipts,
 cfiscal_avulsa_lab.rights,cfiscal_avulsa_lab.credits,cfiscal_avulsa_lab.orders
 RESTART IDENTITY CASCADE`);
  auth = new DisposableAccessAuthContract();
  mailbox = [];
  approved = new Set();
  bridge = new AccessCustomerContractBridge({ pool, auth, mailbox });
  app = await createCfiscalLabWeb({
    pool,
    identity: createDefaultCfiscalLabIdentity(),
    accessBridge: bridge,
    mailbox,
    bankApproved: approved,
    engineEvaluator: async () => ({
      status: 'engine_unavailable',
      reason: 'motor_somente_na_ci_JDK25',
    }),
  });
});
after(async () => {
  await app?.close();
  await pool?.end();
  delete process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED;
});
test('cliente convidado autentica pelo contrato getUser, senha só no provedor, direito e reconsulta sem PIX', async () => {
  const email = 'new-contract@example.invalid',
    customerId = 'client-new-stable';
  await paid(customerId, email);
  const issued = await bridge.issue({ customerId, email, cnpj });
  assert.equal(issued.next, 'invite_local_outbox');
  const token = mailbox.find((m) => m.email === email).token;
  assert.equal((await api(null, 'order', { cnpj })).status, 401);
  assert.notEqual(
    (await api(null, 'signup', { email, inviteToken: token, password: 'short' })).status,
    201,
  );
  const wrong = await api(null, 'signup', {
    email: 'spoof@example.invalid',
    inviteToken: token,
    password: 'Password-For-Test-2026',
  });
  assert.notEqual(wrong.status, 201);
  const signup = await api(null, 'signup', {
    email,
    inviteToken: token,
    password: 'Password-For-Test-2026',
  });
  assert.equal(signup.status, 201);
  assert.equal(signup.data.role, 'customer');
  assert.notEqual(
    (await api(null, 'signup', { email, inviteToken: token, password: 'Password-Other-2026' }))
      .status,
    201,
  );
  const login = await api(null, 'login', { email, password: 'Password-For-Test-2026' });
  assert.equal(login.status, 200);
  assert.ok(login.cookie);
  const free = await api(login.cookie, 'order', {
    cnpj: '00.000.000/0001-91',
    customerId: 'other-user',
    email: 'spoof@example.invalid',
  });
  assert.equal(free.status, 200);
  assert.equal(free.data.amountCents, 0);
  assert.equal(free.data.status, 'authorized');
  const report = await api(login.cookie, 'report', {
    cnpj,
    competence: '2027-03',
    sampleId: '101',
  });
  assert.equal(report.data.status, 'engine_unavailable');
  assert.equal(report.data.report, null);
  assert.equal(
    (
      await api(login.cookie, 'report', {
        cnpj: '00000000000272',
        competence: '2027-03',
        sampleId: '201',
      })
    ).status,
    403,
  );
  const links = await pool.query(
    'SELECT auth_user_id,customer_id FROM cfiscal_avulsa_lab.access_customer_links',
  );
  assert.equal(links.rowCount, 1);
  assert.equal(links.rows[0].customer_id, customerId);
  const passwords = await pool.query(
    'SELECT COUNT(*)::int AS total FROM cfiscal_avulsa_lab.customer_accounts',
  );
  assert.equal(passwords.rows[0].total, 0);
  const orders = await pool.query(
    'SELECT COUNT(*)::int AS total FROM cfiscal_avulsa_lab.orders WHERE customer_id=$1',
    [customerId],
  );
  assert.equal(orders.rows[0].total, 1);
  assert.equal((await bridge.issue({ customerId, email, cnpj })).next, 'login_existing');
});
test('conta Access preexistente liga pelo id verificado do provedor e não herda outro CNPJ', async () => {
  const email = 'existing-contract@example.invalid',
    customerId = 'client-existing-stable';
  auth.createInvitedUser({ email, password: 'Existing-Pass-2026-123' });
  await paid(customerId, email);
  const login = await api(null, 'login', { email, password: 'Existing-Pass-2026-123' });
  assert.equal(login.status, 200);
  const status = await api(login.cookie, 'status', { cnpj });
  assert.equal(status.data.status, 'authorized');
  const free = await api(login.cookie, 'order', { cnpj });
  assert.equal(free.data.amountCents, 0);
  assert.equal(
    (
      await api(login.cookie, 'report', {
        cnpj: '00000000000272',
        competence: '2027-03',
        sampleId: '201',
      })
    ).status,
    403,
  );
  assert.equal((await bridge.issue({ customerId, email, cnpj })).next, 'login_existing');
});
test('outra identidade Access mesmo CNPJ sem direito, e token forjado não concedem acesso', async () => {
  auth.createInvitedUser({
    email: 'outsider-contract@example.invalid',
    password: 'Outsider-Pass-2026-123',
  });
  const outsider = await api(null, 'login', {
    email: 'outsider-contract@example.invalid',
    password: 'Outsider-Pass-2026-123',
  });
  assert.notEqual(outsider.status, 200);
  const admin = await api('cfiscal_lab_session=admin-token', 'status', { cnpj });
  assert.equal(admin.status, 401);
  const verified = auth.signInWithPassword({
    email: 'new-contract@example.invalid',
    password: 'Password-For-Test-2026',
  });
  assert.ok(verified.data.session.access_token);
  const original = auth.getUser.bind(auth);
  auth.getUser = () => ({
    data: {
      user: { id: 'admin-fake', email: 'new-contract@example.invalid', email_confirmed: false },
    },
  });
  assert.equal(await bridge.resolve({ token: verified.data.session.access_token }), null);
  auth.getUser = original;
});
test('convite expirado e repetido não criam vínculo Access', async () => {
  const email = 'expired-contract@example.invalid',
    customerId = 'client-expired-stable';
  await paid(customerId, email);
  await bridge.issue({ customerId, email, cnpj });
  const token = mailbox.find((m) => m.email === email).token;
  await pool.query(
    "UPDATE cfiscal_avulsa_lab.invites SET expires_at=now()-interval '1 second' WHERE customer_id=$1",
    [customerId],
  );
  assert.notEqual(
    (
      await api(null, 'signup', {
        email,
        inviteToken: token,
        password: 'Expired-Password-2026-123',
      })
    ).status,
    201,
  );
  const q = await pool.query(
    'SELECT * FROM cfiscal_avulsa_lab.access_customer_links WHERE customer_id=$1',
    [customerId],
  );
  assert.equal(q.rowCount, 0);
});
