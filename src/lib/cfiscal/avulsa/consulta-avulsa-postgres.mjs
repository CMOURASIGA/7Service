import { createHash } from 'node:crypto';
// Postgres lab only. Pool must be passed by server, never constructed using production env.
const sql = 'cfiscal_avulsa_lab';
const norm = (v) => {
  const n = String(v ?? '').replace(/\D/g, '');
  if (!/^\d{14}$/.test(n)) throw Error('cnpj_invalido');
  return n;
};
const valid = (v, e) => {
  if (!v) throw Error(e);
};
const row = (r) => r.rows[0] ?? null;
export class ConsultaAvulsaPostgres {
  constructor({ pool, resolveAccessIdentity, verifyIndependentCredit, localOutbox } = {}) {
    valid(pool?.connect, 'pool_isolado_obrigatorio');
    valid(typeof resolveAccessIdentity === 'function', 'identidade_access_obrigatoria');
    valid(typeof verifyIndependentCredit === 'function', 'verificador_bancario_obrigatorio');
    this.pool = pool;
    this.access = resolveAccessIdentity;
    this.bank = verifyIndependentCredit;
    this.outbox = localOutbox ?? [];
  }
  async principal(session) {
    const a = await this.access(session);
    valid(
      a?.authenticated === true && a.customerId && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email ?? ''),
      'access_unauthorized',
    );
    return { customer: String(a.customerId), email: a.email.trim().toLowerCase() };
  }
  async tx(fn) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const result = await fn(db);
      await db.query('COMMIT');
      return result;
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      db.release();
    }
  }
  async lock(db, owner, cnpj) {
    // serialize competing requests for the same owner+CNPJ even before a row exists
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [owner + ':' + cnpj]);
  }
  async event(db, event, customer, orderId = null, reference = null) {
    await db.query(
      `INSERT INTO ${sql}.audit(event,customer_id,order_id,reference) VALUES($1,$2,$3,$4)`,
      [event, customer, orderId, reference],
    );
  }
  async order({ session, cnpj, requestId }) {
    const a = await this.principal(session),
      n = norm(cnpj);
    valid(typeof requestId === 'string' && requestId.length > 0, 'request_id_invalido');
    return this.tx(async (db) => {
      await this.lock(db, a.customer, n);
      const existing = row(await db.query(`SELECT * FROM ${sql}.orders WHERE id=$1`, [requestId]));
      if (existing) {
        valid(
          existing.customer_id === a.customer && existing.cnpj === n && existing.email === a.email,
          'idempotencia_conflitante',
        );
        return { ...existing, newOrder: false };
      }
      const right = row(
        await db.query(`SELECT order_id FROM ${sql}.rights WHERE customer_id=$1 AND cnpj=$2`, [
          a.customer,
          n,
        ]),
      );
      if (right)
        return {
          type: 'reconsulta_gratuita',
          amount_cents: 0,
          orderId: right.order_id,
          newOrder: false,
          cnpj: n,
          pix: null,
        };
      const pending = row(
        await db.query(
          `SELECT * FROM ${sql}.orders WHERE customer_id=$1 AND cnpj=$2 AND state='pending'`,
          [a.customer, n],
        ),
      );
      if (pending) return { ...pending, newOrder: false };
      const order = row(
        await db.query(
          `INSERT INTO ${sql}.orders(id,customer_id,email,cnpj) VALUES($1,$2,$3,$4) RETURNING *`,
          [requestId, a.customer, a.email, n],
        ),
      );
      await this.event(db, 'order_created', a.customer, requestId);
      return { ...order, newOrder: true };
    });
  }
  async pix({ session, orderId, txid }) {
    const a = await this.principal(session);
    valid(txid && typeof txid === 'string', 'txid_invalido');
    return this.tx(async (db) => {
      const o = row(
        await db.query(`SELECT * FROM ${sql}.orders WHERE id=$1 AND customer_id=$2 FOR UPDATE`, [
          orderId,
          a.customer,
        ]),
      );
      valid(o?.state === 'pending', 'pedido_nao_pendente');
      if (o.txid) {
        valid(o.txid === txid, 'pix_ja_criado');
        return { txid, amount_cents: o.amount_cents, synthetic: true };
      }
      await db.query(`UPDATE ${sql}.orders SET txid=$1 WHERE id=$2`, [txid, orderId]);
      await this.event(db, 'pix_synthetic_created', a.customer, orderId);
      return { txid, amount_cents: o.amount_cents, synthetic: true };
    });
  }
  async receipt({ session, orderId, sha256, parsedTxid = null, parsedAmount = null }) {
    const a = await this.principal(session);
    valid(/^[0-9a-f]{64}$/i.test(sha256 ?? ''), 'comprovante_hash_invalido');
    return this.tx(async (db) => {
      const o = row(
        await db.query(`SELECT * FROM ${sql}.orders WHERE id=$1 AND customer_id=$2 FOR UPDATE`, [
          orderId,
          a.customer,
        ]),
      );
      valid(o?.state === 'pending', 'pedido_nao_pendente');
      const previous = row(
        await db.query(`SELECT sha256 FROM ${sql}.receipts WHERE order_id=$1`, [orderId]),
      );
      valid(!previous || previous.sha256 === sha256.toLowerCase(), 'comprovante_divergente');
      if (!previous)
        await db.query(
          `INSERT INTO ${sql}.receipts(order_id,sha256,parsed_txid,parsed_amount_cents) VALUES($1,$2,$3,$4)`,
          [orderId, sha256.toLowerCase(), parsedTxid, parsedAmount],
        );
      await this.event(db, 'receipt_unverified', a.customer, orderId);
      return { status: 'pending_independent_confirmation' };
    });
  }
  async settle({
    orderId,
    creditId,
    txid,
    amountCents,
    source,
    statementId = null,
    reviewers = [],
    creditedAt,
  }) {
    // privileged lab input only; customer HTTP routes MUST NOT expose settle
    valid(['psp_sandbox', 'bank_statement_sandbox'].includes(source), 'fonte_nao_isolada');
    valid(creditId && creditedAt && Number.isFinite(Date.parse(creditedAt)), 'credito_invalido');
    if (source === 'bank_statement_sandbox')
      valid(statementId && new Set(reviewers).size >= 2, 'auditoria_manual_insuficiente');
    const independentlyVerified = await this.bank({
      orderId,
      creditId,
      txid,
      amountCents,
      source,
      statementId,
      reviewers,
      creditedAt,
    });
    valid(independentlyVerified === true, 'credito_sem_confirmacao_independente');
    return this.tx(async (db) => {
      const o = row(
        await db.query(`SELECT * FROM ${sql}.orders WHERE id=$1 FOR UPDATE`, [orderId]),
      );
      valid(o?.txid && o.txid === txid && o.amount_cents === amountCents, 'credito_divergente');
      if (o.state === 'paid') {
        const right = row(
          await db.query(`SELECT * FROM ${sql}.rights WHERE order_id=$1`, [orderId]),
        );
        valid(right?.credit_id === creditId, 'credito_duplicado');
        return { ...right, replayed: true };
      }
      await this.lock(db, o.customer_id, o.cnpj);
      const used = row(
        await db.query(`SELECT credit_id FROM ${sql}.credits WHERE credit_id=$1`, [creditId]),
      );
      valid(!used, 'credito_reutilizado');
      const existing = row(
        await db.query(`SELECT order_id FROM ${sql}.rights WHERE customer_id=$1 AND cnpj=$2`, [
          o.customer_id,
          o.cnpj,
        ]),
      );
      valid(!existing, 'cnpj_ja_liberado');
      await db.query(
        `INSERT INTO ${sql}.credits(credit_id,order_id,source,statement_id,confirmed_at) VALUES($1,$2,$3,$4,$5)`,
        [creditId, orderId, source, statementId, creditedAt],
      );
      const right = row(
        await db.query(
          `INSERT INTO ${sql}.rights(customer_id,cnpj,order_id,credit_id) VALUES($1,$2,$3,$4) RETURNING *`,
          [o.customer_id, o.cnpj, orderId, creditId],
        ),
      );
      await db.query(`UPDATE ${sql}.orders SET state='paid' WHERE id=$1`, [orderId]);
      await this.event(db, 'credit_independently_confirmed', o.customer_id, orderId, creditId);
      return { ...right, replayed: false };
    });
  }
  async canConsult({ session, cnpj }) {
    const a = await this.principal(session),
      n = norm(cnpj);
    return this.tx(async (db) => {
      const right = row(
        await db.query(`SELECT * FROM ${sql}.rights WHERE customer_id=$1 AND cnpj=$2`, [
          a.customer,
          n,
        ]),
      );
      valid(right, 'cnpj_nao_autorizado');
      return right;
    });
  }
  async report({ session, cnpj, reportId, sourceData }) {
    const a = await this.principal(session),
      n = norm(cnpj);
    valid(reportId, 'report_id_invalido');
    return this.tx(async (db) => {
      const right = row(
        await db.query(`SELECT * FROM ${sql}.rights WHERE customer_id=$1 AND cnpj=$2`, [
          a.customer,
          n,
        ]),
      );
      valid(right, 'cnpj_nao_autorizado');
      const existing = row(await db.query(`SELECT * FROM ${sql}.reports WHERE id=$1`, [reportId]));
      if (existing) {
        valid(
          existing.customer_id === a.customer && existing.cnpj === n,
          'relatorio_ou_cliente_divergente',
        );
        return { ...existing, replayed: true };
      }
      if (
        !sourceData ||
        !sourceData.cnpj ||
        norm(sourceData.cnpj) !== n ||
        !/^\d{4}-(0[1-9]|1[0-2])$/.test(sourceData.competence ?? '') ||
        sourceData.documentsVerified !== true
      )
        return {
          status: 'awaiting_fiscal_data',
          required: ['competencia', 'documentacao_fiscal_verificavel'],
        };
      const limitations =
        'Resultado sintético. CNPJ isolado não comprova tributos, autenticidade, XSD nem enquadramento.';
      const report = row(
        await db.query(
          `INSERT INTO ${sql}.reports(id,customer_id,cnpj,competence,summary,limitations) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
          [
            reportId,
            a.customer,
            n,
            sourceData.competence,
            String(sourceData.summary ?? 'Conferencia sintética limitada'),
            limitations,
          ],
        ),
      );
      await this.event(db, 'fiscal_report_created', a.customer, null, reportId);
      return { ...report, replayed: false };
    });
  }
  async readReport({ session, cnpj, reportId }) {
    const a = await this.principal(session),
      n = norm(cnpj);
    return this.tx(async (db) => {
      const r = row(
        await db.query(`SELECT * FROM ${sql}.reports WHERE id=$1 AND customer_id=$2 AND cnpj=$3`, [
          reportId,
          a.customer,
          n,
        ]),
      );
      valid(r, 'relatorio_nao_autorizado');
      return r;
    });
  }
  async account({ session, cnpj, existingAccount, inviteToken, expiresAt }) {
    const a = await this.principal(session),
      n = norm(cnpj);
    await this.canConsult({ session, cnpj: n });
    if (existingAccount === true) return { next: 'login', email: a.email };
    valid(
      typeof inviteToken === 'string' &&
        inviteToken.length >= 24 &&
        Number.isFinite(Date.parse(expiresAt)) &&
        Date.parse(expiresAt) > Date.now(),
      'convite_invalido',
    );
    const hash = createHash('sha256').update(inviteToken).digest('hex');
    const result = await this.tx(async (db) => {
      const old = row(
        await db.query(
          `SELECT * FROM ${sql}.invites WHERE customer_id=$1 AND email=$2 FOR UPDATE`,
          [a.customer, a.email],
        ),
      );
      if (old && !old.used_at && new Date(old.expires_at).getTime() > Date.now())
        return { next: 'invite_existing' };
      await db.query(
        `INSERT INTO ${sql}.invites(customer_id,email,token_hash,expires_at) VALUES($1,$2,$3,$4)
    ON CONFLICT(customer_id,email) DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,used_at=NULL`,
        [a.customer, a.email, hash, expiresAt],
      );
      await db.query(
        `INSERT INTO ${sql}.outbox(customer_id,email,kind,token_hash) VALUES($1,$2,'invitation',$3)`,
        [a.customer, a.email, hash],
      );
      await this.event(db, 'invite_prepared_local', a.customer);
      return { next: 'invite_local_outbox' };
    });
    if (result.next === 'invite_local_outbox')
      this.outbox.push({ email: a.email, token: inviteToken, localOnly: true });
    return result;
  }
  async redeem({ session, inviteToken }) {
    const a = await this.principal(session);
    valid(inviteToken, 'convite_invalido');
    const hash = createHash('sha256').update(inviteToken).digest('hex');
    return this.tx(async (db) => {
      const r = await db.query(
        `UPDATE ${sql}.invites SET used_at=now()
      WHERE customer_id=$1 AND email=$2 AND token_hash=$3 AND used_at IS NULL AND expires_at>now() RETURNING customer_id`,
        [a.customer, a.email, hash],
      );
      valid(r.rowCount === 1, 'convite_invalido_ou_expirado');
      await this.event(db, 'invite_redeemed', a.customer);
      return { next: 'access_create_own_password' };
    });
  }
}
