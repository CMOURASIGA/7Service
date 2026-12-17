import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { chromium } from 'playwright';
import { confirmTestOrders } from './cfiscal-access-settlement-fixture.mjs';
import { inviteCustomers, validInvitation } from './cfiscal-access-browser-fixture.mjs';

const json = async (url, options) => {
  const response = await fetch(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error('fixture_local_http_' + response.status);
  return response.json();
};

async function readLocalMail(email) {
  const base = 'http://127.0.0.1:54383/api/v1';
  for (let attempt = 0; attempt < 30; attempt++) {
    const { messages } = await json(base + '/messages');
    const matches = messages.filter((m) => m.To.length === 1 && m.To[0].Address === email);
    if (matches.length > 1) throw Error('fixture_duplicate_invitation');
    if (matches.length) {
      const mail = await json(base + '/message/' + encodeURIComponent(matches[0].ID));
      const urls = (mail.HTML || '').matchAll(/href=["']([^"']+)["']/gi);
      for (const [, value] of urls) {
        const candidate = value.replaceAll('&amp;', '&');
        if (candidate.startsWith('http://127.0.0.1:54384/auth/confirm?'))
          return validInvitation(candidate);
      }
      throw Error('fixture_local_invitation_link_missing');
    }
    await delay(300);
  }
  throw Error('fixture_local_mail_timeout');
}

export function issueLabToken(secret, role) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const payload =
    enc({ alg: 'HS256', typ: 'JWT' }) +
    '.' +
    enc({ role, iss: 'supabase', exp: Math.floor(Date.now() / 1000) + 1800 });
  return payload + '.' + createHmac('sha256', secret).update(payload).digest('base64url');
}

export async function awaitHttp(url, phase, child) {
  for (let i = 0; i < 90; i++) {
    if (child && (child.exitCode !== null || child.signalCode !== null))
      throw Error('fixture_' + phase + '_process_exited');
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1500) });
      await response.body?.cancel();
      if (response.ok) return;
    } catch {
      // A newly booting process is expected to briefly refuse a connection.
    }
    await delay(500);
  }
  throw Error('fixture_' + phase + '_readiness_timeout');
}

async function prepareOperator(pool, token) {
  const operator = {
    email: 'fixture-' + randomUUID() + '@example.invalid',
    password: randomBytes(32).toString('hex') + 'Aa1!',
  };
  const user = await json('http://127.0.0.1:54381/auth/v1/admin/users', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      apikey: token,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ ...operator, email_confirm: true }),
  });
  // Only seed the synthetic staff operator, using its real GoTrue UID.
  // Customers are created exclusively by the original invitation action.
  const assignment = await pool.query(
    `
    with fixture_operator as (
      insert into public.internal_users(auth_user_id,first_name,last_name,email)
      values($1,'Operador','Sintético',$2) returning id
    )
    insert into public.internal_user_roles(internal_user_id,role_id)
    select o.id,r.id from fixture_operator o, public.internal_roles r
    where r.code='OPERATIONS_ADMIN'`,
    [user.id, operator.email],
  );
  if (assignment.rowCount !== 1) throw Error('fixture_operator_role_missing');
  return operator;
}

