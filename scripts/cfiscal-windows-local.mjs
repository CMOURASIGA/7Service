#!/usr/bin/env node
// Windows and Linux isolated launcher: no installs, no remote databases and no real billing.
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  CfiscalSyntheticStatementReconciler,
  createLabOperator,
} from '../src/lib/cfiscal/avulsa/cfiscal-synthetic-statement.mjs';
import {
  createCfiscalLabWeb,
  createDefaultCfiscalLabIdentity,
} from '../src/lib/cfiscal/avulsa/cfiscal-lab-web.mjs';
import {
  AccessCustomerContractBridge,
  DisposableAccessAuthContract,
} from '../src/lib/cfiscal/avulsa/access-auth-contract-bridge.mjs';

const smoke = process.argv.includes('--smoke');
const preflight = process.argv.includes('--preflight-only');
const name = 'cfiscal-local-' + randomUUID().slice(0, 12);
const image = 'postgres:16';
const emailNew = 'novo@example.invalid';
const emailExisting = 'existente@example.invalid';
const passwordExisting = 'Senha-Sintetica-Existente-2026';
const cnpj = '00000000000191';
const database = 'cfiscal_avulsa_disposable';
const docker = (args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 12_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
function blocked(why) {
  console.error('CFISCAL_LOCAL_BLOCKED=' + why);
  process.exit(2);
}
if (process.env.NODE_ENV === 'production' || process.env.VERCEL || process.env.VERCEL_ENV)
  blocked('production_environment_denied');
if (process.env.CFISCAL_AVULSA_LAB_PG_URL || process.env.DATABASE_URL)
  blocked('external_database_configuration_denied');
if (process.env.CFISCAL_RTC_REGULAR_CHECKOUT || process.env.CFISCAL_RTC_SIMPLES_CHECKOUT)
  blocked('engine_override_denied');
if (Number(process.versions.node.split('.')[0]) < 22) blocked('node_22_required');
try {
  docker(['version', '--format', '{{.Server.Version}}']);
} catch {
  blocked('docker_engine_not_available');
}
try {
  docker(['image', 'inspect', image, '--format', '{{.Id}}']);
} catch {
  blocked('postgres_16_image_not_cached_no_automatic_pull');
}
if (preflight) {
  console.log('CFISCAL_WINDOWS_PREFLIGHT=PASS;node_22;docker_running;postgres_image_cached');
  process.exit(0);
}
const { Pool } = await import('pg').catch(() => blocked('npm_ci_required_no_silent_install'));
let containerId,
  pool,
  app,
  closed = false;
async function cleanup() {
  if (closed) return;
  closed = true;
  if (app) await app.close().catch(() => {});
  if (pool) await pool.end().catch(() => {});
  if (containerId) {
    try {
      docker(['stop', '--time', '2', containerId]);
    } catch {
      console.error('CFISCAL_CLEANUP_WARNING=' + containerId);
    }
  }
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await cleanup();
    process.exit(0);
  });
