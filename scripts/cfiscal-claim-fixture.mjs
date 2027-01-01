import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
create table auth.users (id uuid primary key,email text,email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
create table public.clients (id uuid primary key, document text);
create table public.identities (id uuid primary key,auth_user_id uuid, email text,status text,client_id uuid references public.clients(id));
create table public.client_memberships (identity_id uuid,client_id uuid);`);
const root = new URL('../supabase/candidates/', import.meta.url);
const release = new URL('../supabase/releases/cfiscal-commercial/supabase/migrations/', import.meta.url);
const versioned = {'cfiscal_pix_preco.sql': '20270101141944_cfiscal_pix_preco.sql', 'cfiscal_pix_claim.sql': '20270101142008_cfiscal_pix_claim.sql', 'cfiscal_guest_orders.sql': '20270101142013_cfiscal_guest_orders.sql', 'cfiscal_guest_recovery.sql': '20270101142017_cfiscal_guest_recovery.sql', 'cfiscal_guest_delivery.sql': '20270101142022_cfiscal_guest_delivery.sql', 'cfiscal_guest_expiry.sql': '20270101142035_cfiscal_guest_expiry.sql', 'cfiscal_guest_recovery_privacy.sql': '20270101142042_cfiscal_guest_recovery_privacy.sql'};
for (const f of ['cfiscal_pix_avulso.sql', 'cfiscal_pix_preco.sql', 'cfiscal_pix_claim.sql'])
  await db.exec(await readFile(new URL(versioned[f] ?? f, versioned[f] ? release : root), 'utf8'));
const user = '00000000-0000-4000-8000-000000000001',
  other = '00000000-0000-4000-8000-000000000002',
  identity = '00000000-0000-4000-8000-000000000003',
  otherIdentity = '00000000-0000-4000-8000-000000000004',
  client = '00000000-0000-4000-8000-000000000005',
  buyerClient = '00000000-0000-4000-8000-000000000007',
  order = '00000000-0000-4000-8000-000000000006';
await db.query('insert into auth.users values ($1,$2,now()),($3,$4,now())', [
  user,
  'buyer@example.invalid',
  other,
  'other@example.invalid',
]);
await db.query('insert into public.clients values ($1,$2),($3,$4)', [
  client,
  '00000000000000',
  buyerClient,
  '11111111111111',
]);
await db.query(
  "insert into public.identities values ($1,$2,$3,'ACTIVE',$4),($5,$6,$7,'ACTIVE',$8)",
  [
    identity,
    user,
    'buyer@example.invalid',
    buyerClient,
    otherIdentity,
    other,
    'other@example.invalid',
    client,
  ],
);
await db.query('insert into public.client_memberships values ($1,$2)', [otherIdentity, client]);
await db.query(
  "insert into public.cfiscal_pix_avulso(id,email,cnpj,collector,payment,status,price_cents) values($1,$2,$3,'42','mock-order','pending',1000)",
  [order, 'buyer@example.invalid', '00000000000000'],
);
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
await db.exec('set role authenticated');
await assert.rejects(() =>
  db.query("update public.cfiscal_pix_avulso set status='paid' where id=$1", [order]),
);
assert.equal(
  (await db.query('select public.cfiscal_claim_settled_order($1) as ok', [order])).rows[0].ok,
  false,
);
await db.exec('reset role');
await db.query("update public.cfiscal_pix_avulso set status='settled_unclaimed' where id=$1", [
  order,
]);
await db.query('update auth.users set email_confirmed_at = null where id=$1', [user]);
await db.exec('set role authenticated');
assert.equal(
  (await db.query('select public.cfiscal_claim_settled_order($1) as ok', [order])).rows[0].ok,
  false,
);
await db.exec('reset role');
await db.query('update auth.users set email_confirmed_at = now() where id=$1', [user]);
await db.query("update public.identities set status='SUSPENDED' where id=$1", [identity]);
await db.exec('set role authenticated');
assert.equal(
  (await db.query('select public.cfiscal_claim_settled_order($1) as ok', [order])).rows[0].ok,
  false,
);
await db.exec('reset role');
await db.query("update public.identities set status='ACTIVE' where id=$1", [identity]);
await db.exec('set role authenticated');
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
assert.equal(
  (await db.query('select public.cfiscal_claim_settled_order($1) as ok', [order])).rows[0].ok,
  false,
);
await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
let claims = await Promise.all([
  db.query('select public.cfiscal_claim_settled_order($1) as ok', [order]),
  db.query('select public.cfiscal_claim_settled_order($1) as ok', [order]),
]);
assert.deepEqual(
  claims.map((r) => r.rows[0].ok),
  [true, true],
);
await db.exec('reset role');
let row = (
  await db.query(
    'select status,identity_id,price_cents from public.cfiscal_pix_avulso where id=$1',
    [order],
  )
).rows[0];
assert.equal(row.status, 'paid');
assert.equal(row.identity_id, identity);
assert.equal(row.price_cents, 1000);
assert.equal(
  (await db.query('select client_id from public.identities where id=$1', [identity])).rows[0]
    .client_id,
  buyerClient,
);
assert.equal(
  (await db.query('select count(*)::int as n from public.client_memberships')).rows[0].n,
  1,
);
await db.exec('set role anon');
await assert.rejects(() => db.query('select public.cfiscal_claim_settled_order($1)', [order]));
console.log(
  'pending blocked; other user blocked; claim idempotent; membership unchanged; anonymous denied',
);
await db.close();
