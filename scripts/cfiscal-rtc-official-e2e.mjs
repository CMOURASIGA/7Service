// Executa UMA comparação com motor RTC oficial na revisão pinada e jornada web de laboratório.
// Não usa stub, não aceita valores esperados pré-fabricados, não cria serviços remotos.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  createCfiscalLabWeb,
  createDefaultCfiscalLabIdentity,
} from '../src/lib/cfiscal/avulsa/cfiscal-lab-web.mjs';
import {
  samplePayload,
  CFISCAL_RTC_PINS,
  runExistingCfiscalEngine,
} from '../src/lib/cfiscal/avulsa/cfiscal-existing-engine.mjs';

const url = process.env.CFISCAL_AVULSA_LAB_PG_URL;
if (!url || !['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname))
  throw Error('pg_descartavel_loopback_obrigatorio');
const checkout = process.env.CFISCAL_RTC_REGULAR_CHECKOUT;
if (!checkout) throw Error('checkout_regular_pin_obrigatorio');
if (process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED !== 'true' || process.env.NODE_ENV === 'production')
  throw Error('web_lab_desabilitado');
const clientCnpj = '00000000000191',
  sampleId = '101',
  competence = '2027-03';
const example = samplePayload(sampleId, clientCnpj, competence);
assert.equal(example.motor, 'regular');
const checkoutMap = { regular: checkout };
const pool = new Pool({ connectionString: url, max: 5 });
let app;
const bankApproved = new Set();
const localMailbox = [];
const fetchWithSession = async (cookie, action, body = {}) => {
  const response = await fetch(app.baseUrl + '/api/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  return {
    http: response.status,
    data: await response.json(),
    cookie: response.headers.get('set-cookie')?.split(';')[0],
  };
};
try {
  const sql = await readFile(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
    ),
    'utf8',
  );
  await pool.query(sql);
  // CI criou banco NOVO exclusivamente para esta execução. Nunca apontar a banco persistente.
  app = await createCfiscalLabWeb({
    pool,
    identity: createDefaultCfiscalLabIdentity(),
    bankApproved,
    mailbox: localMailbox,
    engineCheckouts: checkoutMap,
  });
  const login = await fetchWithSession(null, 'login', {
    email: 'cliente@example.invalid',
    password: 'synthetic-password-01',
  });
  assert.equal(login.http, 200);
  const cookie = login.cookie;
  const second = await fetchWithSession(null, 'login', {
    email: 'outro@example.invalid',
    password: 'synthetic-password-02',
  });
  assert.equal(second.http, 200);
  const order = await fetchWithSession(cookie, 'order', { cnpj: clientCnpj });
  assert.equal(order.http, 200);
  assert.equal(order.data.amountCents, 1500);
  const blocked = await fetchWithSession(second.cookie, 'report', {
    cnpj: clientCnpj,
    competence,
    sampleId,
  });
  assert.equal(blocked.http, 403);
  const pending = await fetchWithSession(cookie, 'report', {
    cnpj: clientCnpj,
    competence,
    sampleId,
  });
  assert.equal(pending.http, 403);
  bankApproved.add('test-credit-' + order.data.orderId);
  const settled = await app.service.settle({
    orderId: order.data.orderId,
    creditId: 'test-credit-' + order.data.orderId,
    txid: order.data.txid,
    amountCents: 1500,
    source: 'psp_sandbox',
    creditedAt: new Date().toISOString(),
  });
  assert.equal(settled.customer_id, 'cliente-sintetico-01');
  const direct = await runExistingCfiscalEngine({
    sampleId,
    cnpj: clientCnpj,
    competence,
    checkouts: checkoutMap,
  });
  if (direct.status !== 'calculated')
    throw Error(
      'resultado_motor_direto_indisponivel:' +
        direct.status +
        ':' +
        (direct.reason || '') +
        ':diagnostico_sanitizado=' +
        JSON.stringify(direct.diagnostic || {}),
    );
  const web = await fetchWithSession(cookie, 'report', { cnpj: clientCnpj, competence, sampleId });
  assert.equal(web.http, 200);
  assert.equal(web.data.status, 'calculated');
  assert.equal(web.data.calculationConfirmed, true);
  assert.ok(web.data.report);
  for (const field of [
    'motor',
    'pin',
    'sampleId',
    'engineItemState',
    'declaredCbsCents',
    'motorCbsCents',
    'declaredIbsCents',
    'motorIbsCents',
    'differenceCbsCents',
    'differenceIbsCents',
  ])
    assert.equal(web.data[field], direct[field], 'direct_vs_web_' + field);
  const free = await fetchWithSession(cookie, 'order', { cnpj: '00.000.000/0001-91' });
  assert.equal(free.data.amountCents, 0);
  assert.equal(free.data.status, 'authorized');
  assert.equal(
    (await fetchWithSession(second.cookie, 'report', { cnpj: clientCnpj, competence, sampleId }))
      .http,
    403,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT COUNT(*)::int AS n FROM cfiscal_avulsa_lab.orders WHERE customer_id='cliente-sintetico-01'",
      )
    ).rows[0].n,
    1,
  );
  // Somente resumo sanitizado sem recibo, credenciais, tokens, dados de cliente, resposta bruta.
  console.log(
    'RTC_E2E_OFFICIAL=' +
      JSON.stringify({
        motor: 'regular',
        pin: CFISCAL_RTC_PINS.regular,
        example: '101',
        state: direct.engineItemState,
        provenance: direct.provenance,
        cbsCents: direct.motorCbsCents,
        ibsCents: direct.motorIbsCents,
        differenceCbsCents: direct.differenceCbsCents,
        differenceIbsCents: direct.differenceIbsCents,
        directMatchesWeb: true,
        customerIsolation: true,
        reconsultationFree: true,
        payment: 'sandbox_verified',
        reportCreated: true,
      }),
  );
} finally {
  await app?.close();
  await pool.end();
}
