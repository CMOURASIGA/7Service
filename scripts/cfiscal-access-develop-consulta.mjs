import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { awaitHttp, issueLabToken, openLoopbackRelays } from './cfiscal-access-runtime-fixture.mjs';

const expectedSha = '5c918cc224c4e6f6ecb4e0563354654a2d0ea157';
const subject = resolve(process.argv[2] || 'develop-subject');
const portalUrl = 'http://127.0.0.1:3000';
const authUrl = 'http://127.0.0.1:54321';
const path = '/cfiscal/consulta-avulsa';
const project = 'cfiscal-develop-' + randomBytes(5).toString('hex');
const compose = fileURLToPath(
  new URL('./cfiscal-access-gotrue-local.compose.yml', import.meta.url),
);
const args = ['compose', '-p', project, '-f', compose];
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  CFISCAL_LAB_PG_PASSWORD: randomBytes(24).toString('hex'),
  CFISCAL_LAB_JWT_SECRET: randomBytes(48).toString('hex'),
  CFISCAL_LAB_SMTP_IMAGE: 'axllent/mailpit:1.24.2',
};
const relays = { listeners: [], closeAll() {} };
const token = (role) => issueLabToken(env.CFISCAL_LAB_JWT_SECRET, role);
let phase = 'verify_checkout',
  portal,
  browser,
  setup = false;
const docker = (...extra) =>
  execFileSync('docker', [...args, ...extra], { env, timeout: 160000, stdio: 'pipe' });