// Docker may deny the host access to ports on an internal network. Keep
// the network internal and transport only these fixed local lab services
// through the stdout/stdin of a process in this Compose project's relay.
export async function openLoopbackRelays(env, args, servers, developAuth = false) {
  const children = new Set();
  const sockets = new Set();
  servers.closeAll = () => {
    for (const socket of sockets) socket.destroy();
    for (const child of children) child.kill();
    for (const server of servers.listeners) server.close();
  };
  for (const [port, host, target] of [
    [54382, 'postgres', 5432],
    [54383, 'mail', 8025],
    [54381, 'gateway', 8080],
    ...(developAuth ? [[54321, 'gateway', 8080]] : []),
  ]) {
    const server = createServer((socket) => {
      sockets.add(socket);
      const child = spawn('docker', [...args, 'exec', '-T', 'relay', 'nc', host, String(target)], {
        env,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      children.add(child);
      child.once('error', () => socket.destroy());
      child.once('close', () => {
        children.delete(child);
        socket.destroy();
      });
      child.stdin.on('error', () => socket.destroy());
      socket.on('error', () => child.kill());
      socket.once('close', () => {
        sockets.delete(socket);
        child.kill();
      });
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
    });
    servers.listeners.push(server);
    try {
      const ready = once(server, 'listening');
      server.listen(port, '127.0.0.1');
      await ready;
    } catch {
      throw Error('fixture_loopback_port_unavailable_' + port);
    }
    server.on('error', () => {});
  }
}

export async function runIsolatedFixture(env, args) {
  if (
    env.CFISCAL_ACCESS_GOTRUE_LAB_ENABLED !== 'true' ||
    !/^cfiscal-auth-[0-9a-f]{10}$/.test(args[2])
  )
    throw Error('fixture_project_invalid');
  function boot(...services) {
    console.log('CFISCAL_LAB_PHASE=boot_' + services.join('_'));
    execFileSync(
      'docker',
      [...args, 'up', '-d', '--pull', 'never', '--no-build', '--wait', ...services],
      {
        env,
        encoding: 'utf8',
        timeout: 120000,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  }
  if (!/^[0-9a-f]{48}$/.test(env.CFISCAL_LAB_PG_PASSWORD))
    throw Error('fixture_synthetic_password_required');
  const recoveryOnly = process.argv.includes('--reconcile-first-invite');
  boot('postgres', 'mail', 'relay');
  const relays = { listeners: [], closeAll() {} };
  const config = {
    host: '127.0.0.1',
    port: 54382,
    user: 'postgres',
    password: env.CFISCAL_LAB_PG_PASSWORD,
    connectionTimeoutMillis: 3000,
    max: 1,
  };
  const access = new Pool({ ...config, database: 'postgres' });
  const commercial = new Pool({ ...config, database: 'cfiscal_avulsa_disposable' });
  let portal;
  try {
    await openLoopbackRelays(env, args, relays);
    console.log('CFISCAL_LAB_PHASE=connect_disposable_db');
    await access.query('select 1');
    boot('gateway');
    await awaitHttp('http://127.0.0.1:54381/auth/v1/health', 'gotrue');
    console.log('CFISCAL_ACCESS_GOTRUE_BOOT=LOCAL_AUTH_READY');
    console.log('CFISCAL_LAB_PHASE=prepare_disposable_db');
    await access.query('create database cfiscal_avulsa_disposable');
    const owners = recoveryOnly ? [] : await confirmTestOrders(commercial);
    console.log('CFISCAL_ACCESS_FIXTURE_SETTLED_ORDERS=' + owners.length);
    // These migrations belong to Access. Never synthesize auth.users, auth.uid or its activation RPC.
    console.log('CFISCAL_LAB_PHASE=apply_access_migrations');
    const directory = new URL('../supabase/migrations/', import.meta.url);
    for (const name of (await readdir(directory)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) {
      // Object storage is not installed or called by this test. This migration
      // declares only unrelated storage buckets/policies, not Access identities.
      if (name === '00000000000013_storage_buckets.sql') {
        console.log('CFISCAL_LAB_NOT_IN_SCOPE=storage_buckets_and_object_policies');
        continue;
      }
      const sql = await readFile(new URL(name, directory), 'utf8');
      try {
        await access.query(sql);
      } catch (error) {
        throw Error('fixture_migration_' + name + '_' + (error.code || 'failed'));
      }
    }
    await access.query("notify pgrst, 'reload schema'");
    const accessUrl = 'http://127.0.0.1:54381';
    const anon = issueLabToken(env.CFISCAL_LAB_JWT_SECRET, 'anon');
    const service = issueLabToken(env.CFISCAL_LAB_JWT_SECRET, 'service_role');
    console.log('CFISCAL_LAB_PHASE=prepare_operator');
    const operator = recoveryOnly ? null : await prepareOperator(access, service);
    for (const owner of owners)
      await access.query(
        "insert into public.clients(id,person_type,document,legal_name) values($1,'PJ',$2,'Empresa Sintética')",
        [owner.customerId, owner.cnpj],
      );
    const portalEnv = {
      PATH: env.PATH,
      HOME: env.HOME,
      NODE_ENV: 'development',
      APP_ENV: 'development',
      NEXT_PUBLIC_APP_ENV: 'development',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fileURLToPath(
        new URL('./cfiscal-access-local-fonts.cjs', import.meta.url),
      ),
      NEXT_PUBLIC_SUPABASE_URL: accessUrl,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: anon,
      SUPABASE_SERVICE_ROLE_KEY: service,
      CFISCAL_ACCESS_GOTRUE_LAB_ENABLED: 'true',
      CFISCAL_AVULSA_WEB_LAB_ENABLED: 'true',
      CFISCAL_ACCESS_OPERATIONAL_AUTH_ENABLED: 'true',
      CFISCAL_AVULSA_LAB_PG_URL:
        'postgres://postgres:' +
        env.CFISCAL_LAB_PG_PASSWORD +
        '@127.0.0.1:54382/cfiscal_avulsa_disposable',
    };
    portal = spawn(
      process.execPath,
      [
        'node_modules/next/dist/bin/next',
        'dev',
        '--webpack',
        '--hostname',
        '127.0.0.1',
        '--port',
        '54384',
      ],
      {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        env: { ...portalEnv },
        detached: true,
        stdio: 'ignore',
      },
    );
    portal.on('error', () => {}); // Readiness will report a sanitized failure.
    await awaitHttp('http://127.0.0.1:54384/entrar', 'portal', portal);
    await awaitHttp('http://127.0.0.1:54384/login', 'operator_portal', portal);
    console.log('CFISCAL_LAB_PHASE=portal_ready');
    const browser = await chromium.launch();
    try {
      if (recoveryOnly) {
        const names = JSON.parse(
          execFileSync('docker', ['network', 'inspect', args[2] + '_isolated'], {
            encoding: 'utf8',
          }),
        );
        if (
          names.length !== 1 ||
          !names[0].Internal ||
          Object.keys(names[0].Containers).length !== 6
        )
          throw Error('fixture_network_invalid');
        for (const id of Object.keys(names[0].Containers)) {
          const [c] = JSON.parse(execFileSync('docker', ['inspect', id], { encoding: 'utf8' }));
          if (
            Object.keys(c.NetworkSettings.Networks).length !== 1 ||
            Object.keys(c.HostConfig.PortBindings || {}).length
          )
            throw Error('fixture_network_invalid');
        }
        const { prove } = await import('./first-invite-recovery.mjs');
        await prove({ access, service, browser, readLocalMail });
        return;
      }
      await inviteCustomers(browser, commercial, owners, operator, readLocalMail, async (email) => {
        if (!owners.some((owner) => owner.email === email))
          throw Error('fixture_unexpected_identity');
        const result = await access.query(
          'select status from public.identities where lower(email) = lower($1)',
          [email],
        );
        if (result.rowCount !== 1) return 'IDENTITY_COUNT_' + result.rowCount;
        const state = result.rows[0].status;
        return ['PENDING_INVITE', 'ACTIVE'].includes(state) ? state : 'OTHER';
      });
    } finally {
      await browser.close();
    }
  } finally {
    if (portal?.pid) {
      // Linux runner: also stop the Next server subprocess, not only its wrapper.
      const stopped = once(portal, 'exit').catch(() => {});
      try {
        process.kill(-portal.pid, 'SIGTERM');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
      await Promise.race([stopped, delay(2500)]);
      try {
        process.kill(-portal.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    await Promise.all([access.end(), commercial.end()]).finally(() => relays.closeAll());
  }
}
