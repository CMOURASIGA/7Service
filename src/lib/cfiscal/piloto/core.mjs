// Server-only prototype. The caller owns session validation and the provider transport.
import { randomUUID } from 'node:crypto';

function requireValue(condition, code) {
  if (!condition) throw Error(code);
}

function normalizeCnpj(value) {
  requireValue(typeof value === 'string', 'invalid_cnpj');
  const normalized = value.trim().toUpperCase();
  requireValue(
    /^(?:[A-Z0-9]{12}\d{2}|[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2})$/.test(
      normalized,
    ),
    'invalid_cnpj',
  );
  return normalized.replace(/[./-]/g, '');
}

export function openPilot({
  enabled = false,
  db,
  participant,
  authenticate,
  createOrder,
  readOrder,
  seller,
  application,
}) {
  requireValue(enabled === true, 'pilot_disabled');
  requireValue(
    [participant, seller, application].every((v) => typeof v === 'string' && v.length > 0),
    'pilot_configuration',
  );
  requireValue(
    [authenticate, createOrder, readOrder].every((fn) => typeof fn === 'function'),
    'pilot_configuration',
  );
  db.exec(`CREATE TABLE IF NOT EXISTS pilot_orders (
    id TEXT PRIMARY KEY, subject TEXT NOT NULL, cnpj TEXT NOT NULL,
    provider_id TEXT UNIQUE, payment_id TEXT UNIQUE, UNIQUE(subject,cnpj));
    CREATE TABLE IF NOT EXISTS pilot_outbox (
      subject TEXT PRIMARY KEY, order_id TEXT UNIQUE NOT NULL, delivered_at TEXT);`);
  const byOwner = db.prepare('SELECT * FROM pilot_orders WHERE subject=? AND cnpj=?');
  async function owner(session) {
    const identity = await authenticate(session);
    requireValue(
      identity?.authenticated === true && identity.subject === participant,
      'pilot_forbidden',
    );
    return identity.subject;
  }
  return {
    async consult(session, rawCnpj) {
      const subject = await owner(session);
      const row = byOwner.get(subject, normalizeCnpj(rawCnpj));
      return row?.payment_id
        ? { authorized: true, amountCents: 0 }
        : { authorized: false, amountCents: 1500 };
    },
    async purchase(session, rawCnpj) {
      const subject = await owner(session),
        cnpj = normalizeCnpj(rawCnpj);
      db.prepare(
        'INSERT INTO pilot_orders(id,subject,cnpj) VALUES(?,?,?) ON CONFLICT(subject,cnpj) DO NOTHING',
      ).run(randomUUID(), subject, cnpj);
      const row = byOwner.get(subject, cnpj);
      if (row.payment_id) return { authorized: true, amountCents: 0 };
      if (!row.provider_id) {
        // Provider adapter must forward this stable key on every retry, including after timeout.
        const created = await createOrder({
          idempotencyKey: row.id,
          external_reference: row.id,
          total_amount: '15.00',
          currency: 'BRL',
        });
        requireValue(
          /^ORD[A-Z0-9]{10,}$/.test(created?.id) &&
            created.external_reference === row.id &&
            created.total_amount === '15.00',
          'invalid_creation',
        );
        const bound = db
          .prepare(
            'UPDATE pilot_orders SET provider_id=? WHERE id=? AND (provider_id IS NULL OR provider_id=?)',
          )
          .run(created.id, row.id, created.id);
        requireValue(bound.changes === 1, 'conflicting_binding');
      }
      const current = byOwner.get(subject, cnpj);
      return {
        orderId: row.id,
        authorized: !!current.payment_id,
        amountCents: current.payment_id ? 0 : 1500,
      };
    },
    // Trusted server entry after webhook authentication. Only the order ID is a hint.
    async reconcile(providerId) {
      const row = db
        .prepare('SELECT * FROM pilot_orders WHERE provider_id=? AND subject=?')
        .get(providerId, participant);
      requireValue(row, 'unknown_order');
      const o = await readOrder(providerId);
      const payments = o?.transactions?.payments;
      const p = Array.isArray(payments) && payments.length === 1 && payments[0];
      requireValue(
        o?.id === providerId &&
          o.external_reference === row.id &&
          o.currency === 'BRL' &&
          String(o.user_id) === seller &&
          String(o.integration_data?.application_id) === application &&
          [o, p].every((x) => x?.status === 'processed' && x.status_detail === 'accredited') &&
          [o.total_amount, o.total_paid_amount, p.amount, p.paid_amount].every(
            (v) => v === '15.00',
          ) &&
          p.payment_method?.id === 'pix' &&
          p.payment_method.type === 'bank_transfer' &&
          typeof p.id === 'string' &&
          /^PAY[A-Z0-9]{10,}$/.test(p.id),
        'unconfirmed_order',
      );
      db.exec('BEGIN IMMEDIATE');
      try {
        const saved = byOwner.get(row.subject, row.cnpj);
        if (saved.payment_id) requireValue(saved.payment_id === p.id, 'conflicting_payment');
        else {
          db.prepare('UPDATE pilot_orders SET payment_id=? WHERE id=?').run(p.id, row.id);
          db.prepare(
            'INSERT INTO pilot_outbox(subject,order_id) VALUES(?,?) ON CONFLICT(subject) DO NOTHING',
          ).run(row.subject, row.id);
        }
        db.exec('COMMIT');
        return { replayed: !!saved.payment_id };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
