import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openPilot } from './core.mjs';
const cnpj = '00.000.000/0001-91',
  next = '00000000000272';
test('disabled before storage', () => assert.throws(() => openPilot({}), /pilot_disabled/));
test('one participant, binding, rollback, concurrent settlement and free repeat', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const rows = new Map(),
    keys = new Map();
  const subject = 'synthetic-person';
  const api = openPilot({
    enabled: true,
    db,
    participant: subject,
    seller: 'seller',
    application: 'app',
    authenticate: async (session) =>
      session
        ? { authenticated: true, subject: session === 'fixture-session' ? subject : 'someone-else' }
        : null,
    createOrder: async (input) => {
      assert.equal(input.idempotencyKey, input.external_reference);
      if (keys.has(input.idempotencyKey)) return keys.get(input.idempotencyKey);
      const suffix = String(keys.size + 1).padStart(12, '0'),
        id = 'ORD' + suffix;
      const status = { status: 'processed', status_detail: 'accredited' };
      const order = {
        ...input,
        ...status,
        id,
        total_paid_amount: '15.00',
        user_id: 'seller',
        integration_data: { application_id: 'app' },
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
      rows.set(id, order);
      keys.set(input.idempotencyKey, order);
      return order;
    },
    readOrder: async (id) => structuredClone(rows.get(id)),
  });
  const session = 'fixture-session';
  await assert.rejects(api.purchase(null, cnpj), /forbidden/);
  await assert.rejects(api.purchase(subject, cnpj), /forbidden/);
  await assert.rejects(api.purchase(session, 'invalid' + cnpj), /invalid_cnpj/);
  const pair = await Promise.all([
    api.purchase(session, cnpj),
    api.purchase(session, '00000000000191'),
  ]);
  assert.deepEqual(pair[0], pair[1]);
  assert.equal(keys.size, 1);
  const [id] = rows.keys();
  const order = rows.get(id);
  for (const [field, bad] of Object.entries({
    currency: 'USD',
    user_id: 'other',
    external_reference: 'other',
    total_paid_amount: '14.99',
    status: 'processing',
  })) {
    const previous = order[field];
    order[field] = bad;
    await assert.rejects(api.reconcile(id), /unconfirmed_order/);
    order[field] = previous;
  }
  db.exec(
    "CREATE TRIGGER fail_outbox BEFORE INSERT ON pilot_outbox BEGIN SELECT RAISE(ABORT,'fixture_abort'); END",
  );
  await assert.rejects(api.reconcile(id), /fixture_abort/);
  assert.equal((await api.consult(session, cnpj)).authorized, false);
  db.exec('DROP TRIGGER fail_outbox');
  const deliveries = await Promise.all([api.reconcile(id), api.reconcile(id)]);
  assert.deepEqual(deliveries.map((x) => x.replayed).sort(), [false, true]);
  assert.deepEqual(await api.purchase(session, cnpj), { authorized: true, amountCents: 0 });
  assert.equal((await api.consult(session, '00000000000191')).authorized, true);
  await assert.rejects(api.consult('other-session', cnpj), /forbidden/);
  assert.deepEqual(await api.consult(session, next), { authorized: false, amountCents: 1500 });
  assert.equal((await api.purchase(session, next)).amountCents, 1500);
  const second = [...rows.values()][1],
    payment = second.transactions.payments[0],
    fresh = payment.id;
  payment.id = order.transactions.payments[0].id;
  await assert.rejects(api.reconcile(second.id), /UNIQUE/);
  assert.equal((await api.consult(session, next)).authorized, false);
  payment.id = fresh;
  await api.reconcile(second.id);
  assert.equal((await api.consult(session, next)).amountCents, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pilot_outbox').get().n, 1);
});
