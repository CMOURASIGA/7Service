import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConsultaAvulsaSqlite } from './consulta-avulsa-sqlite.mjs';
const A = '12345678000199',
  B = '11111111000111',
  S1 = { id: 'a' },
  S2 = { id: 'b' },
  SA = { id: 'anonymous' };
const profiles = {
  a: { authenticated: true, customerId: 'customer-a', email: 'a@example.invalid' },
  b: { authenticated: true, customerId: 'customer-b', email: 'b@example.invalid' },
};
const setup = () => {
  const folder = mkdtempSync(join(tmpdir(), 'cfiscal-transaction-'));
  const file = join(folder, 'test.sqlite');
  const outbox = [];
  const open = () =>
    new ConsultaAvulsaSqlite({
      file,
      outbox,
      clock: () => 1000,
      verifyAccessSession: (s) => profiles[s?.id] ?? null,
      verifyBankCredit: (c) => c.creditId !== 'unverified',
    });
  const close = () => rmSync(folder, { recursive: true, force: true });
  return { open, close, outbox };
};
const newOrder = (d, s = S1, c = A, id = 'o1') => d.order({ session: s, cnpj: c, requestId: id });
const pix = (d, s = S1, id = 'o1', txid = 'tx1') => d.pix({ session: s, orderId: id, txid });
const settle = (d, id = 'o1', creditId = 'bank1', txid = 'tx1', source = 'psp_sandbox') =>
  d.settle({
    orderId: id,
    creditId,
    txid,
    amount: 1500,
    source,
    creditedAt: '2026-12-11T11:00:00Z',
    statementId: source === 'bank_statement_sandbox' ? 'statement-synth' : null,
    reviewers: ['auditor1', 'auditor2'],
  });
const docs = (c) => ({
  cnpj: c,
  competence: '2027-01',
  documentsVerified: true,
  summary: 'Demonstração sintética',
});

test('único pedido, PIX R$15, comprovante não libera e gratuidade após confirmação', () => {
  const x = setup();
  try {
    const d = x.open();
    assert.equal(newOrder(d).amount, 1500);
    assert.equal(newOrder(d, S1, '12.345.678/0001-99', 'o2').id, 'o1');
    assert.equal(pix(d).amount, 1500);
    assert.equal(
      d.receipt({ session: S1, orderId: 'o1', sha256: 'a'.repeat(64) }).status,
      'pending_independent_confirmation',
    );
    assert.throws(() => d.canConsult({ session: S1, cnpj: A }), /cnpj_nao_autorizado/);
    assert.throws(() => settle(d, 'o1', 'unverified'), /sem_confirmacao_independente/);
    assert.equal(settle(d).cnpj, A);
    assert.equal(settle(d).replayed, true);
    assert.equal(newOrder(d, S1, '12.345.678/0001-99', 'o3').amount, 0);
    assert.equal(d.db.prepare('SELECT count(*) AS n FROM orders').get().n, 1);
    assert.equal(
      d.consult({ session: S1, cnpj: A, reportId: 'r1', sourceData: docs(A) }).replayed,
      false,
    );
    assert.equal(
      d.consult({ session: S1, cnpj: A, reportId: 'r2', sourceData: docs(A) }).replayed,
      false,
    );
    assert.equal(d.report({ session: S1, cnpj: A, reportId: 'r1' }).id, 'r1');
    assert.equal(d.db.prepare('SELECT count(*) AS n FROM credits').get().n, 1);
    d.close();
  } finally {
    x.close();
  }
});

test('persistência após reinício, reconsulta sem novo PIX e CNPJ distinto R$15', () => {
  const x = setup();
  try {
    let d = x.open();
    newOrder(d);
    pix(d);
    settle(d);
    d.close();
    d = x.open();
    assert.equal(newOrder(d, S1, A, 'afterRestart').type, 'reconsulta_gratuita');
    assert.equal(newOrder(d, S1, B, 'otherCnpj').amount, 1500);
    assert.equal(d.db.prepare('SELECT count(*) n FROM rights').get().n, 1);
    d.close();
  } finally {
    x.close();
  }
});

test('concorrência por conexões: apenas um pedido e um direito, crédito não reutilizável', () => {
  const x = setup();
  try {
    const d1 = x.open(),
      d2 = x.open();
    assert.equal(newOrder(d1).newOrder, true);
    assert.equal(newOrder(d2, S1, A, 'o2').id, 'o1');
    pix(d1);
    assert.equal(settle(d2).replayed, false);
    assert.equal(newOrder(d1, S1, A, 'o3').amount, 0);
    assert.equal(d1.db.prepare('SELECT count(*) n FROM rights').get().n, 1);
    newOrder(d1, S2, A, 'otherOwner');
    pix(d2, S2, 'otherOwner', 'txOther');
    assert.throws(() => settle(d1, 'otherOwner', 'bank1', 'txOther'), /credito_reutilizado/);
    assert.equal(d1.db.prepare('SELECT count(*) n FROM rights').get().n, 1);
    d1.close();
    d2.close();
  } finally {
    x.close();
  }
});

