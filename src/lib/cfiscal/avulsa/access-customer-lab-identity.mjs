import { createHmac, randomBytes, timingSafeEqual, scryptSync } from 'node:crypto';

// SOMENTE LABORATORIO: contas e sessões sintéticas, sem Supabase e sem cookie admin.
// O produto usará resolver de usuário/tenant do Access em produção, não este emissor local.
const normEmail = (v) =>
  String(v ?? '')
    .trim()
    .toLowerCase();
const b64 = (data) => Buffer.from(data).toString('base64url');
const assert = (ok, msg) => {
  if (!ok) throw Error(msg);
};
export class AccessCustomerLabIdentity {
  constructor({ secret, clock = () => Date.now(), ttlMs = 15 * 60_000, users } = {}) {
    assert(typeof secret === 'string' && Buffer.byteLength(secret) >= 32, 'segredo_local_invalido');
    this.secret = secret;
    this.clock = clock;
    this.ttlMs = ttlMs;
    this.users = new Map();
    for (const user of users ?? []) {
      assert(
        user.customerId && user.accountId && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email),
        'conta_teste_invalida',
      );
      assert(user.password && user.password.length >= 10, 'senha_teste_invalida');
      const salt = randomBytes(16);
      this.users.set(normEmail(user.email), {
        customerId: user.customerId,
        accountId: user.accountId,
        email: normEmail(user.email),
        salt,
        hash: scryptSync(user.password, salt, 32),
      });
    }
  }
  // Integração segregada: reidratar somente credenciais scrypt criadas no PostgreSQL de laboratório.
  restoreUser({ customerId, accountId, email, salt, hash }) {
    assert(
      customerId && accountId && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
      'conta_teste_invalida',
    );
    const normalized = normEmail(email);
    const saltBytes = Buffer.from(salt, 'hex');
    const hashBytes = Buffer.from(hash, 'hex');
    assert(saltBytes.length === 16 && hashBytes.length === 32, 'hash_local_invalido');
    assert(!this.users.has(normalized), 'conta_ja_existente');
    this.users.set(normalized, {
      customerId,
      accountId,
      email: normalized,
      salt: saltBytes,
      hash: hashBytes,
    });
  }
  createPasswordHash(password) {
    assert(
      typeof password === 'string' && password.length >= 12 && password.length <= 256,
      'senha_invalida',
    );
    const salt = randomBytes(16);
    return { salt: salt.toString('hex'), hash: scryptSync(password, salt, 32).toString('hex') };
  }
  hasUser(email) {
    return this.users.has(normEmail(email));
  }
  login({ email, password }) {
    const user = this.users.get(normEmail(email));
    assert(user && typeof password === 'string', 'credenciais_invalidas');
    const supplied = scryptSync(password, user.salt, 32);
    assert(timingSafeEqual(user.hash, supplied), 'credenciais_invalidas');
    const payload = b64(
      JSON.stringify({
        aud: 'cfiscal-client-lab',
        sub: user.accountId,
        customerId: user.customerId,
        email: user.email,
        iat: this.clock(),
        exp: this.clock() + this.ttlMs,
      }),
    );
    const mac = createHmac('sha256', this.secret).update(payload).digest('base64url');
    return { token: payload + '.' + mac, expiresAt: this.clock() + this.ttlMs };
  }
  resolve(session) {
    if (typeof session?.token !== 'string') return null;
    const parts = session.token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const expected = createHmac('sha256', this.secret).update(parts[0]).digest();
    let actual;
    try {
      actual = Buffer.from(parts[1], 'base64url');
    } catch {
      return null;
    }
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    let p;
    try {
      p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (
      p.aud !== 'cfiscal-client-lab' ||
      !Number.isSafeInteger(p.iat) ||
      !Number.isSafeInteger(p.exp) ||
      p.iat > this.clock() ||
      p.exp <= this.clock()
    )
      return null;
    const account = [...this.users.values()].find((u) => u.accountId === p.sub);
    if (!account || account.customerId !== p.customerId || account.email !== p.email) return null;
    return {
      authenticated: true,
      customerId: account.customerId,
      email: account.email,
      accountId: account.accountId,
    };
  }
}
