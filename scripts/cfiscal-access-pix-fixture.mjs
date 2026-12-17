// Controlled Orders and signed deliveries inside the disposable Access runner.
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { verifyMercadoPagoOrderWebhook } from '../src/lib/cfiscal/order-webhook.ts';
import { ConsultaAvulsaPostgres } from '../src/lib/cfiscal/avulsa/consulta-avulsa-postgres.mjs';

export async function confirmPixEvents(pool) {
  assert.equal(process.env.CFISCAL_PIX_EVENTS_LAB, 'true');
  assert.equal(
    (await pool.query('select current_database() as db')).rows[0].db,
    'cfiscal_avulsa_disposable',
  );
  const secret = randomBytes(32);
  const orders = new Map();
  const owners = [];
  let reads = 0;
  let origin;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname.startsWith('/v1/orders/')) {
        const order = orders.get(url.pathname.slice('/v1/orders/'.length));
        if (!order) return res.writeHead(404).end();
        reads++;
        return res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify(order));
      }
      if (req.method !== 'POST' || url.pathname !== '/events') return res.writeHead(404).end();
      const signed = verifyMercadoPagoOrderWebhook(url.href, new Headers(req.headers), secret);
      if (!signed.valid) return res.writeHead(401).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const event = JSON.parse(Buffer.concat(chunks));
      if (event.type !== 'order' || event.live_mode !== false || event.data?.id !== signed.orderId)
        return res.writeHead(400).end();
      const { rows } = await pool.query(
        'SELECT id,amount_cents FROM cfiscal_avulsa_lab.orders WHERE txid=$1',
        [signed.orderId],
      );
      const purchase = rows[0];
      assert.equal(purchase?.amount_cents, 1500);
      const result = await fetch(origin + '/v1/orders/' + signed.orderId, { redirect: 'error' });
      assert.equal(result.status, 200);
      const order = await result.json();
      assert.equal(order.id, signed.orderId);
      assert.equal(order.external_reference, purchase.id);
      assert.equal(order.user_id, 'fixture-seller');
      assert.equal(order.integration_data.application_id, 'fixture-app');
      assert.equal(order.currency, 'BRL');
      assert.equal(order.total_amount, '15.00');
      assert.equal(order.total_paid_amount, '15.00');
      assert.equal(order.transactions.payments.length, 1);
      const [payment] = order.transactions.payments;
      for (const entry of [order, payment]) {
        assert.equal(entry.status, 'processed');
        assert.equal(entry.status_detail, 'accredited');
      }
      assert.equal(payment.amount, '15.00');
      assert.equal(payment.paid_amount, '15.00');
      assert.match(payment.id, /^PAY[A-F0-9]+$/);
      assert.deepEqual(payment.payment_method, { id: 'pix', type: 'bank_transfer' });
      const credit = {
        orderId: purchase.id,
        txid: order.id,
        creditId: payment.id,
        amountCents: 1500,
        creditedAt: order.last_updated_date,
        source: 'psp_sandbox',
      };
      const service = new ConsultaAvulsaPostgres({
        pool,
        resolveAccessIdentity: () => null,
        verifyIndependentCredit: (candidate) =>
          Object.keys(credit).every((k) => candidate[k] === credit[k]),
      });
      await service.settle(credit);
      res.writeHead(204).end();
    } catch {
      res.writeHead(422).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const cnpj of ['00000000000191', '11111111000191']) {
      const customerId = randomUUID(),
        email = 'fixture-' + customerId + '@example.invalid';
      const ledger = new ConsultaAvulsaPostgres({
        pool,
        resolveAccessIdentity: () => ({ authenticated: true, customerId, email }),
        verifyIndependentCredit: () => false,
      });
      const purchase = await ledger.order({ cnpj, requestId: randomUUID() });
      assert.equal((await ledger.order({ cnpj, requestId: randomUUID() })).id, purchase.id);
      const suffix = randomBytes(13).toString('hex').toUpperCase(),
        id = 'ORD' + suffix;
      await ledger.pix({ orderId: purchase.id, txid: id });
      const status = { status: 'processed', status_detail: 'accredited' };
      const order = {
        ...status,
        id,
        external_reference: purchase.id,
        currency: 'BRL',
        total_amount: '15.00',
        total_paid_amount: '14.99',
        user_id: 'fixture-seller',
        integration_data: { application_id: 'fixture-app' },
        last_updated_date: new Date().toISOString(),
        transactions: {
          payments: [
            {
              ...status,
              id: 'PAY' + suffix,
              amount: '15.00',
              paid_amount: '15.00',
              payment_method: { id: 'pix', type: 'bank_transfer' },
            },
          ],
        },
      };
      orders.set(id, order);
      const ts = String(Date.now()),
        rid = randomUUID();
      const digest = createHmac('sha256', secret)
        .update('id:' + id.toLowerCase() + ';request-id:' + rid + ';ts:' + ts + ';')
        .digest('hex');
      const send = (signature) =>
        fetch(origin + '/events?data.id=' + id, {
          method: 'POST',
          redirect: 'error',
          headers: { 'x-signature': 'ts=' + ts + ',v1=' + signature, 'x-request-id': rid },
          body: JSON.stringify({ type: 'order', live_mode: false, data: { id } }),
        });
      const before = reads;
      assert.equal((await send('0'.repeat(64))).status, 401);
      assert.equal(reads, before);
      assert.equal((await send(digest)).status, 422);
      assert.equal(
        (
          await pool.query('select 1 from cfiscal_avulsa_lab.rights where order_id=$1', [
            purchase.id,
          ])
        ).rowCount,
        0,
      );
      order.total_paid_amount = '15.00';
      const pair = await Promise.all([send(digest), send(digest)]);
      assert.deepEqual(
        pair.map((r) => r.status),
        [204, 204],
      );
      assert.equal(reads, before + 3);
      const rights = await pool.query(
        'select customer_id,cnpj from cfiscal_avulsa_lab.rights where order_id=$1',
        [purchase.id],
      );
      assert.deepEqual(rights.rows, [{ customer_id: customerId, cnpj }]);
      owners.push({ id: purchase.id, customerId, email, cnpj });
    }
    console.log('CFISCAL_SIGNED_PIX_EVENTS=PASS');
    return owners;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
