import { randomBytes, timingSafeEqual } from 'node:crypto';

// Operação de laboratório sem rota HTTP. O segredo do operador fica só no processo.
// Extratos são exclusivamente sintéticos, em PostgreSQL descartável.
const valid = (condition, message) => {
  if (!condition) throw Error(message);
};
const one = (result) => result.rows[0] ?? null;
const statuses = new Set(['pending', 'settled']);

export class CfiscalSyntheticStatementReconciler {
  constructor({ pool, operatorSecret, operatorId = 'cfiscal-lab-operator' }) {
    valid(pool?.connect && pool?.query, 'postgres_isolado_obrigatorio');
    valid(
      typeof operatorSecret === 'string' && operatorSecret.length >= 32,
      'operador_nao_configurado',
    );
    valid(typeof operatorId === 'string' && operatorId.length >= 3, 'operador_invalido');
    this.pool = pool;
    this.secret = Buffer.from(operatorSecret);
    this.operatorId = operatorId;
  }
  authorize({ token, role } = {}) {
    const supplied = typeof token === 'string' ? Buffer.from(token) : Buffer.alloc(0);
    valid(
      role === 'reconciliation_operator' &&
        supplied.length === this.secret.length &&
        timingSafeEqual(supplied, this.secret),
      'operador_nao_autorizado',
    );
  }
  async audit({ event, orderId = null, creditId = null, reason = null }) {
    await this.pool.query(
      `INSERT INTO cfiscal_avulsa_lab.statement_audit(event,order_id,credit_id,operator_id,reason)
       VALUES($1,$2,$3,$4,$5)`,
      [event, orderId, creditId, this.operatorId, reason],
    );
  }
  async record({ operator, entry }) {
    this.authorize(operator);
    valid(entry && typeof entry === 'object', 'lancamento_invalido');
    const { creditId, statementId, orderId, txid, amountCents, status, creditedAt = null } = entry;
    valid(
      [creditId, statementId, orderId, txid].every(
        (v) => typeof v === 'string' && v.length > 0 && v.length <= 160,
      ) &&
        Number.isSafeInteger(amountCents) &&
        amountCents >= 0 &&
        statuses.has(status) &&
        (status === 'pending'
          ? creditedAt === null
          : typeof creditedAt === 'string' && Number.isFinite(Date.parse(creditedAt))),
      'lancamento_invalido',
    );
    // Não atualiza lançamentos: uma referência não pode virar outro valor ou outro pedido.
    try {
      await this.pool.query(
        `INSERT INTO cfiscal_avulsa_lab.statement_credits
         (credit_id,statement_id,order_id,txid,amount_cents,status,credited_at,operator_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [creditId, statementId, orderId, txid, amountCents, status, creditedAt, this.operatorId],
      );
    } catch (e) {
      if (e.code === '23505') {
        await this.audit({
          event: 'statement_duplicate_rejected',
          orderId,
          creditId,
          reason: 'duplicate_credit_reference',
        });
        throw Error('referencia_de_credito_duplicada');
      }
      throw e;
    }
    await this.audit({ event: 'statement_recorded', orderId, creditId, reason: status });
    return { status: 'recorded', creditId, statementId };
  }
  async verify({
    orderId,
    creditId,
    txid,
    amountCents,
    source,
    statementId,
    creditedAt,
    reviewers,
  }) {
    if (
      source !== 'bank_statement_sandbox' ||
      !statementId ||
      new Set(reviewers).size < 2 ||
      !reviewers.every((r) => typeof r === 'string' && r.length > 2)
    )
      return false;
    const q = await this.pool.query(
      `SELECT credit_id,order_id,statement_id,txid,amount_cents,status,credited_at
       FROM cfiscal_avulsa_lab.statement_credits WHERE credit_id=$1`,
      [creditId],
    );
    const c = one(q);
    if (
      !c ||
      c.status !== 'settled' ||
      c.order_id !== orderId ||
      c.statement_id !== statementId ||
      c.txid !== txid ||
      c.amount_cents !== amountCents ||
      c.amount_cents !== 1500 ||
      !c.credited_at ||
      new Date(c.credited_at).toISOString() !== new Date(creditedAt).toISOString()
    )
      return false;
    const order = one(
      await this.pool.query(
        'SELECT id,txid,amount_cents,state FROM cfiscal_avulsa_lab.orders WHERE id=$1',
        [orderId],
      ),
    );
    return Boolean(
      order &&
      order.txid === c.txid &&
      order.amount_cents === 1500 &&
      (order.state === 'pending' || order.state === 'paid'),
    );
  }
  async reconcile({
    operator,
    orderId,
    creditId,
    service,
    reviewers = ['lab-auditor-a', 'lab-auditor-b'],
  }) {
    this.authorize(operator);
    valid(service?.settle, 'servico_comercial_obrigatorio');
    const entry = one(
      await this.pool.query(
        'SELECT * FROM cfiscal_avulsa_lab.statement_credits WHERE credit_id=$1',
        [creditId],
      ),
    );
    valid(entry, 'credito_nao_encontrado');
    const reasons = [
      entry.order_id !== orderId && 'pedido_divergente',
      entry.status !== 'settled' && 'credito_nao_liquidado',
      entry.amount_cents !== 1500 && 'valor_divergente',
      new Set(reviewers).size < 2 && 'auditoria_manual_insuficiente',
    ].filter(Boolean);
    if (reasons.length) {
      await this.audit({ event: 'reconciliation_rejected', orderId, creditId, reason: reasons[0] });
      throw Error(reasons[0]);
    }
    try {
      const result = await service.settle({
        orderId,
        creditId,
        txid: entry.txid,
        amountCents: entry.amount_cents,
        source: 'bank_statement_sandbox',
        statementId: entry.statement_id,
        reviewers,
        creditedAt: new Date(entry.credited_at).toISOString(),
      });
      await this.audit({
        event: result.replayed ? 'reconciliation_replayed' : 'reconciliation_confirmed',
        orderId,
        creditId,
      });
      return result;
    } catch (e) {
      await this.audit({
        event: 'reconciliation_rejected',
        orderId,
        creditId,
        reason: [
          'credito_divergente',
          'credito_reutilizado',
          'credito_duplicado',
          'cnpj_ja_liberado',
          'credito_sem_confirmacao_independente',
        ].includes(e.message)
          ? e.message
          : 'confirmation_rejected',
      });
      throw e;
    }
  }
}

export function createLabOperator() {
  const token = randomBytes(32).toString('hex');
  return {
    credential: { role: 'reconciliation_operator', token },
    secret: token,
  };
}
