#!/usr/bin/env node
// Navegador local, somente loopback e PostgreSQL descartável. Nunca em Vercel/produção.
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createInterface } from 'node:readline';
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
const bankApproved = new Set(),
  mailbox = [];
const app = await createCfiscalLabWeb({
  pool,
  identity: createDefaultCfiscalLabIdentity(),
  bankApproved,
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
  'Nenhuma rota web confirma pagamentos. Para aprovação SINTÉTICA no terminal: confirmar <ID-DO-PEDIDO>',
);
const terminal = createInterface({ input: process.stdin, output: process.stdout });
terminal.on('line', async (line) => {
  const [verb, orderId] = line.trim().split(/\s+/);
  if (verb !== 'confirmar' || !orderId) {
    console.log('Comando permitido: confirmar <ID-DO-PEDIDO>');
    return;
  }
  try {
    const q = await pool.query(
      'SELECT id,txid,amount_cents,state FROM cfiscal_avulsa_lab.orders WHERE id=$1',
      [orderId],
    );
    const o = q.rows[0];
    if (!o || !o.txid || o.state !== 'pending') throw Error('pedido_sintetico_nao_pendente');
    const creditId = 'sandbox-confirm-' + o.id;
    bankApproved.add(creditId);
    await app.service.settle({
      orderId: o.id,
      creditId,
      txid: o.txid,
      amountCents: o.amount_cents,
      source: 'psp_sandbox',
      creditedAt: new Date().toISOString(),
    });
    console.log('Confirmado SOMENTE no banco descartável:', o.id);
  } catch (e) {
    console.error('Confirmação recusada:', e.message);
  }
});
for (const name of ['SIGINT', 'SIGTERM'])
  process.once(name, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
