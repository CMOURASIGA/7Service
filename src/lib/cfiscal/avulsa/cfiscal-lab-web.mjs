import { createServer } from 'node:http';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { URL } from 'node:url';
import { ConsultaAvulsaPostgres } from './consulta-avulsa-postgres.mjs';
import { AccessCustomerLabIdentity } from './access-customer-lab-identity.mjs';
import { runExistingCfiscalEngine } from './cfiscal-existing-engine.mjs';
import { CfiscalLabProvisioner } from './cfiscal-lab-provisioner.mjs';

const deny = (message, status = 403) => Object.assign(Error(message), { status });
const normalize = (v) => String(v ?? '').replace(/\D/g, '');
const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access | CFiscal laboratório</title><style>body{font:16px system-ui;margin:auto;padding:26px;max-width:780px;background:#f3f6fa;color:#172c3e}section{padding:18px;background:white;border:1px solid #cad8e5;border-radius:12px;margin:16px 0}input,button{font:inherit;padding:10px;margin:5px;max-width:95%}button{background:#144d85;border:0;color:white;border-radius:6px;cursor:pointer}h1{font-size:1.5rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}small{color:#53677c}</style></head><body><h1>CFiscal | consulta avulsa</h1><strong>AMBIENTE ISOLADO, DADOS SINTÉTICOS, NENHUM PIX REAL</strong><section><h2>1. Login de cliente Access</h2><input id="email" placeholder="e-mail de teste" type="email" autocomplete="username"><input id="password" placeholder="senha de teste" type="password" autocomplete="current-password"><button onclick="call('login',{email:email.value,password:password.value})">Entrar</button></section><section><h2>2. Solicitar consulta</h2><input id="cnpj" value="00.000.000/0001-91" placeholder="CNPJ"><button onclick="call('order',{cnpj:cnpj.value})">Verificar direito / criar pedido</button><button onclick="call('status',{cnpj:cnpj.value})">Acompanhar confirmação</button><small>R$ 15 apenas na primeira consulta deste CNPJ por cliente. Comprovante não confirma pagamento.</small></section><section><h2>3. Comprovante e acesso</h2><button onclick="call('receipt',{})">Registrar comprovante sintético</button><button onclick="call('invite',{})">Preparar convite local</button><button onclick="call('mailbox',{})">Abrir caixa postal de teste</button><input id="inviteToken" placeholder="token do convite local"><input id="newPassword" type="password" placeholder="Crie sua senha (mínimo 12 caracteres)"><button onclick="call('signup',{email:email.value,inviteToken:inviteToken.value,password:newPassword.value})">Criar conta pelo convite</button><small>Primeiro cadastro sem sessão administrativa. Convite recebido apenas na caixa postal local de homologação.</small></section><section><h2>4. Resultado fiscal</h2><input id="competence" value="2027-03" placeholder="Competência"><label for="sampleId">XML sintético autorizado</label><select id="sampleId"><option value="101">NFS-e 101 Regular, CNPJ 00000000000191</option><option value="102">NFS-e 102 Regular, CNPJ 00000000000191</option><option value="201">NFS-e 201 Simples, CNPJ 00000000000272</option></select><button onclick="call('report',{cnpj:cnpj.value,competence:competence.value,sampleId:sampleId.value})">Executar motor RTC local ou informar pendência</button><button onclick="call('order',{cnpj:cnpj.value})">Reconsultar gratuitamente</button><small>Resultado ilustrativo, sem autenticação de XML real nem apuração tributária integral.</small></section><section><h2>Resultado</h2><pre id="out" aria-live="polite">Entre com uma das contas locais de teste.</pre></section><script>let orderId=null,txid=null;async function call(action,data){try{const r=await fetch('/api/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...data,orderId,txid})});const v=await r.json();if(v.orderId)orderId=v.orderId;if(v.txid)txid=v.txid;document.querySelector('#out').textContent=JSON.stringify({http:r.status,...v},null,2)}catch(e){document.querySelector('#out').textContent=e.message}}</script></body></html>`;

export async function createCfiscalLabWeb({
  pool,
  identity,
  bankApproved = new Set(),
  creditVerifier = null,
  mailbox = [],
  port = 0,
  engineEvaluator = runExistingCfiscalEngine,
  engineCheckouts,
  accessBridge = null,
} = {}) {
  if (
    process.env.CFISCAL_AVULSA_WEB_LAB_ENABLED !== 'true' ||
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL ||
    process.env.VERCEL_ENV
  )
    throw deny('cfiscal_lab_web_disabled', 404);
  if (!pool?.connect || !identity?.resolve) throw Error('dependencias_laboratorio_ausentes');
  const service = new ConsultaAvulsaPostgres({
    pool,
    localOutbox: mailbox,
    resolveAccessIdentity: (s) => (accessBridge ? accessBridge.resolve(s) : identity.resolve(s)),
    verifyIndependentCredit: (r) =>
      creditVerifier ? creditVerifier(r) : bankApproved.has(r.creditId),
  });
  const provisioner = new CfiscalLabProvisioner({ pool, identity, mailbox });
  await provisioner.restore();
  // Somente dados fictícios injetados pelo launcher no processo local.
  let localDemoInvitation = null;
  const setDemoInvitation = (invitation) => {
    if (
      invitation?.email !== 'novo@example.invalid' ||
      invitation?.cnpj !== '00000000000191' ||
      !/^[a-f0-9]{64}$/.test(invitation.token ?? '')
    )
      throw Error('demo_invite_must_be_synthetic');
    localDemoInvitation = invitation;
  };
  const renderHome = () => {
    if (!localDemoInvitation) return html;
    return html
      .replace('id="email" placeholder=', 'id="email" value="novo@example.invalid" placeholder=')
      .replace(
        'id="inviteToken" placeholder=',
        'id="inviteToken" value="' + localDemoInvitation.token + '" placeholder=',
      )
      .replace(
        'Entre com uma das contas locais de teste.',
        'CFISCAL DEMONSTRACAO SINTETICA: crédito fictício de R$ 15 conciliado e convite local preparado. Defina sua senha no campo "Crie sua senha", clique em criar conta, depois informe essa senha no campo de login e entre. Motor fiscal oficial indisponível neste modo.',
      );
  };
  const cookies = new Map(); // laboratory browser sessions only; no admin session accepted.
  const json = (res, status, data, headers = {}) => {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    });
    res.end(JSON.stringify(data));
  };
  const server = createServer(async (req, res) => {
    try {
      const origin = req.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${server.address().port}`)
        throw deny('invalid_origin');
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && pathname === '/') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy':
            "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        });
        res.end(renderHome());
        return;
      }
      if (req.method !== 'POST' || !pathname.startsWith('/api/')) throw deny('not_found', 404);
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 10_000) throw deny('payload_too_large', 413);
      }
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        throw deny('invalid_json', 400);
      }
      const action = pathname.slice(5);
      if (action === 'signup') {
        const created = await (accessBridge ?? provisioner).signup({
          email: body.email,
          inviteToken: body.inviteToken,
          password: body.password,
        });
        json(res, 201, {
          next: created.next,
          role: created.role,
          message: 'Conta local de cliente criada. Entre com sua própria senha.',
        });
        return;
      }
      if (action === 'login') {
        const login = await (accessBridge ?? identity).login({
          email: body.email,
          password: body.password,
        });
        const sid = randomBytes(32).toString('hex');
        cookies.set(sid, login);
        json(
          res,
          200,
          { status: 'logged_in', expiresAt: login.expiresAt },
          { 'set-cookie': `cfiscal_lab_session=${sid}; Path=/; HttpOnly; SameSite=Strict` },
        );
        return;
      }
      const sessionId = (req.headers.cookie || '')
        .split(';')
        .map((x) => x.trim())
        .find((x) => x.startsWith('cfiscal_lab_session='))
        ?.split('=')[1];
      const session = cookies.get(sessionId);
      const who = session ? await (accessBridge ?? identity).resolve(session) : null;
      if (!who) throw deny('access_unauthorized', 401);
      const cnpj = normalize(body.cnpj);
      const ownerSession = session;
      const ownOrder = async () => {
        const r = await pool.query(
          'SELECT id,txid,state,cnpj FROM cfiscal_avulsa_lab.orders WHERE id=$1 AND customer_id=$2',
          [body.orderId, who.customerId],
        );
        if (!r.rows.length) throw deny('pedido_nao_autorizado');
        return r.rows[0];
      };
      if (action === 'order') {
        const o = await service.order({ session: ownerSession, cnpj, requestId: randomUUID() });
        if (o.type === 'reconsulta_gratuita') {
          json(res, 200, {
            status: 'authorized',
            amountCents: 0,
            orderId: o.orderId,
            cnpj: o.cnpj,
            message: 'Reconsulta gratuita. Nenhum Pix gerado.',
          });
          return;
        }
        const pix = await service.pix({
          session: ownerSession,
          orderId: o.id,
          txid: o.txid || 'lab-' + o.id,
        });
        json(res, 200, {
          status: o.state,
          amountCents: 1500,
          orderId: o.id,
          txid: pix.txid,
          message: 'Pix exclusivamente sintético. A confirmação não depende do comprovante.',
        });
        return;
      }
      if (action === 'status') {
        if (!/^\d{14}$/.test(cnpj)) throw deny('cnpj_invalido', 400);
        const right = await pool.query(
          'SELECT order_id FROM cfiscal_avulsa_lab.rights WHERE customer_id=$1 AND cnpj=$2',
          [who.customerId, cnpj],
        );
        if (right.rows.length) {
          json(res, 200, { status: 'authorized', amountCents: 0, orderId: right.rows[0].order_id });
          return;
        }
        const pending = await pool.query(
          "SELECT id,state FROM cfiscal_avulsa_lab.orders WHERE customer_id=$1 AND cnpj=$2 AND state='pending'",
          [who.customerId, cnpj],
        );
        json(res, 200, {
          status: pending.rows.length ? 'pending' : 'not_ordered',
          amountCents: pending.rows.length ? 1500 : null,
          orderId: pending.rows[0]?.id ?? null,
        });
        return;
      }
      if (action === 'receipt') {
        const o = await ownOrder();
        const receipt = await service.receipt({
          session: ownerSession,
          orderId: o.id,
          sha256: createHash('sha256')
            .update('comprovante-sintetico:' + o.id)
            .digest('hex'),
        });
        json(res, 202, receipt);
        return;
      }
      if (action === 'invite') {
        const o = await ownOrder();
        const token = randomBytes(24).toString('hex');
        const invitation = await service.account({
          session: ownerSession,
          cnpj: o.cnpj,
          existingAccount: false,
          inviteToken: token,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        });
        json(res, 200, {
          next: invitation.next,
          message: 'Convite reservado à caixa postal local, nenhuma senha enviada.',
        });
        return;
      }
      if (action === 'mailbox') {
        json(res, 200, {
          messages: mailbox
            .filter((m) => m.email === who.email)
            .map((m) => ({ email: m.email, token: m.token, localOnly: true })),
        });
        return;
      }
      if (action === 'redeem') {
        const r = await service.redeem({ session: ownerSession, inviteToken: body.inviteToken });
        json(res, 200, {
          next: r.next,
          message: 'Convite resgatado em laboratório; cliente já autenticado nesta sessão.',
        });
        return;
      }
      if (action === 'report') {
        // Direito verificado ANTES de qualquer chamada ao motor; nunca aceitar
        // XML, aliquotas ou marcadores de "documentsVerified" fornecidos pelo browser.
        await service.canConsult({ session: ownerSession, cnpj });
        const outcome = await engineEvaluator({
          sampleId: body.sampleId,
          cnpj,
          competence: body.competence,
          checkouts: engineCheckouts,
        });
        if (outcome.status !== 'calculated') {
          json(res, 200, { ...outcome, report: null, calculationConfirmed: false });
          return;
        }
        const summary = JSON.stringify({
          provenance: outcome.provenance,
          motor: outcome.motor,
          pin: outcome.pin,
          sampleId: outcome.sampleId,
          engineItemState: outcome.engineItemState,
          declaredCbsCents: outcome.declaredCbsCents,
          motorCbsCents: outcome.motorCbsCents,
          declaredIbsCents: outcome.declaredIbsCents,
          motorIbsCents: outcome.motorIbsCents,
          differenceCbsCents: outcome.differenceCbsCents,
          differenceIbsCents: outcome.differenceIbsCents,
        });
        const r = await service.report({
          session: ownerSession,
          cnpj,
          reportId: randomUUID(),
          sourceData: {
            cnpj,
            competence: body.competence,
            documentsVerified: true,
            summary,
          },
        });
        json(res, 200, {
          report: r.id,
          status: 'calculated',
          calculationConfirmed: true,
          ...outcome,
          limitations: r.limitations,
        });
        return;
      }
      throw deny('not_found', 404);
    } catch (error) {
      const code =
        error.status ||
        (/unauthorized|autorizado|cnpj_nao_autorizado|relatorio_nao_autorizado/.test(error.message)
          ? 403
          : 400);
      json(res, code, {
        error:
          error.message === 'credenciais_invalidas'
            ? 'credenciais_invalidas'
            : String(error.message || 'erro_laboratorio'),
      });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    server,
    service,
    provisioning: provisioner,
    accessBridge,
    setDemoInvitation,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
export function createDefaultCfiscalLabIdentity() {
  return new AccessCustomerLabIdentity({
    secret: 'synthetic-lab-only-secret-32bytes-20261211',
    users: [
      {
        customerId: 'cliente-sintetico-01',
        accountId: 'conta-cliente-01',
        email: 'cliente@example.invalid',
        password: 'synthetic-password-01',
      },
      {
        customerId: 'cliente-sintetico-02',
        accountId: 'conta-cliente-02',
        email: 'outro@example.invalid',
        password: 'synthetic-password-02',
      },
    ],
  });
}
