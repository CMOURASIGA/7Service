import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConsultaAvulsaIsolada } from './consulta-avulsa.mjs';
const C = '12345678000199',
  E = 'teste@example.invalid',
  H = 'a'.repeat(64);
const make = () =>
  new ConsultaAvulsaIsolada({
    clock: () => 1000,
    verifyCredit: (e) => e.creditId !== 'nao_confirmado',
  });
const order = (d, id = 'p1', owner = 'cliente1', cnpj = C, authenticated = true) =>
  d.order({
    customerId: owner,
    email: E,
    cnpj,
    requestId: id,
    principal: authenticated ? { authenticated: true, owner } : null,
  });
const pay = (d, id = 'p1', source = 'psp', credit = 'cred1') => {
  const o = d.orders.get(id);
  d.pixIntent({ orderId: id, txid: 'pix' + id, amountCents: o.amountCents, expiresAt: 9000 });
  return d.settle({
    orderId: id,
    creditId: credit,
    txid: 'pix' + id,
    amountCents: o.amountCents,
    source,
    bankStatementId: source === 'manual_bank_statement' ? 'extrato-1' : undefined,
    reviewers: ['analista1', 'analista2'],
    creditedAt: '2026-12-11T10:00:00Z',
  });
};
test('primeira consulta R$15 e reapertura gratuita', () => {
  const d = make();
  assert.equal(order(d).amountCents, 1500);
  pay(d);
  const p = { authenticated: true, owner: 'cliente1' };
  const r = d.consult({
    orderId: 'p1',
    principal: p,
    cnpj: C,
    reportId: 'r1',
    sourceData: { cnpj: C, competence: '2027-01', documentsVerified: true },
  });
  assert.equal(r.status, 'completed');
  assert.equal(d.view({ reportId: 'r1', principal: p, cnpj: C }).id, 'r1');
  assert.equal(d.consult({ orderId: 'p1', principal: p, cnpj: C, reportId: 'r1' }).id, 'r1');
  assert.equal(d.orders.size, 1);
});
test('reconsulta gratuita sem novo pedido e sem gastar crédito, CNPJ com e sem máscara', () => {
  const d = make();
  assert.equal(order(d).amountCents, 1500);
  // Pedido pendente repetido para o mesmo CNPJ não gera nova cobrança.
  assert.equal(order(d, 'p2').id, 'p1');
  assert.equal(d.orders.size, 1);
  pay(d);
  const p = { authenticated: true, owner: 'cliente1' };
  const first = d.consult({
    orderId: 'p1',
    principal: p,
    cnpj: C,
    reportId: 'r1',
    sourceData: { cnpj: C, competence: '2027-01', documentsVerified: true },
  });
  assert.equal(first.status, 'completed');
  const free = order(d, 'p3', 'cliente1', '12.345.678/0001-99');
  assert.equal(free.type, 'reconsulta_gratuita');
  assert.equal(free.amountCents, 0);
  assert.equal(free.pix, null);
  assert.equal(free.newOrder, false);
  assert.equal(d.orders.size, 1);
  const repeat = d.consult({
    orderId: 'p1',
    principal: p,
    cnpj: '12.345.678/0001-99',
    reportId: 'r2',
    sourceData: { cnpj: '12.345.678/0001-99', competence: '2027-02', documentsVerified: true },
  });
  assert.equal(repeat.status, 'completed');
  assert.equal(d.orders.size, 1);
  assert.equal(d.reports.size, 2);
  assert.equal(d.view({ reportId: 'r1', principal: p, cnpj: C }).id, 'r1');
  assert.equal(order(d, 'p4', 'outro').amountCents, 1500);
  assert.equal(order(d, 'p5', 'cliente1', '11111111000111').amountCents, 1500);
  assert.equal(d.orders.size, 3);
});
test('comprovante sozinho não libera, repetição e divergência', () => {
  const d = make();
  order(d);
  d.receipt({ orderId: 'p1', sha256: H, parsed: { amountCents: 1500 } });
  assert.equal(d.orders.get('p1').status, 'awaiting_payment');
  assert.equal(d.receipt({ orderId: 'p1', sha256: H }).status, 'unverified');
  assert.throws(
    () => d.receipt({ orderId: 'p1', sha256: 'b'.repeat(64) }),
    /comprovante_divergente/,
  );
  assert.throws(
    () =>
      d.consult({ orderId: 'p1', principal: { authenticated: true, owner: 'cliente1' }, cnpj: C }),
    /pagamento_nao_confirmado/,
  );
});
test('crédito divergente, não verificado e duplicado bloqueados', () => {
  const d = make();
  order(d);
  d.pixIntent({ orderId: 'p1', txid: 'pixp1', amountCents: 1500, expiresAt: 9000 });
  const base = {
    orderId: 'p1',
    creditId: 'cred1',
    txid: 'pixp1',
    amountCents: 1500,
    source: 'psp',
    creditedAt: '2026-12-11T10:00:00Z',
  };
  assert.throws(() => d.settle({ ...base, creditId: 'nao_confirmado' }), /credito_nao_verificado/);
  assert.throws(() => d.settle({ ...base, amountCents: 1000 }), /credito_divergente/);
  d.settle(base);
  assert.equal(d.settle(base).id, 'right:p1');
  order(d, 'p2', 'outro');
  d.pixIntent({ orderId: 'p2', txid: 'pixp2', amountCents: 1500, expiresAt: 9000 });
  assert.throws(() => d.settle({ ...base, orderId: 'p2', txid: 'pixp2' }), /credito_reutilizado/);
});
test('conciliação manual exige dois responsáveis e extrato', () => {
  const d = make();
  order(d);
  d.pixIntent({ orderId: 'p1', txid: 'pixp1', amountCents: 1500, expiresAt: 9000 });
  const e = {
    orderId: 'p1',
    creditId: 'c',
    txid: 'pixp1',
    amountCents: 1500,
    source: 'manual_bank_statement',
    verified: true,
    creditedAt: '2026-12-11T10:00:00Z',
  };
  assert.throws(() => d.settle(e), /dupla_auditoria/);
  assert.equal(
    d.settle({ ...e, bankStatementId: 'extrato', reviewers: ['A', 'B'] }).status,
    'available',
  );
});
test('convite único expirável e conta existente', () => {
  const d = make();
  order(d);
  pay(d);
  assert.deepEqual(d.account({ orderId: 'p1', existingAccount: { owner: 'cliente1', email: E } }), {
    next: 'login',
    email: E,
  });
  const i = d.account({ orderId: 'p1', inviteId: 'tok1', expiresAt: 2000 });
  assert.equal(i.next, 'invite');
  assert.equal(d.account({ orderId: 'p1', inviteId: 'tok2', expiresAt: 3000 }).inviteId, 'tok1');
  assert.equal(
    d.redeemInvite({ owner: 'cliente1', email: E, inviteId: 'tok1' }).next,
    'create_own_password_in_access',
  );
  assert.throws(
    () => d.redeemInvite({ owner: 'cliente1', email: E, inviteId: 'tok1' }),
    /expirado/,
  );
});
test('sem dados fiscais não consome direito; acesso cruzado negado', () => {
  const d = make();
  order(d);
  pay(d);
  const own = { authenticated: true, owner: 'cliente1' };
  assert.equal(
    d.consult({ orderId: 'p1', principal: own, cnpj: C, sourceData: {} }).status,
    'awaiting_fiscal_data',
  );
  assert.equal(d.orders.get('p1').entitlement.status, 'available');
  assert.throws(
    () => d.consult({ orderId: 'p1', principal: { authenticated: true, owner: 'outro' }, cnpj: C }),
    /acesso_negado/,
  );
  assert.throws(
    () => d.consult({ orderId: 'p1', principal: own, cnpj: '11111111000111' }),
    /cnpj_nao_autorizado/,
  );
});

test('reconsulta só para proprietário autenticado e sem consumo de crédito', () => {
  const d = make();
  order(d);
  pay(d);
  const before = d.orders.size;
  assert.throws(() => order(d, 'p2', 'cliente1', C, false), /autenticacao_obrigatoria/);
  assert.equal(order(d, 'p3').amountCents, 0);
  assert.equal(d.orders.size, before);
  assert.equal(d.orders.get('p1').entitlement.status, 'available');
  assert.equal(d.orders.get('p1').entitlement.creditId, 'cred1');
});
