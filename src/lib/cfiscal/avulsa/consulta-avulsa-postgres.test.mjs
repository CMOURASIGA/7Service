import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { ConsultaAvulsaPostgres } from './consulta-avulsa-postgres.mjs';
import { AccessCustomerLabIdentity } from './access-customer-lab-identity.mjs';
// Requires ONLY a disposable local Postgres with CFISCAL_AVULSA_LAB_PG_URL.
// Never fall back to DATABASE_URL, Supabase vars or remote hosts.
const url = process.env.CFISCAL_AVULSA_LAB_PG_URL;
if (process.env.CFISCAL_AVULSA_LAB_REQUIRED === 'true' && !url)
  throw Error('postgres_lab_obrigatorio_ci_nao_pode_ignorar');
const host = url ? new URL(url).hostname : '';
if (url && !['127.0.0.1', 'localhost', '::1'].includes(host))
  throw Error('somente_postgres_loopback');
let pool;
const identity = new AccessCustomerLabIdentity({
  secret: 'synthetic-lab-only-secret-32bytes-20261211',
  users: [
    {
      customerId: 'customer-a',
      accountId: 'account-a',
      email: 'a@example.invalid',
      password: 'synthetic-password-a',
    },
    {
      customerId: 'customer-b',
      accountId: 'account-b',
      email: 'b@example.invalid',
      password: 'synthetic-password-b',
    },
  ],
});
const a = identity.login({ email: 'a@example.invalid', password: 'synthetic-password-a' });
const b = identity.login({ email: 'b@example.invalid', password: 'synthetic-password-b' });
const anon = { token: 'admin-session-not-cfiscal-client' };
const docs = (cnpj, month = '2027-01') => ({
  cnpj,
  competence: month,
  documentsVerified: true,
  summary: 'Análise de XML sintético. Sem parecer fiscal integral.',
});
const rightA = '12.345.678/0001-99',
  rightB = '11.111.111/0001-11';
