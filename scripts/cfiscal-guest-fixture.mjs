import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
create table auth.users(id uuid primary key, email text,email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql as $$select null::uuid$$;
create table public.identities(id uuid primary key,auth_user_id uuid,email text,status text);`);
const root = new URL('../supabase/candidates/', import.meta.url);
for (const file of [
  'cfiscal_pix_avulso.sql',
  'cfiscal_pix_preco.sql',
  'cfiscal_pix_claim.sql',
  'cfiscal_guest_orders.sql',
])
  await db.exec(await readFile(new URL(file, root), 'utf8'));
const reserve = (email, cnpj, token) =>
  db.query('select public.cfiscal_reserve_guest_order($1,$2,$3,$4,$5,$6) as id', [
    email,
    cnpj,
    '42',
    token,
    'Primeiro',
    'Comprador',
  ]);
const email = 'synthetic@example.invalid',
  cnpj = '12345678000199';
await db.exec('set role anon');
await assert.rejects(() => reserve(email, cnpj, 'a'.repeat(64)));
await db.exec('reset role');
const id = (await reserve(email, cnpj, 'a'.repeat(64))).rows[0].id;
assert.ok(id);
assert.equal(
  (await db.query('select public.cfiscal_guest_provider_attempt($1,$2) ok', [id, 'b'.repeat(64)]))
    .rows[0].ok,
  false,
);
assert.equal(
  (await db.query('select public.cfiscal_guest_provider_attempt($1,$2) ok', [id, 'a'.repeat(64)]))
    .rows[0].ok,
  true,
);
assert.equal(
  (await db.query('select public.cfiscal_guest_provider_attempt($1,$2) ok', [id, 'a'.repeat(64)]))
    .rows[0].ok,
  false,
);
assert.equal((await reserve(email, cnpj, 'b'.repeat(64))).rows[0].id, null);
assert.equal((await reserve(email, '22345678000199', 'c'.repeat(64))).rows[0].id !== null, true);
assert.equal((await reserve(email, '32345678000199', 'd'.repeat(64))).rows[0].id !== null, true);
assert.equal((await reserve(email, '42345678000199', 'e'.repeat(64))).rows[0].id, null);
const orders = await db.query(
  'select status, identity_id, price_cents, payment from public.cfiscal_pix_avulso',
);
assert.equal(orders.rows.length, 3);
for (const order of orders.rows)
  assert.deepEqual(order, {
    status: 'pending',
    identity_id: null,
    price_cents: 1000,
    payment: null,
  });
assert.equal((await db.query('select count(*)::int n from public.identities')).rows[0].n, 0);
console.log(
  'guest reservation: permissions, duplicate, rate limit, pending and no identity: passed',
);
await db.close();