test('Access: nenhum cliente pode consultar, gerar relatório ou acessar dados de outro', () => {
  const x = setup();
  try {
    const d = x.open();
    newOrder(d);
    pix(d);
    settle(d);
    assert.throws(() => d.canConsult({ session: SA, cnpj: A }), /access_unauthorized/);
    assert.throws(() => d.canConsult({ session: S2, cnpj: A }), /cnpj_nao_autorizado/);
    assert.throws(
      () => d.consult({ session: S2, cnpj: A, reportId: 'other', sourceData: docs(A) }),
      /cnpj_nao_autorizado/,
    );
    d.consult({ session: S1, cnpj: A, reportId: 'r1', sourceData: docs(A) });
    assert.throws(
      () => d.report({ session: S2, cnpj: A, reportId: 'r1' }),
      /relatorio_nao_autorizado/,
    );
    assert.throws(
      () => d.report({ session: S1, cnpj: B, reportId: 'r1' }),
      /relatorio_nao_autorizado/,
    );
    assert.equal(newOrder(d, S2, A, 'ownPurchase').amount, 1500);
    d.close();
  } finally {
    x.close();
  }
});

test('comprovante divergente e confirmação de valor e txid incorretos não liberam', () => {
  const x = setup();
  try {
    const d = x.open();
    newOrder(d);
    pix(d);
    d.receipt({ session: S1, orderId: 'o1', sha256: 'a'.repeat(64) });
    assert.throws(
      () => d.receipt({ session: S1, orderId: 'o1', sha256: 'b'.repeat(64) }),
      /comprovante_divergente/,
    );
    assert.throws(
      () =>
        d.settle({
          orderId: 'o1',
          creditId: 'credit',
          txid: 'wrong',
          amount: 1500,
          source: 'psp_sandbox',
          creditedAt: '2026-12-11T11:00:00Z',
        }),
      /credito_divergente/,
    );
    assert.throws(
      () =>
        d.settle({
          orderId: 'o1',
          creditId: 'credit',
          txid: 'tx1',
          amount: 1000,
          source: 'psp_sandbox',
          creditedAt: '2026-12-11T11:00:00Z',
        }),
      /credito_divergente/,
    );
    assert.equal(d.db.prepare('SELECT count(*) n FROM rights').get().n, 0);
    d.close();
  } finally {
    x.close();
  }
});

test('convite único, expirável, outbox somente local e conta existente', () => {
  const x = setup();
  try {
    const d = x.open();
    newOrder(d);
    pix(d);
    settle(d);
    assert.equal(d.account({ session: S1, cnpj: A, accountExists: true }).next, 'login');
    assert.equal(x.outbox.length, 0);
    assert.equal(
      d.account({
        session: S1,
        cnpj: A,
        accountExists: false,
        inviteToken: '1234567890abcdefghijklmnop',
        expiresAt: 9000,
      }).next,
      'invite_local_outbox',
    );
    assert.equal(x.outbox.length, 1);
    assert.equal(
      d.account({
        session: S1,
        cnpj: A,
        accountExists: false,
        inviteToken: 'abcdefghijklmnopqrstuvwxyz',
        expiresAt: 9000,
      }).next,
      'invite_existing',
    );
    assert.equal(x.outbox.length, 1);
    assert.equal(
      d.redeem({ session: S1, inviteToken: '1234567890abcdefghijklmnop' }).next,
      'access_create_own_password',
    );
    assert.throws(
      () => d.redeem({ session: S1, inviteToken: '1234567890abcdefghijklmnop' }),
      /expirado/,
    );
    d.close();
  } finally {
    x.close();
  }
});

test('dados fiscais insuficientes não geram relatório, sem consumo', () => {
  const x = setup();
  try {
    const d = x.open();
    newOrder(d);
    pix(d);
    settle(d);
    assert.equal(
      d.consult({ session: S1, cnpj: A, reportId: 'r1', sourceData: {} }).status,
      'awaiting_fiscal_data',
    );
    assert.equal(d.db.prepare('SELECT count(*) n FROM reports').get().n, 0);
    assert.equal(newOrder(d, S1, A, 'free').amount, 0);
    d.close();
  } finally {
    x.close();
  }
});
test('conciliação manual exige extrato e dois auditores, sem liberar se falhar', () => {
  const x = setup();
  try {
    const d = x.open();
    newOrder(d);
    pix(d);
    const base = {
      orderId: 'o1',
      creditId: 'manual1',
      txid: 'tx1',
      amount: 1500,
      source: 'bank_statement_sandbox',
      creditedAt: '2026-12-11T11:00:00Z',
    };
    assert.throws(
      () => d.settle({ ...base, statementId: 'extrato', reviewers: ['um'] }),
      /auditoria_manual_insuficiente/,
    );
    assert.throws(() => d.canConsult({ session: S1, cnpj: A }), /cnpj_nao_autorizado/);
    const approved = d.settle({
      ...base,
      statementId: 'extrato',
      reviewers: ['auditor1', 'auditor2'],
    });
    assert.equal(approved.credit_id, 'manual1');
    assert.equal(d.db.prepare('SELECT count(*) n FROM rights').get().n, 1);
    d.close();
  } finally {
    x.close();
  }
});
test('trava concorrente impede gravação intermediária e mantém integridade após rollback', () => {
  const x = setup();
  try {
    const a = x.open(),
      b = x.open();
    a.db.exec('BEGIN IMMEDIATE');
    assert.throws(() => newOrder(b, S1, A, 'locked'), /locked|busy|SQLITE_BUSY/i);
    a.db.exec('ROLLBACK');
    assert.equal(newOrder(b, S1, A, 'after').newOrder, true);
    assert.equal(a.db.prepare('SELECT count(*) n FROM orders').get().n, 1);
    a.close();
    b.close();
  } finally {
    x.close();
  }
});