let service, outbox, confirmed;
async function clean() {
  await pool.query(
    'TRUNCATE cfiscal_avulsa_lab.audit,cfiscal_avulsa_lab.outbox,cfiscal_avulsa_lab.invites,cfiscal_avulsa_lab.reports,cfiscal_avulsa_lab.receipts,cfiscal_avulsa_lab.rights,cfiscal_avulsa_lab.credits,cfiscal_avulsa_lab.orders RESTART IDENTITY CASCADE',
  );
  outbox = [];
  confirmed = new Set();
  service = new ConsultaAvulsaPostgres({
    pool,
    localOutbox: outbox,
    resolveAccessIdentity: (s) => identity.resolve(s),
    verifyIndependentCredit: (c) => confirmed.has(c.creditId),
  });
}
if (url) {
  before(async () => {
    const { Pool } = await import('pg');
    pool = new Pool({ connectionString: url, max: 4 });
    const sql = await readFile(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../../../../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
      ),
      'utf8',
    );
    await pool.query(sql);
    await clean();
  });
  after(async () => {
    await pool?.end();
  });
}
test(
  'e2e: cliente → pedido R$15 → comprovante pendente → crédito de teste → convite/login → fiscal → grátis',
  { skip: !url },
  async () => {
    await clean();
    const order = await service.order({ session: a, cnpj: rightA, requestId: 'order1' });
    assert.equal(order.amount_cents, 1500);
    assert.equal(
      (await service.order({ session: a, cnpj: '12345678000199', requestId: 'order2' })).id,
      'order1',
    );
    const pix = await service.pix({ session: a, orderId: 'order1', txid: 'tx1' });
    assert.equal(pix.amount_cents, 1500);
    assert.equal(
      (await service.receipt({ session: a, orderId: 'order1', sha256: 'a'.repeat(64) })).status,
      'pending_independent_confirmation',
    );
    await assert.rejects(
      () => service.canConsult({ session: a, cnpj: rightA }),
      /cnpj_nao_autorizado/,
    );
    await assert.rejects(
      () =>
        service.settle({
          orderId: 'order1',
          creditId: 'bank1',
          txid: 'tx1',
          amountCents: 1500,
          source: 'psp_sandbox',
          creditedAt: '2026-12-11T11:00:00Z',
        }),
      /credito_sem_confirmacao_independente/,
    );
    confirmed.add('bank1');
    const right = await service.settle({
      orderId: 'order1',
      creditId: 'bank1',
      txid: 'tx1',
      amountCents: 1500,
      source: 'psp_sandbox',
      creditedAt: '2026-12-11T11:00:00Z',
    });
    assert.equal(right.customer_id, 'customer-a');
    const invite = await service.account({
      session: a,
      cnpj: rightA,
      existingAccount: false,
      inviteToken: 'synthetic-secret-token-1234567890',
      expiresAt: '2099-01-01T00:00:00Z',
    });
    assert.equal(invite.next, 'invite_local_outbox');
    assert.equal(outbox.length, 1);
    assert.equal(
      (await service.redeem({ session: a, inviteToken: 'synthetic-secret-token-1234567890' })).next,
      'access_create_own_password',
    );
    assert.equal(
      (await service.account({ session: a, cnpj: rightA, existingAccount: true })).next,
      'login',
    );
    assert.equal(
      (
        await service.report({
          session: a,
          cnpj: rightA,
          reportId: 'report1',
          sourceData: docs('12345678000199'),
        })
      ).id,
      'report1',
    );
    assert.equal(
      (
        await service.report({
          session: a,
          cnpj: rightA,
          reportId: 'report2',
          sourceData: docs(rightA, '2027-02'),
        })
      ).id,
      'report2',
    );
    assert.equal(
      (await service.order({ session: a, cnpj: rightA, requestId: 'order3' })).amount_cents,
      0,
    );
    assert.equal(
      (await service.readReport({ session: a, cnpj: rightA, reportId: 'report1' })).id,
      'report1',
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS n FROM cfiscal_avulsa_lab.orders')).rows[0].n,
      1,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS n FROM cfiscal_avulsa_lab.credits')).rows[0].n,
      1,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS n FROM cfiscal_avulsa_lab.rights')).rows[0].n,
      1,
    );
    assert.ok(
      (await pool.query('SELECT count(*)::int AS n FROM cfiscal_avulsa_lab.audit')).rows[0].n >= 6,
    );
  },
);
test(
  'isolamento, concorrência, outro CNPJ, mesmo crédito e reinício do adaptador',
  { skip: !url },
  async () => {
    await clean();
    const [one, two] = await Promise.all([
      service.order({ session: a, cnpj: rightA, requestId: 'o1' }),
      service.order({ session: a, cnpj: rightA, requestId: 'o2' }),
    ]);
    assert.equal(one.id, two.id);
    await service.pix({ session: a, orderId: one.id, txid: 'tx1' });
    confirmed.add('credit-1');
    const p = {
      orderId: one.id,
      creditId: 'credit-1',
      txid: 'tx1',
      amountCents: 1500,
      source: 'psp_sandbox',
      creditedAt: '2026-12-11T11:00:00Z',
    };
    const [r1, r2] = await Promise.all([service.settle(p), service.settle(p)]);
    assert.equal(r1.order_id, r2.order_id);
    await assert.rejects(
      () => service.canConsult({ session: b, cnpj: rightA }),
      /cnpj_nao_autorizado/,
    );
    await assert.rejects(
      () => service.canConsult({ session: anon, cnpj: rightA }),
      /access_unauthorized/,
    );
    assert.equal(
      (await service.order({ session: a, cnpj: rightB, requestId: 'o3' })).amount_cents,
      1500,
    );
    assert.equal(
      (await service.order({ session: b, cnpj: rightA, requestId: 'o4' })).amount_cents,
      1500,
    );
    service = new ConsultaAvulsaPostgres({
      pool,
      localOutbox: outbox,
      resolveAccessIdentity: (s) => identity.resolve(s),
      verifyIndependentCredit: (c) => confirmed.has(c.creditId),
    });
    assert.equal(
      (await service.order({ session: a, cnpj: rightA, requestId: 'after-restart' })).amount_cents,
      0,
    );
    await service.pix({ session: b, orderId: 'o4', txid: 'tx4' });
    await assert.rejects(
      () => service.settle({ ...p, orderId: 'o4', txid: 'tx4' }),
      /credito_reutilizado/,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS n FROM cfiscal_avulsa_lab.rights')).rows[0].n,
      1,
    );
  },
);
test(
  'sem dados fiscais e comprovante duplicado ou divergente não liberam',
  { skip: !url },
  async () => {
    await clean();
    await service.order({ session: a, cnpj: rightA, requestId: 'o1' });
    await service.pix({ session: a, orderId: 'o1', txid: 'tx1' });
    await service.receipt({ session: a, orderId: 'o1', sha256: 'a'.repeat(64) });
    await service.receipt({ session: a, orderId: 'o1', sha256: 'a'.repeat(64) });
    await assert.rejects(
      () => service.receipt({ session: a, orderId: 'o1', sha256: 'b'.repeat(64) }),
      /comprovante_divergente/,
    );
    await assert.rejects(
      () =>
        service.settle({
          orderId: 'o1',
          creditId: 'bad',
          txid: 'tx1',
          amountCents: 1000,
          source: 'psp_sandbox',
          creditedAt: '2026-12-11T11:00:00Z',
        }),
      /sem_confirmacao_independente/,
    );
    confirmed.add('verified');
    await service.settle({
      orderId: 'o1',
      creditId: 'verified',
      txid: 'tx1',
      amountCents: 1500,
      source: 'psp_sandbox',
      creditedAt: '2026-12-11T11:00:00Z',
    });
    assert.equal(
      (await service.report({ session: a, cnpj: rightA, reportId: 'r1', sourceData: {} })).status,
      'awaiting_fiscal_data',
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS n FROM cfiscal_avulsa_lab.reports')).rows[0].n,
      0,
    );
  },
);

test(
  'sessões de cliente Access isoladas do administrador e não podem ser trocadas',
  { skip: !url },
  async () => {
    await clean();
    await assert.rejects(
      () => service.order({ session: anon, cnpj: rightA, requestId: 'admin-blocked' }),
      /access_unauthorized/,
    );
    await assert.rejects(
      () =>
        service.order({
          session: { token: a.token.slice(0, -3) + 'bad' },
          cnpj: rightA,
          requestId: 'tampered',
        }),
      /access_unauthorized/,
    );
    const one = await service.order({ session: a, cnpj: rightA, requestId: 'owner' });
    assert.equal(one.customer_id, 'customer-a');
    await assert.rejects(
      () => service.pix({ session: b, orderId: 'owner', txid: 'other-tenant' }),
      /pedido_nao_pendente/,
    );
    assert.equal(
      (await service.order({ session: b, cnpj: rightA, requestId: 'owner-b' })).amount_cents,
      1500,
    );
  },
);
