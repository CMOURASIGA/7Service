import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createCfiscalLabWeb, createDefaultCfiscalLabIdentity } from './cfiscal-lab-web.mjs';

const url = process.env.CFISCAL_AVULSA_LAB_PG_URL;
if (!url || !['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname))
  throw Error('postgres_descartavel_obrigatorio_sem_skip');
let pool, app, mailbox, approved, identity;
const cnpj = '00000000000191';
async function api(cookie, action, payload = {}) {
  const r = await fetch(app.baseUrl + '/api/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(payload),
  });
  return {
    status: r.status,
    data: await r.json(),
    cookie: r.headers.get('set-cookie')?.split(';')[0],
  };
}
async function seedOrder(customerId, email, cnpjToPay = cnpj) {
  const id = randomUUID(),
    txid = 'lab-' + id;
  await pool.query(
    `INSERT INTO cfiscal_avulsa_lab.orders(id,customer_id,email,cnpj,txid) VALUES($1,$2,$3,$4,$5)`,
    [id, customerId, email, cnpjToPay, txid],
  );
  const creditId = 'sandbox-' + id;
  approved.add(creditId);
  await app.service.settle({
    orderId: id,
    creditId,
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
  pool = new Pool({ connectionString: url });
  await pool.query(
    await readFile(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../../../../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
      ),
      'utf8',
    ),
  );
  await pool.query(`TRUNCATE cfiscal_avulsa_lab.audit,cfiscal_avulsa_lab.customer_accounts,
    cfiscal_avulsa_lab.outbox,cfiscal_avulsa_lab.invites,cfiscal_avulsa_lab.reports,
    cfiscal_avulsa_lab.receipts,cfiscal_avulsa_lab.rights,cfiscal_avulsa_lab.credits,
    cfiscal_avulsa_lab.orders RESTART IDENTITY CASCADE`);
  identity = createDefaultCfiscalLabIdentity();
  mailbox = [];
  approved = new Set();
  app = await createCfiscalLabWeb({ pool, identity, mailbox, bankApproved: approved });
});
after(async () => {
  await app?.close();
  await pool?.end();
  delete process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED;
});
test('convite após crédito cria conta, senha própria, login, gratuidade e isolamento', async () => {
  const customerId = 'new-customer-lab',
    email = 'new@example.invalid';
  await seedOrder(customerId, email);
  const invitation = await app.provisioning.issue({ customerId, email, cnpj });
  assert.equal(invitation.next, 'invite_local_outbox');
  const token = mailbox.find((m) => m.email === email)?.token;
  assert.ok(token);
  assert.equal(mailbox.length, 1);
  assert.equal(
    (await api(null, 'login', { email, password: 'My-Synthetic-Password-2026' })).status,
    400,
  );
  const bad = await api(null, 'signup', { email, inviteToken: token, password: 'short' });
  assert.equal(bad.status, 400);
  assert.equal(
    (await pool.query('SELECT count(*)::int n FROM cfiscal_avulsa_lab.customer_accounts')).rows[0]
      .n,
    0,
  );
  const signup = await api(null, 'signup', {
    email,
    inviteToken: token,
    password: 'My-Synthetic-Password-2026',
  });
  assert.equal(signup.status, 201);
  assert.equal(signup.data.role, 'customer');
  assert.equal(
    (await api(null, 'signup', { email, inviteToken: token, password: 'Another-Password-2026' }))
      .status,
    400,
  );
  const login = await api(null, 'login', { email, password: 'My-Synthetic-Password-2026' });
  assert.equal(login.status, 200);
  const again = await api(login.cookie, 'order', { cnpj: '00.000.000/0001-91' });
  assert.equal(again.status, 200);
  assert.equal(again.data.amountCents, 0);
  assert.equal((await api(login.cookie, 'status', { cnpj })).data.status, 'authorized');
  const other = await api(null, 'login', {
    email: 'outro@example.invalid',
    password: 'synthetic-password-02',
  });
  assert.equal(other.status, 200);
  assert.equal(
    (await api(other.cookie, 'report', { cnpj, competence: '2027-03', sampleId: '101' })).status,
    403,
  );
  assert.equal((await api(other.cookie, 'order', { cnpj })).data.amountCents, 1500);
  const info = await pool.query(
    'SELECT role,salt,password_hash FROM cfiscal_avulsa_lab.customer_accounts WHERE email=$1',
    [email],
  );
  assert.equal(info.rows[0].role, 'customer');
  assert.equal(info.rows[0].salt.length, 32);
  assert.equal(info.rows[0].password_hash.length, 64);
  assert.equal((await app.provisioning.issue({ customerId, email, cnpj })).next, 'login_existing');
});
test('conta existente usa login sem criar outro convite nem perfil admin', async () => {
  const customerId = 'cliente-sintetico-01',
    email = 'cliente@example.invalid';
  await seedOrder(customerId, email);
  const beforeCount = mailbox.length;
  const issue = await app.provisioning.issue({ customerId, email, cnpj });
  assert.equal(issue.next, 'login_existing');
  assert.equal(mailbox.length, beforeCount);
  const login = await api(null, 'login', { email, password: 'synthetic-password-01' });
  assert.equal(login.status, 200);
  const free = await api(login.cookie, 'order', { cnpj });
  assert.equal(free.status, 200);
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
});
test('expiração e tentativa de cadastro cruzado não concedem identidade', async () => {
  await seedOrder('expires-customer-lab', 'expires@example.invalid');
  await app.provisioning.issue({
    customerId: 'expires-customer-lab',
    email: 'expires@example.invalid',
    cnpj,
  });
  const token = mailbox.find((m) => m.email === 'expires@example.invalid').token;
  assert.notEqual(
    (
      await api(null, 'signup', {
        email: 'other@example.invalid',
        inviteToken: token,
        password: 'Synthetic-Password-2026',
      })
    ).status,
    201,
  );
  await pool.query(
    "UPDATE cfiscal_avulsa_lab.invites SET expires_at=now()-interval '1 second' WHERE customer_id=$1",
    ['expires-customer-lab'],
  );
  assert.notEqual(
    (
      await api(null, 'signup', {
        email: 'expires@example.invalid',
        inviteToken: token,
        password: 'Synthetic-Password-2026',
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await pool.query(
        'SELECT count(*)::int n FROM cfiscal_avulsa_lab.customer_accounts WHERE customer_id=$1',
        ['expires-customer-lab'],
      )
    ).rows[0].n,
    0,
  );
});
test('credenciais restauradas do banco após novo processo de identidade', async () => {
  const restored = createDefaultCfiscalLabIdentity();
  const { CfiscalLabProvisioner } = await import('./cfiscal-lab-provisioner.mjs');
  const p = new CfiscalLabProvisioner({ pool, identity: restored, mailbox: [] });
  assert.equal(await p.restore(), 1);
  const session = restored.login({
    email: 'new@example.invalid',
    password: 'My-Synthetic-Password-2026',
  });
  assert.equal(restored.resolve(session).customerId, 'new-customer-lab');
  assert.equal(restored.resolve(session).accountId.startsWith('conta-cliente'), false);
});
