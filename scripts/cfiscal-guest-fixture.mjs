import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
create table auth.users(id uuid primary key, email text,email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create table public.identities(id uuid primary key default gen_random_uuid(),auth_user_id uuid unique,client_id uuid,first_name text,last_name text,email text,status text,activated_at timestamptz); create unique index identity_email_unique on public.identities(lower(email)); create table public.client_memberships(identity_id uuid,client_id uuid);`);
const root = new URL('../supabase/candidates/', import.meta.url);
const release = new URL('../supabase/releases/cfiscal-commercial/supabase/migrations/', import.meta.url);
const versioned = {'cfiscal_pix_preco.sql': '20270101141944_cfiscal_pix_preco.sql', 'cfiscal_pix_claim.sql': '20270101142008_cfiscal_pix_claim.sql', 'cfiscal_guest_orders.sql': '20270101142013_cfiscal_guest_orders.sql', 'cfiscal_guest_recovery.sql': '20270101142017_cfiscal_guest_recovery.sql', 'cfiscal_guest_delivery.sql': '20270101142022_cfiscal_guest_delivery.sql', 'cfiscal_guest_expiry.sql': '20270101142035_cfiscal_guest_expiry.sql', 'cfiscal_guest_recovery_privacy.sql': '20270101142042_cfiscal_guest_recovery_privacy.sql'};
for (const file of [
  'cfiscal_pix_avulso.sql',
  'cfiscal_pix_preco.sql',
  'cfiscal_pix_claim.sql',
  'cfiscal_guest_orders.sql',
  'cfiscal_guest_recovery.sql',
  'cfiscal_guest_delivery.sql',
  'cfiscal_guest_expiry.sql',
  'cfiscal_guest_recovery_privacy.sql',
])
  await db.exec(await readFile(new URL(versioned[file] ?? file, versioned[file] ? release : root), 'utf8'));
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
// An abandoned, never-submitted reservation expires; an attempted one cannot be voided.
const stale = (await reserve('stale@example.invalid', '52345678000199', 'f'.repeat(64))).rows[0].id;
await db.query(
  "update public.cfiscal_guest_orders set created_at=now()-interval '31 minutes' where order_id=$1",
  [stale],
);
assert.ok((await reserve('stale@example.invalid', '52345678000199', '1'.repeat(64))).rows[0].id);
assert.equal(
  (await db.query('select status from public.cfiscal_pix_avulso where id=$1', [stale])).rows[0]
    .status,
  'void',
);
await db.query(
  "update public.cfiscal_guest_orders set created_at=now()-interval '31 minutes' where order_id=$1",
  [id],
);
assert.equal((await reserve(email, cnpj, '2'.repeat(64))).rows[0].id, null);
assert.equal(
  (await db.query('select status from public.cfiscal_pix_avulso where id=$1', [id])).rows[0].status,
  'pending',
);
const owner = '00000000-0000-4000-8000-000000000001',
  other = '00000000-0000-4000-8000-000000000002';
await db.query('insert into auth.users values($1,$2,now()),($3,$4,now())', [
  owner,
  email,
  other,
  'other@example.invalid',
]);
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
await db.exec('set role authenticated');
assert.equal(
  (await db.query('select public.cfiscal_recover_guest_order($1,$2) ok', [cnpj, '3'.repeat(64)]))
    .rows[0].ok,
  false,
);
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
assert.equal(
  (await db.query('select public.cfiscal_recover_guest_order($1,$2) ok', [cnpj, '3'.repeat(64)]))
    .rows[0].ok,
  true,
);
await db.exec('reset role');
await db.query(
  "update public.cfiscal_guest_orders set token_expires_at=now()-interval '1 second',provider_last=null where order_id=$1",
  [id],
);
assert.equal(
  (await db.query('select public.cfiscal_guest_provider_attempt($1,$2) ok', [id, '3'.repeat(64)]))
    .rows[0].ok,
  false,
);
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
await db.exec('set role authenticated');
assert.equal(
  (await db.query('select public.cfiscal_recover_guest_order($1,$2) ok', [cnpj, 'b'.repeat(64)]))
    .rows[0].ok,
  true,
);
await db.exec('reset role');
assert.equal(
  (
    await db.query(
      'select token_expires_at>now() ok from public.cfiscal_guest_orders where order_id=$1',
      [id],
    )
  ).rows[0].ok,
  true,
);
assert.equal(
  (await db.query('select public.cfiscal_guest_provider_attempt($1,$2) ok', [id, 'a'.repeat(64)]))
    .rows[0].ok,
  false,
);
assert.equal(
  (await db.query('select public.cfiscal_begin_guest_recovery($1,$2) ok', [email, cnpj])).rows[0]
    .ok,
  true,
);
assert.equal(
  (await db.query('select public.cfiscal_begin_guest_recovery($1,$2) ok', [email, cnpj])).rows[0]
    .ok,
  false,
);
assert.equal(
  (
    await db.query('select public.cfiscal_begin_guest_recovery($1,$2) ok', [
      'other@example.invalid',
      cnpj,
    ])
  ).rows[0].ok,
  true,
);
// The proof email is limited per address even when no order exists.
await db.query(
  "update public.cfiscal_recovery_requests set created_at=now()-interval '16 minutes' where email='other@example.invalid'",
);
assert.equal(
  (
    await db.query('select public.cfiscal_begin_guest_recovery($1,$2) ok', [
      'other@example.invalid',
      cnpj,
    ])
  ).rows[0].ok,
  true,
);
await db.query(
  "update public.cfiscal_recovery_requests set created_at=now()-interval '16 minutes' where email='other@example.invalid'",
);
assert.equal(
  (
    await db.query('select public.cfiscal_begin_guest_recovery($1,$2) ok', [
      'other@example.invalid',
      cnpj,
    ])
  ).rows[0].ok,
  true,
);
await db.query(
  "update public.cfiscal_recovery_requests set created_at=now()-interval '16 minutes' where email='other@example.invalid'",
);
assert.equal(
  (
    await db.query('select public.cfiscal_begin_guest_recovery($1,$2) ok', [
      'other@example.invalid',
      cnpj,
    ])
  ).rows[0].ok,
  false,
);
// Request behavior does not disclose whether an order/account exists.
await db.exec('set role anon');
await assert.rejects(() => db.query('select * from public.cfiscal_recovery_requests'));
await db.exec('reset role');
// Simulate provider confirmation, then prepare identity only after verified Auth.
const buyer = '00000000-0000-4000-8000-000000000009';
const guest = (await reserve('new@example.invalid', '62345678000199', '4'.repeat(64))).rows[0].id;
await db.query(
  "update public.cfiscal_pix_avulso set payment='fake-provider-order',status='settled_unclaimed' where id=$1",
  [guest],
);
assert.equal(
  (await db.query('select public.cfiscal_begin_guest_invite($1,false) email', [guest])).rows[0]
    .email,
  'new@example.invalid',
);
assert.equal(
  (await db.query('select public.cfiscal_begin_guest_invite($1,false) email', [guest])).rows[0]
    .email,
  null,
);
await db.query('insert into auth.users values($1,$2,null)', [buyer, 'new@example.invalid']);
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [buyer]);
await db.exec('set role authenticated');
assert.equal(
  (await db.query('select public.cfiscal_prepare_guest_identity(true) ok')).rows[0].ok,
  false,
);
await db.exec('reset role');
await db.query('update auth.users set email_confirmed_at=now() where id=$1', [buyer]);
await db.exec('set role authenticated');
assert.equal(
  (
    await db.query('select public.cfiscal_recover_guest_order($1,$2) ok', [
      '62345678000199',
      '7'.repeat(64),
    ])
  ).rows[0].ok,
  true,
);
assert.equal(
  (await db.query('select public.cfiscal_prepare_guest_identity(true) ok')).rows[0].ok,
  true,
);
assert.equal(
  (await db.query('select public.cfiscal_prepare_guest_identity(true) ok')).rows[0].ok,
  false,
);
assert.equal(
  (await db.query('select public.cfiscal_claim_settled_order($1) ok', [guest])).rows[0].ok,
  false,
);
await db.exec('reset role');
const identity = (
  await db.query('select client_id,status from public.identities where auth_user_id=$1', [buyer])
).rows[0];
assert.deepEqual(identity, { client_id: null, status: 'PENDING_INVITE' });
assert.equal(
  (await db.query('select count(*)::int n from public.client_memberships')).rows[0].n,
  0,
);
// The identity was generated by the verified-user RPC; emulate the existing activation.
await db.query("update public.identities set status='ACTIVE' where auth_user_id=$1", [buyer]);
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [buyer]);
await db.exec('set role authenticated');
assert.equal(
  (await db.query('select public.cfiscal_claim_settled_order($1) ok', [guest])).rows[0].ok,
  true,
);
assert.equal(
  (await db.query('select public.cfiscal_claim_settled_order($1) ok', [guest])).rows[0].ok,
  true,
);
assert.equal(
  (
    await db.query('select public.cfiscal_recover_guest_order($1,$2) ok', [
      '62345678000199',
      '5'.repeat(64),
    ])
  ).rows[0].ok,
  false,
);
await db.exec('reset role');
await db.query(
  "update public.cfiscal_guest_orders set created_at=now()-interval '31 minutes' where order_id=$1",
  [guest],
);
assert.equal(
  (await reserve('new@example.invalid', '62345678000199', '6'.repeat(64))).rows[0].id,
  null,
);
assert.deepEqual(
  (await db.query('select status,price_cents from public.cfiscal_pix_avulso where id=$1', [guest]))
    .rows[0],
  { status: 'paid', price_cents: 1000 },
);
// A confirmed existing Auth account is not invited again and can claim its paid order.
const existingUser = '00000000-0000-4000-8000-000000000010';
const existingOrder = (await reserve('existing@example.invalid', '72345678000199', '8'.repeat(64)))
  .rows[0].id;
await db.query('insert into auth.users values($1,$2,now())', [
  existingUser,
  'existing@example.invalid',
]);
await db.query(
  "update public.cfiscal_pix_avulso set payment='other-fake-order',status='settled_unclaimed' where id=$1",
  [existingOrder],
);
assert.equal(
  (await db.query('select public.cfiscal_begin_guest_invite($1,false) email', [existingOrder]))
    .rows[0].email,
  null,
);
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [existingUser]);
await db.exec('set role authenticated');
assert.equal(
  (await db.query('select public.cfiscal_prepare_guest_identity(false) ok')).rows[0].ok,
  true,
);
assert.equal(
  (await db.query('select public.cfiscal_claim_settled_order($1) ok', [existingOrder])).rows[0].ok,
  true,
);
await db.exec('reset role');
// A historical R$ 15 pending order remains unchanged by visitor reservation/recovery.
const old = (
  await db.query(
    "insert into public.cfiscal_pix_avulso(email,cnpj,collector,payment) values('old@example.invalid','82345678000199','42','historic-fake-order') returning id",
  )
).rows[0].id;
assert.equal(
  (await reserve('old@example.invalid', '82345678000199', '9'.repeat(64))).rows[0].id,
  null,
);
assert.deepEqual(
  (await db.query('select status,price_cents from public.cfiscal_pix_avulso where id=$1', [old]))
    .rows[0],
  { status: 'pending', price_cents: 1500 },
);
const existingIdentity = (
  await db.query('select id from public.identities where auth_user_id=$1', [existingUser])
).rows[0].id;
const oldPaid = (
  await db.query(
    "insert into public.cfiscal_pix_avulso(email,cnpj,collector,payment,identity_id,status) values('existing@example.invalid','92345678000199','42','historic-paid-order',$1,'paid') returning id",
    [existingIdentity],
  )
).rows[0].id;
assert.equal(
  (await reserve('existing@example.invalid', '92345678000199', '0'.repeat(64))).rows[0].id,
  null,
);
assert.deepEqual(
  (
    await db.query('select status,price_cents from public.cfiscal_pix_avulso where id=$1', [
      oldPaid,
    ])
  ).rows[0],
  { status: 'paid', price_cents: 1500 },
);
console.log(
  'guest recovery and delivery: verified ownership, duplicate, paid preservation, no memberships: passed',
);
await db.close();
