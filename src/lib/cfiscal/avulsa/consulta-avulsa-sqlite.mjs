/** Banco SQLite descartável para homologação local. NÃO é backend público nem banco de produção.
 * Node >=22 com node:sqlite. Uma transação BEGIN IMMEDIATE protege cada mutação.
 * verifyAccessSession e verifyBankCredit devem ser adaptadores confiáveis injetados pelo servidor.
 */
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const normCnpj = (value) => {
  const cnpj = String(value ?? '').replace(/\D/g, '');
  if (!/^\d{14}$/.test(cnpj)) throw Error('cnpj_invalido');
  return cnpj;
};
const normEmail = (value) => {
  const email = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('email_invalido');
  return email;
};
const check = (yes, message) => {
  if (!yes) throw Error(message);
};
export class ConsultaAvulsaSqlite {
  constructor({
    file,
    verifyAccessSession,
    verifyBankCredit,
    clock = () => Date.now(),
    outbox,
  } = {}) {
    check(typeof file === 'string' && file.length > 0, 'arquivo_local_obrigatorio');
    check(typeof verifyAccessSession === 'function', 'adaptador_access_obrigatorio');
    check(typeof verifyBankCredit === 'function', 'verificador_credito_obrigatorio');
    this.db = new DatabaseSync(file, { timeout: 1000 });
    this.access = verifyAccessSession;
    this.bank = verifyBankCredit;
    this.clock = clock;
    this.outbox = outbox ?? [];
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,customer TEXT NOT NULL,email TEXT NOT NULL,cnpj TEXT NOT NULL CHECK(length(cnpj)=14),amount INTEGER NOT NULL CHECK(amount=1500),state TEXT NOT NULL CHECK(state IN ('pending','paid')),txid TEXT UNIQUE,created_at INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_pending_per_cnpj ON orders(customer,cnpj) WHERE state='pending';
      CREATE TABLE IF NOT EXISTS credits(credit_id TEXT PRIMARY KEY,order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),source TEXT NOT NULL,statement_id TEXT,verified_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rights(customer TEXT NOT NULL,cnpj TEXT NOT NULL,order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),credit_id TEXT NOT NULL UNIQUE REFERENCES credits(credit_id),PRIMARY KEY(customer,cnpj));
      CREATE TABLE IF NOT EXISTS receipts(order_id TEXT NOT NULL REFERENCES orders(id),sha256 TEXT NOT NULL,parsed_txid TEXT,parsed_amount INTEGER,PRIMARY KEY(order_id,sha256));
      CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,customer TEXT NOT NULL,cnpj TEXT NOT NULL,competence TEXT NOT NULL,summary TEXT NOT NULL,limitations TEXT NOT NULL,created_at INTEGER NOT NULL,FOREIGN KEY(customer,cnpj) REFERENCES rights(customer,cnpj));
      CREATE TABLE IF NOT EXISTS invites(customer TEXT NOT NULL,email TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,expires_at INTEGER NOT NULL,used_at INTEGER,PRIMARY KEY(customer,email));
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,event TEXT NOT NULL,customer TEXT,order_id TEXT,reference TEXT,at INTEGER NOT NULL);`);
  }
  close() {
    this.db.close();
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  principal(session) {
    const a = this.access(session);
    check(a && a.authenticated === true && a.customerId, 'access_unauthorized');
    return { customer: String(a.customerId), email: normEmail(a.email) };
  }
  audit(event, customer, orderId, reference) {
    this.db
      .prepare('INSERT INTO audit(event,customer,order_id,reference,at) VALUES(?,?,?,?,?)')
      .run(event, customer, orderId ?? null, reference ?? null, this.clock());
  }
  order({ session, cnpj, requestId }) {
    const who = this.principal(session),
      taxId = normCnpj(cnpj);
    check(typeof requestId === 'string' && requestId.length > 0, 'request_id_invalido');
    return this.transaction(() => {
      const old = this.db.prepare('SELECT * FROM orders WHERE id=?').get(requestId);
      if (old) {
        check(
          old.customer === who.customer && old.email === who.email && old.cnpj === taxId,
          'idempotencia_conflitante',
        );
        return { ...old, newOrder: false };
      }
      const right = this.db
        .prepare('SELECT order_id FROM rights WHERE customer=? AND cnpj=?')
        .get(who.customer, taxId);
      if (right)
        return {
          type: 'reconsulta_gratuita',
          amount: 0,
          orderId: right.order_id,
          customer: who.customer,
          cnpj: taxId,
          newOrder: false,
          pix: null,
        };
      const pending = this.db
        .prepare("SELECT * FROM orders WHERE customer=? AND cnpj=? AND state='pending'")
        .get(who.customer, taxId);
      if (pending) return { ...pending, newOrder: false };
      this.db
        .prepare(
          "INSERT INTO orders(id,customer,email,cnpj,amount,state,created_at) VALUES(?,?,?,?,1500,'pending',?)",
        )
        .run(requestId, who.customer, who.email, taxId, this.clock());
      this.audit('order_created', who.customer, requestId);
      return {
        ...this.db.prepare('SELECT * FROM orders WHERE id=?').get(requestId),
        newOrder: true,
      };
    });
  }
  pix({ session, orderId, txid }) {
    const who = this.principal(session);
    return this.transaction(() => {
      const o = this.db
        .prepare('SELECT * FROM orders WHERE id=? AND customer=?')
        .get(orderId, who.customer);
      check(o && o.state === 'pending', 'pedido_nao_pendente');
      check(txid && typeof txid === 'string', 'txid_invalido');
      if (o.txid) {
        check(o.txid === txid, 'pix_ja_criado');
        return { txid: o.txid, amount: o.amount, simulated: true };
      }
      this.db.prepare('UPDATE orders SET txid=? WHERE id=?').run(txid, orderId);
      this.audit('pix_simulated', who.customer, orderId);
      return { txid, amount: o.amount, simulated: true };
    });
  }
  receipt({ session, orderId, sha256, parsedTxid = null, parsedAmount = null }) {
    const who = this.principal(session);
    return this.transaction(() => {
      const o = this.db
        .prepare('SELECT * FROM orders WHERE id=? AND customer=?')
        .get(orderId, who.customer);
      check(o && o.state === 'pending', 'pedido_nao_pendente');
      check(/^[a-f0-9]{64}$/i.test(sha256), 'comprovante_hash_invalido');
      const hash = sha256.toLowerCase(),
        old = this.db.prepare('SELECT sha256 FROM receipts WHERE order_id=?').get(orderId);
      check(!old || old.sha256 === hash, 'comprovante_divergente');
      this.db
        .prepare(
          'INSERT OR IGNORE INTO receipts(order_id,sha256,parsed_txid,parsed_amount) VALUES(?,?,?,?)',
        )
        .run(orderId, hash, parsedTxid, parsedAmount);
      this.audit('receipt_unverified', who.customer, orderId);
      return { status: 'pending_independent_confirmation', sha256: hash };
    });
  }
  /** Apenas operador confiável de laboratório chama settle. O pedido cliente nunca fornece "verified". */
  settle({
    orderId,
    creditId,
    txid,
    amount,
    source,
    statementId = null,
    reviewers = [],
    creditedAt,
  }) {
    return this.transaction(() => {
      const o = this.db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
      check(o && o.txid, 'pedido_pix_inexistente');
      if (o.state === 'paid') {
        const saved = this.db.prepare('SELECT * FROM rights WHERE order_id=?').get(orderId);
        check(saved && saved.credit_id === creditId, 'credito_duplicado');
        return { ...saved, replayed: true };
      }
      check(['psp_sandbox', 'bank_statement_sandbox'].includes(source), 'fonte_nao_isolada');
      check(
        typeof creditId === 'string' &&
          creditId.length > 0 &&
          txid === o.txid &&
          amount === o.amount,
        'credito_divergente',
      );
      check(creditedAt && Number.isFinite(Date.parse(creditedAt)), 'data_credito_invalida');
      if (source === 'bank_statement_sandbox')
        check(statementId && new Set(reviewers).size >= 2, 'auditoria_manual_insuficiente');
      check(
        this.bank({
          orderId,
          creditId,
          txid,
          amount,
          source,
          statementId,
          reviewers,
          creditedAt,
        }) === true,
        'credito_sem_confirmacao_independente',
      );
      check(
        !this.db.prepare('SELECT 1 FROM credits WHERE credit_id=?').get(creditId),
        'credito_reutilizado',
      );
      check(
        !this.db
          .prepare('SELECT 1 FROM rights WHERE customer=? AND cnpj=?')
          .get(o.customer, o.cnpj),
        'cnpj_ja_liberado',
      );
      this.db
        .prepare(
          'INSERT INTO credits(credit_id,order_id,source,statement_id,verified_at) VALUES(?,?,?,?,?)',
        )
        .run(creditId, orderId, source, statementId, this.clock());
      this.db
        .prepare('INSERT INTO rights(customer,cnpj,order_id,credit_id) VALUES(?,?,?,?)')
        .run(o.customer, o.cnpj, orderId, creditId);
      this.db.prepare("UPDATE orders SET state='paid' WHERE id=?").run(orderId);
      this.audit('credit_confirmed', o.customer, orderId, creditId);
      return {
        ...this.db.prepare('SELECT * FROM rights WHERE order_id=?').get(orderId),
        replayed: false,
      };
    });
  }
  canConsult({ session, cnpj }) {
    const who = this.principal(session),
      taxId = normCnpj(cnpj);
    const right = this.db
      .prepare('SELECT * FROM rights WHERE customer=? AND cnpj=?')
      .get(who.customer, taxId);
    check(right, 'cnpj_nao_autorizado');
    return { ...right };
  }
  consult({ session, cnpj, reportId, sourceData }) {
    const who = this.principal(session),
      taxId = normCnpj(cnpj);
    check(reportId, 'relatorio_id_invalido');
    return this.transaction(() => {
      check(
        this.db
          .prepare('SELECT 1 FROM rights WHERE customer=? AND cnpj=?')
          .get(who.customer, taxId),
        'cnpj_nao_autorizado',
      );
      const saved = this.db.prepare('SELECT * FROM reports WHERE id=?').get(reportId);
      if (saved) {
        check(
          saved.customer === who.customer && saved.cnpj === taxId,
          'relatorio_ou_cliente_divergente',
        );
        return { ...saved, replayed: true };
      }
      if (
        !sourceData ||
        !sourceData.cnpj ||
        normCnpj(sourceData.cnpj) !== taxId ||
        !/^\d{4}-\d{2}$/.test(sourceData.competence ?? '') ||
        sourceData.documentsVerified !== true
      ) {
        return {
          status: 'awaiting_fiscal_data',
          required: ['competencia', 'documentacao_fiscal_verificavel'],
        };
      }
      const summary = String(sourceData.summary || 'Conferência aritmética limitada');
      const limits =
        'CNPJ isolado não determina tributos. Sem assinatura/XSD nem apuração fiscal integral.';
      this.db
        .prepare(
          'INSERT INTO reports(id,customer,cnpj,competence,summary,limitations,created_at) VALUES(?,?,?,?,?,?,?)',
        )
        .run(reportId, who.customer, taxId, sourceData.competence, summary, limits, this.clock());
      this.audit('report_created_free', who.customer, null, reportId);
      return {
        ...this.db.prepare('SELECT * FROM reports WHERE id=?').get(reportId),
        replayed: false,
      };
    });
  }
  report({ session, cnpj, reportId }) {
    const who = this.principal(session),
      taxId = normCnpj(cnpj);
    const r = this.db
      .prepare('SELECT * FROM reports WHERE id=? AND customer=? AND cnpj=?')
      .get(reportId, who.customer, taxId);
    check(r, 'relatorio_nao_autorizado');
    return { ...r };
  }
  /** Caixa de correio local: outbox recebe instrução de convite, nunca senha ou e-mail externo. */
  account({ session, cnpj, accountExists, inviteToken, expiresAt }) {
    const who = this.principal(session),
      taxId = normCnpj(cnpj);
    this.canConsult({ session, cnpj: taxId });
    if (accountExists === true) return { next: 'login', email: who.email };
    check(
      typeof inviteToken === 'string' && inviteToken.length >= 24 && expiresAt > this.clock(),
      'convite_invalido',
    );
    return this.transaction(() => {
      const existing = this.db
        .prepare('SELECT * FROM invites WHERE customer=? AND email=?')
        .get(who.customer, who.email);
      if (existing && !existing.used_at && existing.expires_at > this.clock())
        return { next: 'invite_existing', expiresAt: existing.expires_at };
      const tokenHash = createHash('sha256').update(inviteToken).digest('hex');
      this.db
        .prepare(
          `INSERT INTO invites(customer,email,token_hash,expires_at,used_at) VALUES(?,?,?,?,NULL)
        ON CONFLICT(customer,email) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,used_at=NULL`,
        )
        .run(who.customer, who.email, tokenHash, expiresAt);
      this.audit('invite_prepared_local', who.customer);
      this.outbox.push({
        to: who.email,
        subject: 'Convite CFiscal (teste local)',
        token: inviteToken,
      });
      return { next: 'invite_local_outbox', expiresAt };
    });
  }
  redeem({ session, inviteToken }) {
    const who = this.principal(session);
    return this.transaction(() => {
      const hash = createHash('sha256').update(inviteToken).digest('hex');
      const i = this.db
        .prepare('SELECT * FROM invites WHERE customer=? AND email=? AND token_hash=?')
        .get(who.customer, who.email, hash);
      check(i && i.used_at === null && i.expires_at > this.clock(), 'convite_invalido_ou_expirado');
      this.db
        .prepare('UPDATE invites SET used_at=? WHERE customer=? AND email=?')
        .run(this.clock(), who.customer, who.email);
      return { next: 'access_create_own_password' };
    });
  }
}
