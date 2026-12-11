import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

// Contract of Access: auth.getUser() verifies identity server-side.
// Production MUST inject the real provider; this module never stores user passwords.
const emailOf = (v) =>
  String(v ?? '')
    .trim()
    .toLowerCase();
const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const err = (msg) => {
  throw Error(msg);
};

export class AccessCustomerContractBridge {
  constructor({ pool, auth, mailbox = [] }) {
    if (
      !pool?.connect ||
      typeof auth?.getUser !== 'function' ||
      typeof auth?.signInWithPassword !== 'function' ||
      typeof auth?.createInvitedUser !== 'function'
    )
      err('provedor_access_obrigatorio');
    this.pool = pool;
    this.auth = auth;
    this.mailbox = mailbox;
  }
  async verified(token) {
    if (!token || typeof token !== 'string') return null;
    let response;
    try {
      response = await this.auth.getUser(token);
    } catch {
      return null;
    }
    const user = response?.data?.user;
    if (
      response?.error ||
      !user ||
      typeof user.id !== 'string' ||
      !user.id ||
      !validEmail(emailOf(user.email)) ||
      !(
        user.email_confirmed === true ||
        (typeof user.email_confirmed_at === 'string' &&
          Number.isFinite(Date.parse(user.email_confirmed_at)))
      )
    )
      return null;
    return { id: user.id, email: emailOf(user.email) };
  }
  async resolve(session) {
    const user = await this.verified(session?.token);
    if (!user) return null;
    const q = await this.pool.query(
      `SELECT customer_id FROM cfiscal_avulsa_lab.access_customer_links WHERE auth_user_id=$1`,
      [user.id],
    );
    if (q.rowCount !== 1) return null;
    return {
      authenticated: true,
      accountId: user.id,
      customerId: q.rows[0].customer_id,
      email: user.email,
    };
  }
  async linkExisting(session) {
    const user = await this.verified(session?.token);
    if (!user) err('identidade_access_nao_verificada');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const existing = await db.query(
        'SELECT customer_id FROM cfiscal_avulsa_lab.access_customer_links WHERE auth_user_id=$1',
        [user.id],
      );
      if (existing.rowCount) {
        await db.query('COMMIT');
        return existing.rows[0].customer_id;
      }
      // E-mail verified by the identity provider, NOT the browser. Customer ID is fixed
      // in the paid order/rights, not supplied by the person requesting a link.
      const owners = await db.query(
        `SELECT r.customer_id FROM cfiscal_avulsa_lab.rights r
         JOIN cfiscal_avulsa_lab.orders o ON o.id=r.order_id
         WHERE o.email=$1 AND o.state='paid' FOR UPDATE OF o`,
        [user.email],
      );
      const uniqueOwners = [...new Set(owners.rows.map((r) => r.customer_id))];
      if (uniqueOwners.length !== 1) err('vinculo_cliente_ambiguo_ou_sem_credito');
      const customerId = uniqueOwners[0];
      await db.query(
        `INSERT INTO cfiscal_avulsa_lab.access_customer_links(auth_user_id,customer_id)
         VALUES($1,$2) ON CONFLICT DO NOTHING`,
        [user.id, customerId],
      );
      const check = await db.query(
        'SELECT customer_id FROM cfiscal_avulsa_lab.access_customer_links WHERE auth_user_id=$1',
        [user.id],
      );
      if (check.rows[0]?.customer_id !== customerId) err('vinculo_access_conflitante');
      await db.query('COMMIT');
      return customerId;
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      db.release();
    }
  }
  async login({ email, password }) {
    // Browser email is used only to request authentication, never to choose customer.
    const result = await this.auth.signInWithPassword({ email, password });
    if (result?.error || typeof result?.data?.session?.access_token !== 'string')
      err('credenciais_invalidas');
    const token = result.data.session.access_token;
    const principal = await this.verified(token);
    if (!principal) err('identidade_access_nao_verificada');
    await this.linkExisting({ token });
    return { token, expiresAt: result.data.session.expires_at ?? Date.now() + 15 * 60_000 };
  }
  async issue({ customerId, email, cnpj, expiresInMs = 10 * 60_000 }) {
    const e = emailOf(email),
      n = String(cnpj ?? '').replace(/\D/g, '');
    if (
      !customerId ||
      !validEmail(e) ||
      !/^\d{14}$/.test(n) ||
      !Number.isSafeInteger(expiresInMs) ||
      expiresInMs <= 0 ||
      expiresInMs > 3600_000
    )
      err('convite_invalido');
    const token = randomBytes(32).toString('hex');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const paid = await db.query(
        `SELECT r.order_id FROM cfiscal_avulsa_lab.rights r
         JOIN cfiscal_avulsa_lab.orders o ON o.id=r.order_id
         WHERE r.customer_id=$1 AND r.cnpj=$2 AND o.email=$3 AND o.state='paid' FOR UPDATE OF r`,
        [customerId, n, e],
      );
      if (paid.rowCount !== 1) err('credito_confirmado_obrigatorio');
      const already = await db.query(
        `SELECT 1 FROM cfiscal_avulsa_lab.access_customer_links
         WHERE customer_id=$1`,
        [customerId],
      );
      if (already.rowCount) {
        await db.query('COMMIT');
        return { next: 'login_existing' };
      }
      const old = await db.query(
        `SELECT used_at,expires_at FROM cfiscal_avulsa_lab.invites WHERE customer_id=$1 AND email=$2 FOR UPDATE`,
        [customerId, e],
      );
      if (
        old.rowCount &&
        !old.rows[0].used_at &&
        new Date(old.rows[0].expires_at).getTime() > Date.now()
      ) {
        await db.query('COMMIT');
        return { next: 'invite_existing' };
      }
      const expiresAt = new Date(Date.now() + expiresInMs).toISOString();
      await db.query(
        `INSERT INTO cfiscal_avulsa_lab.invites(customer_id,email,token_hash,expires_at)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(customer_id,email) DO UPDATE
         SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,used_at=NULL`,
        [customerId, e, sha(token), expiresAt],
      );
      await db.query(
        `INSERT INTO cfiscal_avulsa_lab.outbox(customer_id,email,kind,token_hash)
         VALUES($1,$2,'invitation',$3)`,
        [customerId, e, sha(token)],
      );
      await db.query('COMMIT');
      this.mailbox.push({ email: e, token, expiresAt, localOnly: true });
      return { next: 'invite_local_outbox', expiresAt };
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      db.release();
    }
  }
  async signup({ email, inviteToken, password }) {
    const e = emailOf(email);
    if (!validEmail(e) || typeof inviteToken !== 'string' || !/^[a-f0-9]{64}$/.test(inviteToken))
      err('convite_invalido_ou_expirado');
    if (typeof password !== 'string' || password.length < 12 || password.length > 256)
      err('senha_invalida');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const inv = await db.query(
        `SELECT customer_id FROM cfiscal_avulsa_lab.invites
         WHERE email=$1 AND token_hash=$2 AND used_at IS NULL AND expires_at>now()
         FOR UPDATE`,
        [e, sha(inviteToken)],
      );
      if (inv.rowCount !== 1) err('convite_invalido_ou_expirado');
      const customerId = inv.rows[0].customer_id;
      const right = await db.query(
        `SELECT 1 FROM cfiscal_avulsa_lab.rights r
         JOIN cfiscal_avulsa_lab.orders o ON o.id=r.order_id
         WHERE r.customer_id=$1 AND o.email=$2 AND o.state='paid' LIMIT 1`,
        [customerId, e],
      );
      if (!right.rowCount) err('credito_confirmado_obrigatorio');
      // Provider is responsible for the password, not the commercial PostgreSQL.
      // In the test adapter, createInvitedUser is in-memory and never sends email.
      const provisioned = await this.auth.createInvitedUser({ email: e, password });
      if (provisioned?.error || !provisioned?.data?.user?.id) err('falha_provedor_access');
      const user = provisioned.data.user;
      if (
        emailOf(user.email) !== e ||
        !(
          user.email_confirmed === true ||
          (typeof user.email_confirmed_at === 'string' &&
            Number.isFinite(Date.parse(user.email_confirmed_at)))
        )
      )
        err('email_access_nao_confirmado');
      await db.query(
        'INSERT INTO cfiscal_avulsa_lab.access_customer_links(auth_user_id,customer_id) VALUES($1,$2)',
        [user.id, customerId],
      );
      await db.query(
        `UPDATE cfiscal_avulsa_lab.invites SET used_at=now()
         WHERE customer_id=$1 AND email=$2 AND token_hash=$3`,
        [customerId, e, sha(inviteToken)],
      );
      await db.query(
        `INSERT INTO cfiscal_avulsa_lab.audit(event,customer_id) VALUES('access_identity_linked',$1)`,
        [customerId],
      );
      await db.query('COMMIT');
      return { next: 'login', role: 'customer' };
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      db.release();
    }
  }
}