async function syntheticUser() {
  const email = 'fixture-' + randomUUID() + '@example.invalid';
  const password = randomBytes(24).toString('hex') + 'Aa1!';
  const service = token('service_role');
  const res = await fetch(authUrl + '/auth/v1/admin/users', {
    method: 'POST',
    headers: {
      apikey: service,
      authorization: 'Bearer ' + service,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
    signal: AbortSignal.timeout(7500),
    redirect: 'error',
  });
  assert.ok(res.ok);
  const { id } = await res.json();
  assert.match(id, /^[0-9a-f-]{36}$/i);
  return { id, email, password };
}

async function login(account) {
  const page = await browser.newPage();
  await page.goto(portalUrl + '/entrar');
  await page.getByLabel('E-mail', { exact: true }).fill(account.email);
  await page.getByLabel('Senha', { exact: true }).fill(account.password);
  const signIn = page.waitForResponse(
    (res) => res.url().startsWith(authUrl + '/auth/v1/token?') && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  assert.equal((await signIn).status(), 200);
  await page.waitForURL('**/meus-sistemas', { timeout: 30000 });
  return page;
}
async function clickAndRead(page, label, expected) {
  const verified = page.waitForResponse(
    (res) => res.url() === portalUrl + path && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: label, exact: true }).click();
  assert.equal((await verified).status(), 200);
  const status = page.getByRole('status').filter({ hasText: expected });
  await status.waitFor();
  assert.equal((await status.innerText()).trim(), expected);
}

try {
  assert.equal(
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: subject, encoding: 'utf8' }).trim(),
    expectedSha,
  );
  for (const filename of ['.env', '.env.local', '.env.development', '.env.development.local'])
    assert.equal(existsSync(resolve(subject, filename)), false);
  console.log('CFISCAL_DEVELOP_SHA=' + expectedSha);
  phase = 'boot_local_auth';
  setup = true;
  docker('up', '-d', '--pull', 'never', '--no-build', '--wait', 'postgres', 'relay', 'gateway');
  await openLoopbackRelays(env, args, relays, true);
  await awaitHttp(authUrl + '/auth/v1/health', 'official_gotrue');
  const allowed = await syntheticUser();
  const other = await syntheticUser();

  phase = 'boot_develop_portal';
  portal = spawn(
    process.execPath,
    [
      'node_modules/next/dist/bin/next',
      'dev',
      '--webpack',
      '--hostname',
      '127.0.0.1',
      '--port',
      '3000',
    ],
    {
      cwd: subject,
      detached: true,
      stdio: 'ignore',
      env: {
        PATH: env.PATH,
        HOME: env.HOME,
        NODE_ENV: 'development',
        APP_ENV: 'development',
        NEXT_PUBLIC_APP_ENV: 'development',
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fileURLToPath(
          new URL('./cfiscal-access-local-fonts.cjs', import.meta.url),
        ),
        NEXT_PUBLIC_SUPABASE_URL: authUrl,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: token('anon'),
        CFISCAL_AVULSA_LOCAL: '1',
        CFISCAL_PILOT_SUBJECT: allowed.id,
      },
    },
  );
  portal.on('error', () => {});
  await awaitHttp(portalUrl + '/entrar', 'develop_next', portal);

  phase = 'anonymous_denied';
  const anonymous = await fetch(portalUrl + path, { redirect: 'manual' });
  assert.equal(anonymous.status, 307);
  assert.equal(new URL(anonymous.headers.get('location'), portalUrl).pathname, '/login');
  console.log('CFISCAL_DEVELOP_ANONYMOUS=DENIED');

  browser = await chromium.launch();
  phase = 'authenticate_other';
  const denied = await login(other);
  assert.equal((await denied.goto(portalUrl + path)).status(), 403);
  console.log('CFISCAL_DEVELOP_OTHER_PARTICIPANT=DENIED');

  phase = 'authenticate_allowed';
  const page = await login(allowed);
  const initial = await page.goto(portalUrl + path);
  assert.equal(initial.status(), 200);
  assert.match(initial.headers()['cache-control'], /no-store/);
  console.log('CFISCAL_DEVELOP_GOTRUE_LOGIN=PASS');

  phase = 'consultation_steps';
  await clickAndRead(page, 'Consultar CNPJ', 'CNPJ sem liquidação · R$ 15,00.');
  await clickAndRead(page, 'Criar pedido', 'Pedido fictício de R$ 15,00.');
  await clickAndRead(
    page,
    'Confirmar liquidação fictícia',
    'Liquidação fictícia confirmada. Convite na fila local.',
  );
  await clickAndRead(page, 'Confirmar liquidação fictícia', 'Evento já conciliado.');
  await clickAndRead(page, 'Consultar CNPJ', 'Consulta autorizada · R$ 0,00.');
  await clickAndRead(page, 'Consultar CNPJ', 'Consulta autorizada · R$ 0,00.');
  await clickAndRead(page, 'Verificar outro CNPJ', 'CNPJ sem liquidação · R$ 15,00.');
  console.log('CFISCAL_DEVELOP_PRICE_REPEAT_AND_OTHER_CNPJ=PASS');
} catch {
  console.error('CFISCAL_DEVELOP_FAILED_PHASE=' + phase);
  process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } catch {
    process.exitCode = 1;
  }
  if (portal?.pid) {
    const stop = once(portal, 'exit').catch(() => {});
    try {
      process.kill(-portal.pid, 'SIGTERM');
    } catch (e) {
      if (e.code !== 'ESRCH') process.exitCode = 1;
    }
    await Promise.race([stop, delay(1500)]);
    try {
      process.kill(-portal.pid, 'SIGKILL');
    } catch (e) {
      if (e.code !== 'ESRCH') process.exitCode = 1;
    }
  }
  relays.closeAll();
  if (setup) {
    try {
      docker('down', '--volumes', '--remove-orphans');
      assert.equal(docker('ps', '-aq').toString().trim(), '');
      console.log('CFISCAL_DEVELOP_CLEANUP=PASS');
    } catch {
      console.error('CFISCAL_DEVELOP_CLEANUP=FAILED');
      process.exitCode = 1;
    }
  }
}
if (!process.exitCode) console.log('CFISCAL_DEVELOP_CONSULTA=PASS');
