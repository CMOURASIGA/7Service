#!/usr/bin/env node
// User-facing local lab CLI. No network endpoint, Supabase, SMTP or real payments.
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConsultaAvulsaPostgres } from '../src/lib/cfiscal/avulsa/consulta-avulsa-postgres.mjs';
import { AccessCustomerLabIdentity } from '../src/lib/cfiscal/avulsa/access-customer-lab-identity.mjs';
const url = process.env.CFISCAL_AVULSA_LAB_PG_URL;
if (!url) throw Error('Defina CFISCAL_AVULSA_LAB_PG_URL para Postgres descartável local.');
const parsed = new URL(url);
if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname))
  throw Error('Conexão de laboratório somente em loopback.');
const { Pool } = await import('pg');
const pool = new Pool({ connectionString: url, max: 3 });
const outbox = [],
  confirmed = new Set();
const identity = new AccessCustomerLabIdentity({
  secret: 'synthetic-lab-only-secret-32bytes-20261211',
  users: [
    {
      customerId: 'cliente-sintetico-01',
      accountId: 'conta-cliente-01',
      email: 'cliente@example.invalid',
      password: 'synthetic-password-01',
    },
    {
      customerId: 'cliente-sintetico-02',
      accountId: 'conta-cliente-02',
      email: 'outro@example.invalid',
      password: 'synthetic-password-02',
    },
  ],
});
const service = new ConsultaAvulsaPostgres({
  pool,
  localOutbox: outbox,
  resolveAccessIdentity: (session) => identity.resolve(session),
  verifyIndependentCredit: (entry) => confirmed.has(entry.creditId),
});
const session = identity.login({
  email: 'cliente@example.invalid',
  password: 'synthetic-password-01',
});
const other = identity.login({ email: 'outro@example.invalid', password: 'synthetic-password-02' });
const cnpj = '12.345.678/0001-99',
  id = 'lab-' + Date.now();
try {
  const migration = await readFile(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
    ),
    'utf8',
  );
  await pool.query(migration);
  const order = await service.order({ session, cnpj, requestId: id });
  const amount = order.amount_cents ?? 0;
  if (amount === 1500) {
    await service.pix({ session, orderId: id, txid: 'sandbox-' + id });
    await service.receipt({ session, orderId: id, sha256: 'a'.repeat(64) });
    console.log('Pedido R$ 15 sintético criado; comprovante recebido, ainda sem liberação.');
    confirmed.add('credit-' + id);
    await service.settle({
      orderId: id,
      creditId: 'credit-' + id,
      txid: 'sandbox-' + id,
      amountCents: 1500,
      source: 'psp_sandbox',
      creditedAt: new Date().toISOString(),
    });
    console.log('Crédito fictício confirmado por adaptador isolado.');
  }
  const orderId = order.orderId ?? id;
  const access = await service.account({
    session,
    cnpj,
    existingAccount: false,
    inviteToken: 'synthetic-invite-token-' + id,
    expiresAt: '2099-01-01T00:00:00Z',
  });
  console.log('Access:', access.next, '; mensagens na outbox local:', outbox.length);
  const report = await service.report({
    session,
    cnpj,
    reportId: 'report-' + id,
    sourceData: {
      cnpj: '12345678000199',
      competence: '2027-01',
      documentsVerified: true,
      summary: 'Conferência fiscal com documento sintético; sem validação de alíquotas.',
    },
  });
  console.log('Relatório sintético:', report.id, '; limitações:', report.limitations);
  const free = await service.order({ session, cnpj: '12345678000199', requestId: id + '-repeat' });
  console.log('Reconsulta sem Pix:', free.amount_cents === 0 ? 'SIM' : 'NAO');
  let blocked = false;
  try {
    await service.canConsult({ session: other, cnpj });
  } catch (e) {
    blocked = e.message === 'cnpj_nao_autorizado';
  }
  console.log('Outra conta sem direito:', blocked ? 'BLOQUEADA' : 'FALHOU');
  if (!blocked) process.exitCode = 3;
  if (free.amount_cents !== 0) process.exitCode = 2;
} finally {
  await pool.end();
}