try {
  const password = randomBytes(24).toString('hex');
  containerId = docker([
    'run',
    '--rm',
    '--detach',
    '--pull',
    'never',
    '--name',
    name,
    '--tmpfs',
    '/var/lib/postgresql/data:rw,size=256m',
    '--publish',
    '127.0.0.1::5432',
    '--env',
    'POSTGRES_PASSWORD=' + password,
    '--env',
    'POSTGRES_DB=' + database,
    '--env',
    'POSTGRES_USER=postgres',
    image,
  ]);
  const ports = JSON.parse(
    docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', containerId]),
  );
  const portInfo = ports['5432/tcp'];
  if (
    !Array.isArray(portInfo) ||
    portInfo.length !== 1 ||
    portInfo[0].HostIp !== '127.0.0.1' ||
    !/^[0-9]{2,5}$/.test(portInfo[0].HostPort)
  )
    throw Error('docker_postgres_not_bound_to_loopback');
  const port = Number(portInfo[0].HostPort);
  pool = new Pool({
    connectionString: 'postgres://postgres:' + password + '@127.0.0.1:' + port + '/' + database,
    max: 5,
    connectionTimeoutMillis: 1500,
  });
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await pool.query('SELECT current_database() AS db');
      if (r.rows[0].db !== database) throw Error('database_name_incorrect');
      ready = true;
      break;
    } catch {
      await delay(500);
    }
  }
  if (!ready) throw Error('postgres_disposable_start_timeout');
  const sql = await readFile(
    resolve(
      fileURLToPath(new URL('.', import.meta.url)),
      '../tests/integration/fixtures/cfiscal-avulsa-postgres.sql',
    ),
    'utf8',
  );
  await pool.query(sql);
  const operator = createLabOperator(),
    mailbox = [];
  const ledger = new CfiscalSyntheticStatementReconciler({ pool, operatorSecret: operator.secret });
  const auth = new DisposableAccessAuthContract();
  const bridge = new AccessCustomerContractBridge({ pool, auth, mailbox });
  process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED = 'true';
  app = await createCfiscalLabWeb({
    pool,
    identity: createDefaultCfiscalLabIdentity(),
    accessBridge: bridge,
    mailbox,
    creditVerifier: (credit) => ledger.verify(credit),
    engineCheckouts: {},
    port: 0,
  });
  async function settleExample(customerId, email) {
    const id = randomUUID(),
      txid = 'lab-' + id,
      creditId = 'credit-lab-' + id;
    await pool.query(
      'INSERT INTO cfiscal_avulsa_lab.orders(id,customer_id,email,cnpj,txid) VALUES($1,$2,$3,$4,$5)',
      [id, customerId, email, cnpj, txid],
    );
    await ledger.record({
      operator: operator.credential,
      entry: {
        creditId,
        statementId: 'extrato-descartavel',
        orderId: id,
        txid,
        amountCents: 1500,
        status: 'settled',
        creditedAt: new Date().toISOString(),
      },
    });
    await ledger.reconcile({
      operator: operator.credential,
      orderId: id,
      creditId,
      service: app.service,
    });
  }
  await settleExample('lab-new-' + randomUUID(), emailNew);
  const invitedCustomer = await pool.query(
    'SELECT customer_id FROM cfiscal_avulsa_lab.orders WHERE email=$1',
    [emailNew],
  );
  const invited = await bridge.issue({
    customerId: invitedCustomer.rows[0].customer_id,
    email: emailNew,
    cnpj,
  });
  if (invited.next !== 'invite_local_outbox') throw Error('invite_provision_failed');
  const token = mailbox.find((entry) => entry.email === emailNew)?.token;
  if (!token) throw Error('local_invite_missing');
  app.setDemoInvitation({ email: emailNew, cnpj, token });

  auth.createInvitedUser({ email: emailExisting, password: passwordExisting });
  await settleExample('lab-existing-' + randomUUID(), emailExisting);
  await bridge.login({ email: emailExisting, password: passwordExisting });

  const home = await fetch(app.baseUrl);
  if (home.status !== 200) throw Error('http_page_unavailable');
  console.log('CFISCAL_LOCAL_READY=' + app.baseUrl);
  console.log('CFISCAL_MODE=synthetic_only;postgres=tmpfs;bind=127.0.0.1;pix=disabled');
  console.log(
    'CFISCAL_ENGINE=unavailable_without_official_pinned_motor;no_fiscal_result_simulated',
  );
  console.log('CFISCAL_NEW=' + emailNew + ';invite_prefilled=true;choose_password_in_browser');
  console.log('CFISCAL_EXISTING=' + emailExisting + ';password=' + passwordExisting);
  console.log('CTRL+C encerra a demo e remove o PostgreSQL descartável');
  if (smoke) {
    const page = await home.text();
    if (!page.includes('CFISCAL DEMONSTRACAO SINTETICA')) throw Error('demo_page_not_marked');
    async function post(cookie, action, data) {
      const r = await fetch(app.baseUrl + '/api/' + action, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify(data),
      });
      return {
        status: r.status,
        data: await r.json(),
        cookie: r.headers.get('set-cookie')?.split(';')[0],
      };
    }
    const passwordNew = 'Senha-Sintetica-Nova-2026';
    const signup = await post(null, 'signup', {
      email: emailNew,
      inviteToken: token,
      password: passwordNew,
    });
    if (signup.status !== 201) throw Error('signup_failed');
    const login = await post(null, 'login', { email: emailNew, password: passwordNew });
    if (login.status !== 200) throw Error('new_login_failed');
    const free = await post(login.cookie, 'order', { cnpj });
    if (free.data.amountCents !== 0 || free.data.status !== 'authorized')
      throw Error('reconsultation_free_failed');
    const calc = await post(login.cookie, 'report', {
      cnpj,
      sampleId: '101',
      competence: '2027-03',
    });
    if (calc.data.status !== 'engine_unavailable' || calc.data.report !== null)
      throw Error('unauthorized_fiscal_result_claim');
    const other = await post(login.cookie, 'order', { cnpj: '00000000000272' });
    if (other.data.amountCents !== 1500) throw Error('different_cnpj_price_invalid');
    const existing = await post(null, 'login', {
      email: emailExisting,
      password: passwordExisting,
    });
    if (existing.status !== 200) throw Error('existing_login_failed');
    const existingFree = await post(existing.cookie, 'order', { cnpj });
    if (existingFree.data.amountCents !== 0) throw Error('existing_free_failed');
    const credits = await pool.query('SELECT count(*)::int AS n FROM cfiscal_avulsa_lab.credits');
    if (credits.rows[0].n !== 2) throw Error('unexpected_credit_created');
    console.log(
      'CFISCAL_LOCAL_SMOKE=PASS;startup;invitation;login;settled_credit;free_requery;fiscal_unavailable',
    );
    await cleanup();
    process.exit(0);
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('cmd.exe', ['/c', 'start', '', app.baseUrl], { stdio: 'ignore', timeout: 5000 });
    } catch {
      console.log('Abra no navegador: ' + app.baseUrl);
    }
  }
} catch (e) {
  console.error('CFISCAL_LOCAL_START_FAILED=' + (e?.message ?? 'unknown'));
  await cleanup();
  process.exit(1);
}
