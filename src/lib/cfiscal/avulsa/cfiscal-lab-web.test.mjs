import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCfiscalLabWeb, createDefaultCfiscalLabIdentity } from './cfiscal-lab-web.mjs';
import { runExistingCfiscalEngine } from './cfiscal-existing-engine.mjs';
const url = process.env.CFISCAL_AVULSA_LAB_PG_URL;
if (process.env.CFISCAL_AVULSA_LAB_REQUIRED === 'true' && !url)
  throw Error('postgres_lab_obrigatorio_sem_skip');
const host = url ? new URL(url).hostname : '';
if (url && !['127.0.0.1', 'localhost', '::1'].includes(host))
  throw Error('somente_postgres_loopback');
let pool,
  app,
  approved,
  mailbox,
  engineCalls = 0;
async function api(cookie, action, body = {}) {
  const r = await fetch(app.baseUrl + '/api/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
    redirect: 'manual',
  });
  return {
    status: r.status,
    data: await r.json(),
    cookie: r.headers.get('set-cookie')?.split(';')[0],
  };
}
const login = async (email, password) => {
  const r = await api(null, 'login', { email, password });
  assert.equal(r.status, 200);
  return r.cookie;
};
if (url) {
  before(async () => {
    const { Pool } = await import('pg');
    pool = new Pool({ connectionString: url, max: 6 });
    await pool.query(
      await readFile(
        join(
          dirname(fileURLToPath(import.meta.url)),
          '../../../../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
        ),
        'utf8',
      ),
    );
    await pool.query(
      'TRUNCATE cfiscal_avulsa_lab.audit,cfiscal_avulsa_lab.outbox,cfiscal_avulsa_lab.invites,cfiscal_avulsa_lab.reports,cfiscal_avulsa_lab.receipts,cfiscal_avulsa_lab.rights,cfiscal_avulsa_lab.credits,cfiscal_avulsa_lab.orders RESTART IDENTITY CASCADE',
    );
    process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED = 'true';
    approved = new Set();
    mailbox = [];
    app = await createCfiscalLabWeb({
      pool,
      identity: createDefaultCfiscalLabIdentity(),
      bankApproved: approved,
      mailbox,
      engineEvaluator: async (args) => {
        engineCalls++;
        return runExistingCfiscalEngine({
          ...args,
          contractStub: true,
          fetchImpl: async () => ({
            ok: true,
            json: async () => ({
              objetos: [
                {
                  estadoItem: 'CALCULO_SIMULADO',
                  tribCalc: {
                    IBSCBS: { gIBSCBS: { gCBS: { vCBS: '42.24' }, gIBS: { vIBS: '0.48' } } },
                  },
                },
              ],
            }),
          }),
        });
      },
    });
  });
  after(async () => {
    await app?.close();
    await pool?.end();
    delete process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED;
  });
}
test('web desabilitado por padrão e nunca permitido em produção', async () => {
  const previous = process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED;
  delete process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED;
  await assert.rejects(() => createCfiscalLabWeb(), /cfiscal_lab_web_disabled/);
  process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED = previous ?? 'true';
});
test(
  'HTTP: 2 contas, pedido R$15, comprovante pendente, crédito independente, convite, relatório e reconsulta grátis',
  { skip: !url },
  async () => {
    const page = await fetch(app.baseUrl + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /AMBIENTE ISOLADO/);
    const c1 = await login('cliente@example.invalid', 'synthetic-password-01');
    const c2 = await login('outro@example.invalid', 'synthetic-password-02');
    const cnpj = '00.000.000/0001-91';
    const first = await api(c1, 'order', { cnpj });
    assert.equal(first.status, 200);
    assert.equal(first.data.amountCents, 1500);
    const orderId = first.data.orderId,
      txid = first.data.txid;
    assert.equal((await api(c1, 'order', { cnpj: '00000000000191' })).data.orderId, orderId);
    const receipt = await api(c1, 'receipt', { orderId });
    assert.equal(receipt.status, 202);
    assert.equal((await api(c1, 'status', { cnpj })).data.status, 'pending');
    assert.equal((await api(c2, 'status', { cnpj })).data.status, 'not_ordered');
    assert.equal((await api(c2, 'report', { cnpj, competence: '2027-01' })).status, 403);
    assert.equal((await api(c1, 'invite', { orderId })).status, 403);
    approved.add('approved-' + orderId);
    const settle = await app.service.settle({
      orderId,
      creditId: 'approved-' + orderId,
      txid,
      amountCents: 1500,
      source: 'psp_sandbox',
      creditedAt: new Date().toISOString(),
    });
    assert.equal(settle.customer_id, 'cliente-sintetico-01');
    assert.equal((await api(c1, 'status', { cnpj })).data.status, 'authorized');
    const inv = await api(c1, 'invite', { orderId });
    assert.equal(inv.status, 200);
    assert.equal(inv.data.next, 'invite_local_outbox');
    const mail = await api(c1, 'mailbox');
    assert.equal(mail.status, 200);
    assert.equal(mail.data.messages.length, 1);
    assert.equal((await api(c2, 'mailbox')).data.messages.length, 0);
    const token = mail.data.messages[0].token;
    assert.equal((await api(c1, 'redeem', { inviteToken: token })).status, 200);
    assert.notEqual((await api(c1, 'redeem', { inviteToken: token })).status, 200);
    const report = await api(c1, 'report', { cnpj, competence: '2027-03', sampleId: '101' });
    assert.equal(report.status, 200);
    assert.equal(report.data.status, 'contract_test_only');
    assert.equal(report.data.calculationConfirmed, false);
    assert.equal(report.data.report, null);
    assert.equal(report.data.provenance, 'http_contract_stub');
    assert.equal(report.data.motorCbsCents, 4224);
    assert.equal(report.data.motorIbsCents, 48);
    assert.equal(
      (await pool.query('SELECT count(*)::integer AS n FROM cfiscal_avulsa_lab.reports')).rows[0].n,
      0,
    );
    const insufficient = await api(c1, 'report', { cnpj, competence: '2027-03', sampleId: '201' });
    assert.equal(insufficient.data.status, 'awaiting_fiscal_data');
    assert.equal(insufficient.data.report, null);
    const again = await api(c1, 'order', { cnpj: '12345678000199' });
    assert.equal(again.data.amountCents, 0);
    assert.equal(again.data.status, 'authorized');
    assert.equal((await api(c2, 'status', { cnpj })).data.status, 'not_ordered');
    assert.equal((await api(c2, 'report', { cnpj, competence: '2027-01' })).status, 403);
    assert.equal(
      (
        await pool.query(
          'SELECT count(*)::integer AS n FROM cfiscal_avulsa_lab.orders WHERE customer_id=$1',
          ['cliente-sintetico-01'],
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::integer AS n FROM cfiscal_avulsa_lab.credits')).rows[0].n,
      1,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::integer AS n FROM cfiscal_avulsa_lab.rights')).rows[0].n,
      1,
    );
    const other = await api(c2, 'order', { cnpj });
    assert.equal(other.data.amountCents, 1500);
    assert.equal((await api(c1, 'order', { cnpj: '11.111.111/0001-11' })).data.amountCents, 1500);
  },
);
test(
  'HTTP: credencial administrativa, erro de login e acesso direto não passam',
  { skip: !url },
  async () => {
    assert.equal((await api(null, 'order', { cnpj: '12345678000199' })).status, 401);
    const invalid = await api(null, 'login', {
      email: 'cliente@example.invalid',
      password: 'wrong',
    });
    assert.notEqual(invalid.status, 200);
    assert.equal(
      (await api('cfiscal_lab_session=admin-session', 'status', { cnpj: '12345678000199' })).status,
      401,
    );
    const c1 = await login('cliente@example.invalid', 'synthetic-password-01');
    const origin = await fetch(app.baseUrl + '/api/status', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://evil.invalid', cookie: c1 },
      body: '{}',
    });
    assert.equal(origin.status, 403);
  },
);
