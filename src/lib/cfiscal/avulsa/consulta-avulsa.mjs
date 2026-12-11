/** CANDIDATA ISOLADA: em memória, sem endpoint, PSP, envio de e-mail ou banco operacional.
 * Adaptadores transacionais persistentes e controle Access são obrigatórios antes de uso real.
 */
export class ConsultaAvulsaIsolada {
  constructor({ clock = () => Date.now(), verifyCredit = () => false } = {}) {
    this.clock = clock;
    this.verifyCredit = verifyCredit;
    this.orders = new Map();
    this.accessByOwnerCnpj = new Map();
    this.credits = new Map();
    this.reports = new Map();
    this.invites = new Map();
    this.audit = [];
  }
  static normalizeEmail(x) {
    const v = String(x || '')
      .trim()
      .toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw Error('email_invalido');
    return v;
  }
  static normalizeCnpj(x) {
    const v = String(x || '').replace(/\D/g, '');
    if (!/^\d{14}$/.test(v)) throw Error('cnpj_invalido');
    return v;
  }
  static check(x, reason) {
    if (!x) throw Error(reason);
  }
  static opaque(x) {
    return String(x || '').trim();
  }
  order({ customerId, email, cnpj, requestId, principal }) {
    ConsultaAvulsaIsolada.check(customerId && requestId, 'identidade_ou_idempotencia_ausente');
    const owner = String(customerId),
      normalized = ConsultaAvulsaIsolada.normalizeEmail(email),
      taxId = ConsultaAvulsaIsolada.normalizeCnpj(cnpj),
      id = String(requestId);
    const key = owner + ':' + taxId;
    const prior = this.orders.get(id);
    if (prior) {
      ConsultaAvulsaIsolada.check(
        prior.owner === owner && prior.email === normalized && prior.cnpj === taxId,
        'idempotencia_conflitante',
      );
      return { ...prior };
    }
    const paid = this.accessByOwnerCnpj.get(key);
    if (paid) {
      ConsultaAvulsaIsolada.check(
        principal?.authenticated === true && principal.owner === owner,
        'autenticacao_obrigatoria_para_reconsulta',
      );
      return {
        type: 'reconsulta_gratuita',
        status: 'authorized',
        amountCents: 0,
        pix: null,
        orderId: paid.orderId,
        owner,
        cnpj: taxId,
        newOrder: false,
      };
    }
    const pending = [...this.orders.values()].find(
      (o) => o.owner === owner && o.cnpj === taxId && o.status === 'awaiting_payment',
    );
    if (pending) return { ...pending, newOrder: false };
    const v = {
      id,
      owner,
      email: normalized,
      cnpj: taxId,
      type: 'primeira_consulta',
      amountCents: 1500,
      status: 'awaiting_payment',
      pix: null,
      receipt: null,
      entitlement: null,
      createdAt: this.clock(),
    };
    this.orders.set(id, v);
    this.audit.push({ event: 'order_created', id, amountCents: 1500 });
    return { ...v, newOrder: true };
  }
  pixIntent({ orderId, txid, amountCents, expiresAt, provider = 'sandbox' }) {
    const o = this.orders.get(orderId);
    ConsultaAvulsaIsolada.check(o, 'pedido_inexistente');
    ConsultaAvulsaIsolada.check(
      provider === 'sandbox' && txid && Number.isFinite(expiresAt) && expiresAt > this.clock(),
      'pix_somente_simulado',
    );
    ConsultaAvulsaIsolada.check(amountCents === o.amountCents, 'valor_pix_divergente');
    if (o.pix) {
      ConsultaAvulsaIsolada.check(o.pix.txid === txid, 'pix_ja_criado');
      return { ...o.pix };
    }
    o.pix = { txid, amountCents, expiresAt, provider };
    this.audit.push({ event: 'pix_sandbox_created', orderId });
    return { ...o.pix };
  }
  receipt({ orderId, sha256, parsed = {} }) {
    const o = this.orders.get(orderId);
    ConsultaAvulsaIsolada.check(o, 'pedido_inexistente');
    ConsultaAvulsaIsolada.check(/^[a-f0-9]{64}$/i.test(sha256), 'hash_comprovante_invalido');
    ConsultaAvulsaIsolada.check(o.status === 'awaiting_payment', 'pagamento_ja_tratado');
    const evidence = {
      sha256: sha256.toLowerCase(),
      parsed: { amountCents: parsed.amountCents ?? null, txid: parsed.txid ?? null },
      status: 'unverified',
    };
    if (o.receipt) {
      ConsultaAvulsaIsolada.check(o.receipt.sha256 === evidence.sha256, 'comprovante_divergente');
      return o.receipt;
    }
    o.receipt = evidence;
    this.audit.push({ event: 'receipt_pending_only', orderId });
    return evidence;
  }
  settle({
    orderId,
    creditId,
    amountCents,
    txid,
    source,
    bankStatementId,
    reviewers = [],
    creditedAt,
  }) {
    const o = this.orders.get(orderId);
    ConsultaAvulsaIsolada.check(o && o.pix, 'pedido_pix_inexistente');
    ConsultaAvulsaIsolada.check(o.status !== 'cancelled', 'pedido_cancelado');
    if (o.status === 'paid') {
      ConsultaAvulsaIsolada.check(o.entitlement?.creditId === creditId, 'pagamento_duplicado');
      return { ...o.entitlement };
    }
    ConsultaAvulsaIsolada.check(
      ['psp', 'manual_bank_statement'].includes(source),
      'fonte_credito_invalida',
    );
    ConsultaAvulsaIsolada.check(
      this.verifyCredit({
        orderId,
        creditId,
        amountCents,
        txid,
        source,
        bankStatementId,
        reviewers,
        creditedAt,
      }) === true,
      'credito_nao_verificado',
    );
    ConsultaAvulsaIsolada.check(
      o.pix.txid === txid && amountCents === o.amountCents,
      'credito_divergente',
    );
    ConsultaAvulsaIsolada.check(
      creditedAt && Number.isFinite(Date.parse(creditedAt)),
      'data_credito_ausente',
    );
    if (source === 'manual_bank_statement') {
      ConsultaAvulsaIsolada.check(
        bankStatementId && new Set(reviewers).size >= 2,
        'conciliacao_manual_sem_dupla_auditoria',
      );
    }
    const key = o.owner + ':' + o.cnpj;
    ConsultaAvulsaIsolada.check(!this.accessByOwnerCnpj.has(key), 'cnpj_ja_liberado');
    const claimed = this.credits.get(creditId);
    ConsultaAvulsaIsolada.check(!claimed || claimed === orderId, 'credito_reutilizado');
    this.credits.set(creditId, orderId);
    this.accessByOwnerCnpj.set(key, { orderId, creditId });
    const entitlement = {
      id: 'right:' + orderId,
      owner: o.owner,
      cnpj: o.cnpj,
      orderId,
      creditId,
      status: 'available',
    };
    o.entitlement = entitlement;
    o.status = 'paid';
    this.audit.push({
      event: 'independent_credit_confirmed',
      source,
      orderId,
      creditId,
      bankStatementId: bankStatementId || null,
    });
    return { ...entitlement };
  }
  account({ orderId, existingAccount, inviteId, expiresAt }) {
    const o = this.orders.get(orderId);
    ConsultaAvulsaIsolada.check(o?.status === 'paid', 'sem_direito_confirmado');
    ConsultaAvulsaIsolada.check(
      (existingAccount?.owner === o.owner && existingAccount?.email === o.email) ||
        !existingAccount,
      'conta_divergente',
    );
    if (existingAccount) return { next: 'login', email: o.email };
    ConsultaAvulsaIsolada.check(inviteId && expiresAt > this.clock(), 'convite_invalido');
    const current = this.invites.get(o.owner);
    if (current && current.expiresAt > this.clock())
      return { next: 'invite', inviteId: current.id, expiresAt: current.expiresAt };
    this.invites.set(o.owner, {
      id: inviteId,
      owner: o.owner,
      email: o.email,
      expiresAt,
      used: false,
    });
    this.audit.push({ event: 'invite_prepared_not_sent', owner: o.owner });
    return { next: 'invite', inviteId, expiresAt };
  }
  redeemInvite({ owner, email, inviteId }) {
    const i = this.invites.get(owner);
    ConsultaAvulsaIsolada.check(
      i &&
        i.id === inviteId &&
        i.email === ConsultaAvulsaIsolada.normalizeEmail(email) &&
        !i.used &&
        i.expiresAt > this.clock(),
      'convite_invalido_ou_expirado',
    );
    i.used = true;
    return { next: 'create_own_password_in_access', owner };
  }
  consult({ orderId, principal, cnpj, sourceData, reportId }) {
    const o = this.orders.get(orderId);
    ConsultaAvulsaIsolada.check(o?.status === 'paid', 'pagamento_nao_confirmado');
    ConsultaAvulsaIsolada.check(
      principal?.authenticated === true && principal.owner === o.owner,
      'acesso_negado',
    );
    ConsultaAvulsaIsolada.check(
      ConsultaAvulsaIsolada.normalizeCnpj(cnpj) === o.cnpj,
      'cnpj_nao_autorizado',
    );
    ConsultaAvulsaIsolada.check(
      this.accessByOwnerCnpj.get(o.owner + ':' + o.cnpj)?.orderId === orderId,
      'direito_nao_confirmado',
    );
    // Reabrir o relatório não cria consulta; um novo reportId indica reconsulta gratuita.
    const existing = reportId ? this.reports.get(reportId) : null;
    if (existing) {
      ConsultaAvulsaIsolada.check(
        existing.owner === o.owner && existing.cnpj === o.cnpj && existing.orderId === orderId,
        'relatorio_conflitante',
      );
      return { ...existing };
    }
    if (
      !sourceData ||
      !sourceData.cnpj ||
      ConsultaAvulsaIsolada.normalizeCnpj(sourceData.cnpj) !== o.cnpj ||
      !sourceData.competence ||
      !sourceData.documentsVerified
    ) {
      return {
        status: 'awaiting_fiscal_data',
        orderId,
        required: ['competencia', 'documentacao_fiscal_verificavel'],
      };
    }
    ConsultaAvulsaIsolada.check(reportId, 'relatorio_sem_id');
    const report = {
      id: reportId,
      orderId,
      owner: o.owner,
      cnpj: o.cnpj,
      status: 'completed',
      competence: sourceData.competence,
      summary: sourceData.summary || 'Conferência documental limitada',
      limitations:
        'CNPJ isolado não determina tributação ou conformidade; resultado condicionado aos documentos e regras aplicáveis.',
    };
    this.reports.set(reportId, report);
    this.audit.push({
      event: 'consultation_completed_free_after_first_payment',
      orderId,
      reportId,
    });
    return { ...report };
  }
  view({ reportId, principal, cnpj }) {
    const r = this.reports.get(reportId);
    ConsultaAvulsaIsolada.check(r, 'relatorio_inexistente');
    ConsultaAvulsaIsolada.check(
      principal?.authenticated === true &&
        principal.owner === r.owner &&
        ConsultaAvulsaIsolada.normalizeCnpj(cnpj) === r.cnpj,
      'acesso_negado',
    );
    return { ...r };
  }
}