// Only for disposable tests. Implements the same {data:{user}} shape as
// Supabase auth.getUser(), without Supabase, remote infrastructure or durable passwords.
export class DisposableAccessAuthContract {
  constructor() {
    this.users = new Map();
    this.tokens = new Map();
  }
  createInvitedUser({ email, password }) {
    const e = emailOf(email);
    if (!validEmail(e) || typeof password !== 'string' || password.length < 12 || this.users.has(e))
      return { error: { message: 'unavailable' } };
    const salt = randomBytes(16);
    const user = { id: randomUUID(), email: e, email_confirmed: true };
    this.users.set(e, { user, salt, hash: scryptSync(password, salt, 32) });
    return { data: { user } };
  }
  signInWithPassword({ email, password }) {
    const item = this.users.get(emailOf(email));
    if (!item || typeof password !== 'string') return { error: { message: 'bad credentials' } };
    const h = scryptSync(password, item.salt, 32);
    if (!timingSafeEqual(h, item.hash)) return { error: { message: 'bad credentials' } };
    const token = randomBytes(32).toString('hex');
    this.tokens.set(token, item.user);
    return { data: { session: { access_token: token, expires_at: Date.now() + 15 * 60_000 } } };
  }
  getUser(token) {
    const user = this.tokens.get(token);
    return user
      ? { data: { user } }
      : { data: { user: null }, error: { message: 'invalid token' } };
  }
}
