import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ConsultaAvulsaPostgres } from '../src/lib/cfiscal/avulsa/consulta-avulsa-postgres.mjs';
import {
  CfiscalSyntheticStatementReconciler,
  createLabOperator,
} from '../src/lib/cfiscal/avulsa/cfiscal-synthetic-statement.mjs';

export async function confirmTestOrders(pool) {
  const current = await pool.query('select current_database() as name');
  assert.equal(current.rows[0].name, 'cfiscal_avulsa_disposable');
  const fixture = new URL(
    '../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
    import.meta.url,
  );
  await pool.query(await readFile(fixture, 'utf8'));
  if (process.env.CFISCAL_PIX_EVENTS_LAB === 'true') {
    const { confirmPixEvents } = await import('./cfiscal-access-pix-fixture.mjs');
    return confirmPixEvents(pool);
  }
  const operator = createLabOperator();
  const ledger = new CfiscalSyntheticStatementReconciler({ pool, operatorSecret: operator.secret });
  const service = new ConsultaAvulsaPostgres({
    pool,
    resolveAccessIdentity: async () => {
      throw Error('no_customer_session_before_invitation');
    },
    verifyIndependentCredit: (entry) => ledger.verify(entry),
  });
  const owners = [];
  for (const cnpj of ['00000000000191', '11111111000191']) {
    const id = randomUUID();
    const customerId = randomUUID();
    const email = 'fixture-' + customerId + '@example.invalid';
    const txid = 'lab-' + id;
    const creditId = 'credit-' + id;
    await pool.query(
      'insert into cfiscal_avulsa_lab.orders(id,customer_id,email,cnpj,txid) values($1,$2,$3,$4,$5)',
      [id, customerId, email, cnpj, txid],
    );
    const right = () =>
      pool.query(
        'select order_id from cfiscal_avulsa_lab.rights where customer_id=$1 and cnpj=$2',
        [customerId, cnpj],
      );
    await assert.rejects(
      ledger.reconcile({ operator: operator.credential, orderId: id, creditId, service }),
      /credito_nao_encontrado/,
    );
    assert.equal((await right()).rowCount, 0);
    await ledger.record({
      operator: operator.credential,
      entry: {
        orderId: id,
        txid,
        creditId,
        statementId: 'synthetic-' + id,
        status: 'settled',
        amountCents: 1500,
        creditedAt: new Date().toISOString(),
      },
    });
    assert.equal((await right()).rowCount, 0);
    await ledger.reconcile({ operator: operator.credential, orderId: id, creditId, service });
    assert.deepEqual((await right()).rows, [{ order_id: id }]);
    owners.push({ id, customerId, email, cnpj });
  }
  return owners;
}
