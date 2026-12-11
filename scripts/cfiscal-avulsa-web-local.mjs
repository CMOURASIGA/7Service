#!/usr/bin/env node
// Navegador local, somente loopback e PostgreSQL descartável. Nunca em Vercel/produção.
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import {
  CfiscalSyntheticStatementReconciler,
  createLabOperator,
} from '../src/lib/cfiscal/avulsa/cfiscal-synthetic-statement.mjs';
import {
  createCfiscalLabWeb,
  createDefaultCfiscalLabIdentity,
} from '../src/lib/cfiscal/avulsa/cfiscal-lab-web.mjs';
if (process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED !== 'true')
  throw Error('Defina CFISCAL_AVULSA_WEB_LAB_ENABLED=true explicitamente.');
const url = process.env.CFISCAL_AVULSA_LAB_PG_URL;
if (!url || !['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname))
  throw Error('PostgreSQL local descartável obrigatório.');
const pool = new Pool({ connectionString: url, max: 5 });
const schema = await readFile(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
  ),
  'utf8',
);
await pool.query(schema);
const mailbox = [];
const operator = createLabOperator();
const reconciler = new CfiscalSyntheticStatementReconciler({
  pool,
  operatorSecret: operator.secret,
});
const app = await createCfiscalLabWeb({
  pool,
  identity: createDefaultCfiscalLabIdentity(),
  creditVerifier: (credit) => reconciler.verify(credit),
  mailbox,
  port: Number(process.env.CFISCAL_LAB_PORT ?? 0),
  engineCheckouts: {
    regular: process.env.CFISCAL_RTC_REGULAR_CHECKOUT,
    simples: process.env.CFISCAL_RTC_SIMPLES_CHECKOUT,
  },
});
console.log('CFiscal demo web local:', app.baseUrl);
console.log(
  'Contas de teste: cliente@example.invalid / synthetic-password-01 | outro@example.invalid / synthetic-password-02',
);
console.log(
  'Cálculo exige checkout oficial fixado em CFISCAL_RTC_REGULAR_CHECKOUT/CFISCAL_RTC_SIMPLES_CHECKOUT e motor HTTP local ativo; sem isso retorna engine_unavailable.',
);
console.log(
  'Operador LOCAL: pedido EMAIL.invalid CNPJ | extrato ID REF TXID CENTAVOS pending|settled | conciliar ID REF | convidar ID | caixa EMAIL.invalid',
);
console.log('Nenhum comando libera pagamentos reais nem envia e-mail externo.');
const terminal = createInterface({ input: process.stdin, output: process.stdout });
terminal.on('line', async (line) => {
  const [verb, value, other, third, fourth, fifth] = line.trim().split(/\s+/);
  try {
    if (verb === 'pedido') {
      const email = String(value ?? '')
        .trim()
        .toLowerCase();
      const cnpj = String(other ?? '').replace(/\D/g, '');
      if (!/^[^\s@]+@[^\s@]+\.invalid$/.test(email) || !/^\d{14}$/.test(cnpj))
        throw Error('somente_email_sintetico_e_cnpj_14_digitos');
      const old = await pool.query(
        'SELECT id FROM cfiscal_avulsa_lab.orders WHERE email=$1 AND cnpj=$2 ORDER BY created_at DESC LIMIT 1',
        [email, cnpj],
      );
      if (old.rows.length) {
        console.log('Pedido local já existente:', old.rows[0].id);
        return;
      }
      // Uma mesma identidade sintética conserva seu customer_id ao pagar outro CNPJ.
      const owner = await pool.query(
        'SELECT customer_id FROM cfiscal_avulsa_lab.orders WHERE email=$1 ORDER BY created_at DESC LIMIT 1',
        [email],
      );
      const id = randomUUID(),
        customerId = owner.rows[0]?.customer_id ?? 'customer-lab-' + randomUUID();
      await pool.query(
        'INSERT INTO cfiscal_avulsa_lab.orders(id,customer_id,email,cnpj,txid) VALUES($1,$2,$3,$4,$5)',
        [id, customerId, email, cnpj, 'lab-' + id],
      );
      console.log('Pedido R$15 SINTÉTICO pendente:', id, 'TXID sintético:', 'lab-' + id);
      return;
    }
    if (verb === 'extrato') {
      const orderId = value,
        creditId = other,
        txid = third;
      const amountCents = Number(fourth),
        status = fifth;
      if (
        !/^[a-zA-Z0-9-]{4,160}$/.test(creditId ?? '') ||
        !Number.isSafeInteger(amountCents) ||
        !['pending', 'settled'].includes(status)
      )
        throw Error('lancamento_sintetico_invalido');
      const result = await reconciler.record({
        operator: operator.credential,
        entry: {
          orderId,
          creditId,
          statementId: 'extrato-sintetico-local',
          txid,
          amountCents,
          status,
          creditedAt: status === 'settled' ? new Date().toISOString() : null,
        },
      });
      console.log('Extrato sintético registrado:', result.creditId, 'estado:', status);
      return;
    }
    if (verb === 'conciliar') {
      const result = await reconciler.reconcile({
        operator: operator.credential,
        orderId: value,
        creditId: other,
        service: app.service,
      });
      console.log(
        'Conciliação auditada:',
        result.replayed ? 'já confirmada' : 'confirmada',
        'pedido:',
        value,
        'referência:',
        other,
      );
      return;
    }
    if (verb === 'convidar') {
      const q = await pool.query(
        "SELECT id,customer_id,email,cnpj FROM cfiscal_avulsa_lab.orders WHERE id=$1 AND state='paid'",
        [value],
      );
      if (!q.rows.length) throw Error('pedido_ainda_sem_credito_confirmado');
      const o = q.rows[0];
      const outcome = await app.provisioning.issue({
        customerId: o.customer_id,
        email: o.email,
        cnpj: o.cnpj,
      });
      console.log('Convite em caixa LOCAL:', outcome.next, o.email);
      return;
    }
    if (verb === 'caixa') {
      const email = String(value ?? '')
        .trim()
        .toLowerCase();
      if (!email.endsWith('.invalid')) throw Error('caixa_somente_emails_sinteticos');
      const msgs = mailbox.filter((m) => m.email === email);
      for (const m of msgs) console.log('Convite local:', m.token, 'Expira:', m.expiresAt);
      if (!msgs.length) console.log('Caixa local vazia.');
      return;
    }
    console.log(
      'Comandos: pedido EMAIL.invalid CNPJ | extrato ID REF TXID 1500 settled | conciliar ID REF | convidar ID | caixa EMAIL.invalid',
    );
  } catch (e) {
    console.error('Comando local recusado:', e.message);
  }
});
for (const name of ['SIGINT', 'SIGTERM'])
  process.once(name, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
