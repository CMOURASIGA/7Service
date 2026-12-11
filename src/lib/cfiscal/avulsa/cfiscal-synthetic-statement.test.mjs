import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createCfiscalLabWeb, createDefaultCfiscalLabIdentity } from './cfiscal-lab-web.mjs';
import {
  AccessCustomerContractBridge,
  DisposableAccessAuthContract,
} from './access-auth-contract-bridge.mjs';
import {
  CfiscalSyntheticStatementReconciler,
  createLabOperator,
} from './cfiscal-synthetic-statement.mjs';

const connection = process.env.CFISCAL_AVULSA_LAB_PG_URL;
if (!connection || !['127.0.0.1', 'localhost', '::1'].includes(new URL(connection).hostname))
  throw Error('postgres_lab_descartavel_obrigatorio');
let pool, app, ledger, operator, bridge, mailbox;
const cnpj = '00000000000191';
const email = 'statement-new@example.invalid';
const customerId = 'statement-customer-new';
const creditAt = () => new Date().toISOString();
async function api(cookie, action, data = {}) {
  const response = await fetch(app.baseUrl + '/api/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(data),
  });
  return {
    status: response.status,
    data: await response.json(),
    cookie: response.headers.get('set-cookie')?.split(';')[0],
  };
}
async function createOrder(owner = customerId, ownerEmail = email, company = cnpj) {
  const id = randomUUID();
  const txid = 'synthetic-' + id;
  await pool.query(
    'INSERT INTO cfiscal_avulsa_lab.orders(id,customer_id,email,cnpj,txid) VALUES($1,$2,$3,$4,$5)',
    [id, owner, ownerEmail, company, txid],
  );
  return { id, txid };
}
async function credit({
  order,
  creditId,
  status = 'settled',
  amountCents = 1500,
  txid = order.txid,
}) {
  return ledger.record({
    operator: operator.credential,
    entry: {
      orderId: order.id,
      creditId,
      txid,
      statementId: 'statement-synthetic-only-01',
      amountCents,
      status,
      creditedAt: status === 'settled' ? creditAt() : null,
    },
  });
}
before(async () => {
  process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED = 'true';
  pool = new Pool({ connectionString: connection, max: 6 });
  const sql = await readFile(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '../../../../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
    ),
    'utf8',
  );
  await pool.query(sql);
  await pool.query(`TRUNCATE cfiscal_avulsa_lab.statement_audit,
    cfiscal_avulsa_lab.statement_credits,cfiscal_avulsa_lab.access_customer_links,
    cfiscal_avulsa_lab.audit,cfiscal_avulsa_lab.customer_accounts,
    cfiscal_avulsa_lab.outbox,cfiscal_avulsa_lab.invites,cfiscal_avulsa_lab.reports,
    cfiscal_avulsa_lab.receipts,cfiscal_avulsa_lab.rights,cfiscal_avulsa_lab.credits,
    cfiscal_avulsa_lab.orders RESTART IDENTITY CASCADE`);
  mailbox = [];
  operator = createLabOperator();
  ledger = new CfiscalSyntheticStatementReconciler({ pool, operatorSecret: operator.secret });
  bridge = new AccessCustomerContractBridge({
    pool,
    auth: new DisposableAccessAuthContract(),
    mailbox,
  });
  app = await createCfiscalLabWeb({
    pool,
    identity: createDefaultCfiscalLabIdentity(),
    accessBridge: bridge,
    mailbox,
    creditVerifier: (verification) => ledger.verify(verification),
    engineEvaluator: async () => ({
      status: 'engine_unavailable',
      reason: 'rtc_motor_offline_this_test',
    }),
  });
});
after(async () => {
  await app?.close();
  await pool?.end();
  delete process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED;
});
test('operador autorizado registra extrato; pendente, valor incorreto, referência errada e comprovante não liberam', async () => {
  const order = await createOrder();
  globalThis.__cfiscalTestOrder = order;
  await assert.rejects(
    () => bridge.issue({ customerId, email, cnpj }),
    /credito_confirmado_obrigatorio/,
  );
  await assert.rejects(
    () =>
      ledger.record({
        operator: { role: 'customer', token: operator.credential.token },
        entry: {
          creditId: 'unauthorized-credit',
          orderId: order.id,
          txid: order.txid,
          statementId: 'test',
          amountCents: 1500,
          status: 'settled',
          creditedAt: creditAt(),
        },
      }),
    /operador_nao_autorizado/,
  );
  await credit({ order, creditId: 'pending-credit', status: 'pending' });
  await assert.rejects(
    () =>
      ledger.reconcile({
        operator: operator.credential,
        orderId: order.id,
        creditId: 'pending-credit',
        service: app.service,
      }),
    /credito_nao_liquidado/,
  );
  await credit({ order, creditId: 'wrong-amount-credit', amountCents: 1499 });
  await assert.rejects(
    () =>
      ledger.reconcile({
        operator: operator.credential,
        orderId: order.id,
        creditId: 'wrong-amount-credit',
        service: app.service,
      }),
    /valor_divergente/,
  );
  await credit({ order, creditId: 'wrong-txid-credit', txid: 'wrong-reference' });
  await assert.rejects(
    () =>
      ledger.reconcile({
        operator: operator.credential,
        orderId: order.id,
        creditId: 'wrong-txid-credit',
        service: app.service,
      }),
    /credito_(sem_confirmacao_independente|divergente)/,
  );
  const count = await pool.query('SELECT count(*)::int AS count FROM cfiscal_avulsa_lab.rights');
  assert.equal(count.rows[0].count, 0);
  const invite = await pool.query('SELECT count(*)::int AS count FROM cfiscal_avulsa_lab.invites');
  assert.equal(invite.rows[0].count, 0);
});
test('liquidado R$15 com referência exclusiva libera um direito e convite, seguido de login web e reconsulta grátis', async () => {
  const order = globalThis.__cfiscalTestOrder;
  await credit({ order, creditId: 'good-credit-statement' });
  const result = await ledger.reconcile({
    operator: operator.credential,
    orderId: order.id,
    creditId: 'good-credit-statement',
    service: app.service,
  });
  assert.equal(result.customer_id, customerId);
  assert.equal(result.replayed, false);
  const issued = await bridge.issue({ customerId, email, cnpj });
  assert.equal(issued.next, 'invite_local_outbox');
  const invitation = mailbox.find((entry) => entry.email === email);
  assert.ok(invitation?.token);
  const signup = await api(null, 'signup', {
    email,
    inviteToken: invitation.token,
    password: 'Only-Synthetic-Password-2026',
  });
  assert.equal(signup.status, 201);
  const login = await api(null, 'login', {
    email,
    password: 'Only-Synthetic-Password-2026',
  });
  assert.equal(login.status, 200);
  const free = await api(login.cookie, 'order', { cnpj: '00.000.000/0001-91' });
  assert.equal(free.status, 200);
  assert.equal(free.data.amountCents, 0);
  const resultWeb = await api(login.cookie, 'report', {
    cnpj,
    competence: '2027-03',
    sampleId: '101',
  });
  assert.equal(resultWeb.status, 200);
  assert.equal(resultWeb.data.status, 'engine_unavailable');
  assert.equal(resultWeb.data.report, null);
  const other = await api(login.cookie, 'order', { cnpj: '00000000000272' });
  assert.equal(other.data.amountCents, 1500);
  const receipt = await api(login.cookie, 'receipt', { orderId: other.data.orderId });
  assert.equal(receipt.status, 202);
  assert.equal(receipt.data.status, 'pending_independent_confirmation');
  assert.equal(
    (await api(login.cookie, 'status', { cnpj: '00000000000272' })).data.status,
    'pending',
  );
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
  const rights = await pool.query('SELECT count(*)::int AS count FROM cfiscal_avulsa_lab.rights');
  assert.equal(rights.rows[0].count, 1);
  const credits = await pool.query('SELECT count(*)::int AS count FROM cfiscal_avulsa_lab.credits');
  assert.equal(credits.rows[0].count, 1);
});
test('referência repetida é recusada; repetir conciliação é idempotente e não gera novo direito', async () => {
  const order = globalThis.__cfiscalTestOrder;
  await assert.rejects(
    () => credit({ order, creditId: 'good-credit-statement' }),
    /referencia_de_credito_duplicada/,
  );
  const result = await ledger.reconcile({
    operator: operator.credential,
    orderId: order.id,
    creditId: 'good-credit-statement',
    service: app.service,
  });
  assert.equal(result.replayed, true);
  const audit = await pool.query(
    `SELECT event FROM cfiscal_avulsa_lab.statement_audit
     WHERE credit_id='good-credit-statement' ORDER BY id`,
  );
  assert.ok(audit.rows.some((row) => row.event === 'reconciliation_confirmed'));
  assert.ok(audit.rows.some((row) => row.event === 'statement_duplicate_rejected'));
  assert.ok(audit.rows.some((row) => row.event === 'reconciliation_replayed'));
  const another = await createOrder(
    'another-synthetic-client',
    'another@example.invalid',
    '00000000000272',
  );
  await assert.rejects(
    () =>
      ledger.reconcile({
        operator: operator.credential,
        orderId: another.id,
        creditId: 'good-credit-statement',
        service: app.service,
      }),
    /pedido_divergente/,
  );
});
test('outra identidade não herda o direito confirmado, mesmo informando e-mail do primeiro cliente', async () => {
  bridge.auth.createInvitedUser({
    email: 'second-statement@example.invalid',
    password: 'Synthetic-Second-Password-2026',
  });
  const other = await api(null, 'login', {
    email: 'second-statement@example.invalid',
    password: 'Synthetic-Second-Password-2026',
  });
  assert.notEqual(other.status, 200);
  const audit = await pool.query(
    `SELECT event,reason FROM cfiscal_avulsa_lab.statement_audit
     WHERE event='reconciliation_rejected' ORDER BY id`,
  );
  assert.ok(audit.rows.some((row) => row.reason === 'credito_nao_liquidado'));
  assert.ok(audit.rows.some((row) => row.reason === 'valor_divergente'));
  assert.ok(audit.rows.some((row) => row.reason === 'pedido_divergente'));
});
