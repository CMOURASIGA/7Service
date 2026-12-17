import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { exerciseCustomer, prepareActivationRoutes } from './cfiscal-access-browser-fixture.mjs';

export async function prove({ access, service, browser, readLocalMail }) {
  const email = 'fixture-' + randomUUID() + '@example.invalid';
  const headers = {
    authorization: 'Bearer ' + service,
    apikey: service,
    'content-type': 'application/json',
  };
  const base = 'http://127.0.0.1:54381/auth/v1';
  async function lookup() {
    const r = await fetch(base + '/admin/users?page=1&per_page=100', {
      headers,
      redirect: 'error',
    });
    assert.equal(r.status, 200);
    const { users } = await r.json();
    assert.ok(users.length < 100); // fresh database, entire result inspected
    return users.filter((u) => u.email === email);
  }
  const state = async () =>
    (await access.query('select status from public.identities where email=$1', [email])).rows[0]
      ?.status;
  assert.equal((await lookup()).length, 0);
  await access.query(
    "insert into public.identities(first_name,last_name,email,status) values('Cliente','Teste',$1,'PENDING_INVITE')",
    [email],
  );
  const response = await fetch(base + '/invite', {
    method: 'POST',
    headers,
    body: JSON.stringify({ email }),
    redirect: 'error',
  });
  assert.ok(response.ok);
  await response.body.cancel(); // never deserialize returned identity
  const matches = await lookup();
  assert.equal(matches.length, 1);
  const uid = matches[0].id;
  assert.ok(matches[0].invited_at);
  async function bind(candidate) {
    // Independent database witness for this isolated Auth tenant; no email-only update.
    return (
      await access.query(
        `update public.identities i set auth_user_id=u.id from auth.users u
      where i.email=$1 and u.email=i.email and u.id=$2 and i.status='PENDING_INVITE'
      and (i.auth_user_id is null or i.auth_user_id=u.id) and u.invited_at is not null`,
        [email, candidate],
      )
    ).rowCount;
  }
  assert.equal(await bind(randomUUID()), 0);
  assert.equal(await bind(uid), 1);
  assert.equal((await lookup())[0].id, uid);
  assert.equal(await state(), 'PENDING_INVITE');
  const link = await readLocalMail(email);
  const context = await browser.newContext();
  try {
    await prepareActivationRoutes(context.request, { anonymous: true });
  } finally {
    await context.close();
  }
  await exerciseCustomer(browser, { email, cnpj: '00000000000191' }, null, link, state, true);
  assert.equal(await state(), 'ACTIVE');
  const messages = await fetch('http://127.0.0.1:54383/api/v1/messages', { redirect: 'error' });
  assert.equal(messages.status, 200);
  assert.equal((await messages.json()).total, 1);
  console.log('FIRST_INVITE_RECOVERY=PASS');
}
