import { createHash, randomBytes, randomUUID } from 'node:crypto';

// Operador de laboratorio somente em processo local, jamais exposto em rota HTTP.
// Reutiliza AccessCustomerLabIdentity para sessão assinada de cliente.
const normEmail = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase();
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const fail = (message) => {
  throw Error(message);
};
export class CfiscalLabProvisioner {
  constructor({ pool, identity, mailbox }) {
    if (!pool?.connect || !identity?.restoreUser || !Array.isArray(mailbox))
      fail('dependencias_provisionamento_local_obrigatorias');
    this.pool = pool;
    this.identity = identity;
    this.mailbox = mailbox;
  }
  async restore() {
    const q = await this.pool.query(
      'SELECT customer_id,account_id,email,salt,password_hash FROM cfiscal_avulsa_lab.customer_accounts',
    );
    for (const r of q.rows) {
      this.identity.restoreUser({
        customerId: r.customer_id,
        accountId: r.account_id,
        email: r.email,
        salt: r.salt,
        hash: r.password_hash,
      });
    }
    return q.rowCount;
  }
  async issue({ customerId, email, cnpj, expiresInMs = 10 * 60_000 }) {
    const normalized = normEmail(email);
    const n = String(cnpj ?? '').replace(/\D/g, '');
    if (
      !customerId ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ||
      !/^\d{14}$/.test(n) ||
      !Number.isSafeInteger(expiresInMs) ||
      expiresInMs < 1 ||
      expiresInMs > 60 * 60_000
    )
      fail('convite_invalido');
    const token = randomBytes(32).toString('hex');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const right = await db.query(
        `SELECT r.order_id FROM cfiscal_avulsa_lab.rights r
         JOIN cfiscal_avulsa_lab.orders o ON o.id=r.order_id
         WHERE r.customer_id=$1 AND r.cnpj=$2 AND o.email=$3 AND o.state='paid' FOR UPDATE OF r`,
        [customerId, n, normalized],
      );
      if (right.rowCount !== 1) fail('credito_confirmado_obrigatorio');
      if (this.identity.hasUser(normalized)) {
        await db.query('COMMIT');
        return { next: 'login_existing' };
      }
      const existing = await db.query(
        'SELECT customer_id FROM cfiscal_avulsa_lab.customer_accounts WHERE customer_id=$1 OR email=$2',
        [customerId, normalized],
      );
      if (existing.rowCount) {
        await db.query('COMMIT');
        return { next: 'login_existing' };
      }
      const previous = await db.query(
        'SELECT token_hash,used_at,expires_at FROM cfiscal_avulsa_lab.invites WHERE customer_id=$1 AND email=$2 FOR UPDATE',
        [customerId, normalized],
      );
      if (
        previous.rows[0] &&
        !previous.rows[0].used_at &&
        new Date(previous.rows[0].expires_at).getTime() > Date.now()
      ) {
        await db.query('COMMIT');
        return { next: 'invite_existing' };
      }
      const expiresAt = new Date(Date.now() + expiresInMs).toISOString();
      const digest = hashToken(token);
      await db.query(
        `INSERT INTO cfiscal_avulsa_lab.invites(customer_id,email,token_hash,expires_at)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(customer_id,email)
         DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,used_at=NULL`,
        [customerId, normalized, digest, expiresAt],
      );
      await db.query(
        "INSERT INTO cfiscal_avulsa_lab.outbox(customer_id,email,kind,token_hash) VALUES($1,$2,'invitation',$3)",
        [customerId, normalized, digest],
      );
      await db.query(
        "INSERT INTO cfiscal_avulsa_lab.audit(event,customer_id,order_id) VALUES('invite_prepared_local',$1,$2)",
        [customerId, right.rows[0].order_id],
      );
      await db.query('COMMIT');
      this.mailbox.push({ email: normalized, token, expiresAt, localOnly: true });
      return { next: 'invite_local_outbox', expiresAt };
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      db.release();
    }
  }
  async signup({ email, inviteToken, password }) {
    const normalized = normEmail(email);
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ||
      typeof inviteToken !== 'string' ||
      !/^[a-f0-9]{64}$/.test(inviteToken)
    )
      fail('convite_invalido_ou_expirado');
    const record = this.identity.createPasswordHash(password);
    const db = await this.pool.connect();
    let saved;
    try {
      await db.query('BEGIN');
      const invite = await db.query(
        `UPDATE cfiscal_avulsa_lab.invites SET used_at=now()
         WHERE email=$1 AND token_hash=$2 AND used_at IS NULL AND expires_at>now()
         RETURNING customer_id,email`,
        [normalized, hashToken(inviteToken)],
      );
      if (invite.rowCount !== 1) fail('convite_invalido_ou_expirado');
      const customerId = invite.rows[0].customer_id;
      const access = await db.query(
        `SELECT 1 FROM cfiscal_avulsa_lab.rights r
         JOIN cfiscal_avulsa_lab.orders o ON o.id=r.order_id
         WHERE r.customer_id=$1 AND o.email=$2 AND o.state='paid' LIMIT 1`,
        [customerId, normalized],
      );
      if (!access.rowCount) fail('credito_confirmado_obrigatorio');
      const accountId = randomUUID();
      await db.query(
        `INSERT INTO cfiscal_avulsa_lab.customer_accounts
         (customer_id,email,account_id,salt,password_hash,role)
         VALUES($1,$2,$3,$4,$5,'customer')`,
        [customerId, normalized, accountId, record.salt, record.hash],
      );
      await db.query(
        "INSERT INTO cfiscal_avulsa_lab.audit(event,customer_id) VALUES('customer_account_provisioned',$1)",
        [customerId],
      );
      await db.query('COMMIT');
      saved = { customerId, accountId, email: normalized, ...record };
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      if (e.code === '23505') fail('conta_ja_existente');
      throw e;
    } finally {
      db.release();
    }
    this.identity.restoreUser(saved);
    return { next: 'login', role: 'customer' };
  }
}
