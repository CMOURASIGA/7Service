import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const app = 'http://127.0.0.1:54384';
const auth = 'http://127.0.0.1:54381';
export function validInvitation(raw) {
  const url = new URL(raw);
  const parameters = Array.from(url.searchParams.keys()).sort().join(',');
  if (
    url.origin !== app ||
    url.pathname !== '/auth/confirm' ||
    url.username ||
    url.password ||
    url.hash ||
    parameters !== 'token_hash,type' ||
    url.searchParams.get('type') !== 'invite' ||
    !url.searchParams.get('token_hash')
  )
    throw Error('invalid_local_invitation');
  return url.toString();
}

function traceBrowser(page) {
  const paths = new Set([
    '/login',
    '/entrar',
    '/auth/v1/token',
    '/auth/v1/user',
    '/auth/v1/verify',
    '/auth/confirm',
    '/aceitar-convite',
    '/api/auth/invite-eligibility',
    '/api/auth/internal-access',
    '/api/auth/activate',
    '/api/cfiscal/avulsa/session',
  ]);
  page.on('requestfailed', (request) => {
    const url = new URL(request.url());
    if ([app, auth].includes(url.origin) && paths.has(url.pathname))
      console.log('CFISCAL_LAB_BROWSER_FAILED=' + request.method() + ' ' + url.pathname);
  });
  page.on('pageerror', () => console.log('CFISCAL_LAB_BROWSER_PAGE_ERROR=true'));
  page.on('response', (response) => {
    const url = new URL(response.url());
    if ([app, auth].includes(url.origin) && paths.has(url.pathname))
      console.log(
        'CFISCAL_LAB_BROWSER=' +
          response.request().method() +
          ' ' +
          url.pathname +
          ' ' +
          response.status(),
      );
  });
}

// Each context accepts only this lab's two HTTP origins and owns its own SSR cookies.
async function newContext(browser, { suppressDevReload = false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', (route) => {
    const origin = new URL(route.request().url()).origin;
    return [app, auth].includes(origin) ? route.continue() : route.abort();
  });
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url());
    if (url.origin === 'ws://127.0.0.1:54384' && url.pathname === '/_next/hmr') {
      const server = socket.connectToServer();
      if (suppressDevReload) {
        server.onMessage((frame) => {
          // Next 16 sends reloadPage as JSON text. Binary React debug chunks
          // and all other frames must reach the client unchanged for hydration.
          if (typeof frame === 'string') {
            let message;
            try {
              message = JSON.parse(frame);
            } catch {
              // Forward unknown wire formats unchanged.
            }
            if (message?.type === 'reloadPage') return;
          }
          socket.send(frame);
        });
      }
    } else {
      socket.close();
    }
  });
  return context;
}

// Chromium emits a frame navigation for history changes as well as new documents.
async function observeActivationNavigation(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const main = frameTree.frame.id;
  cdp.on('Page.frameRequestedNavigation', ({ frameId, reason }) => {
    if (frameId !== main) return;
    const kind = ['formSubmissionGet', 'formSubmissionPost', 'reload', 'scriptInitiated'];
    console.log('CFISCAL_LAB_NAV_INTENT=' + (kind.includes(reason) ? reason : 'other'));
  });
  cdp.on('Page.navigatedWithinDocument', ({ frameId }) => {
    if (frameId === main) console.log('CFISCAL_LAB_NAV=same_document');
  });
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (frame.id === main) console.log('CFISCAL_LAB_NAV=document_committed');
  });
  cdp.on('Network.requestWillBeSent', ({ frameId, type, initiator }) => {
    if (frameId !== main || type !== 'Document') return;
    let stack = initiator.stack;
    while (stack) {
      if (stack.callFrames.some((f) => /hot-reloader|webpack-hot-middleware/.test(f.url))) {
        console.log('CFISCAL_LAB_NAV=hmr_initiated_document');
        break;
      }
      stack = stack.parent;
    }
  });
  await page.exposeFunction('reportInviteFormEvent', (event) => {
    if (['submit_prevented', 'submit_uncancelled', 'form_removed'].includes(event))
      console.log('CFISCAL_LAB_FORM=' + event);
  });
  await page.getByRole('button', { name: 'Salvar senha' }).evaluate((button) => {
    const form = button.form;
    window.addEventListener(
      'submit',
      (event) => {
        if (event.target === form)
          void window.reportInviteFormEvent(
            event.defaultPrevented ? 'submit_prevented' : 'submit_uncancelled',
          );
      },
      { once: true },
    );
    const observer = new MutationObserver(() => {
      if (!form.isConnected) {
        observer.disconnect();
        void window.reportInviteFormEvent('form_removed');
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

export async function exerciseCustomer(
  browser,
  owner,
  otherCnpj,
  capturedInvite,
  readIdentityState,
  activationOnly = false,
) {
  const password = randomBytes(28).toString('base64url') + '1aA!';
  const invitation = await newContext(browser, { suppressDevReload: true });
  try {
    const page = await invitation.newPage();
    traceBrowser(page);
    console.log('CFISCAL_LAB_PHASE=activate_customer_invite');
    const landing = await page
      .goto(validInvitation(capturedInvite), { waitUntil: 'domcontentloaded', timeout: 18000 })
      .catch(() => {
        throw Error('fixture_invite_navigation_failed');
      });
    console.log('CFISCAL_LAB_PHASE=invite_navigation_returned');
    if (landing?.status() !== 200)
      throw Error('fixture_invite_landing_' + (landing?.status() ?? 'missing'));
    await page
      .waitForURL(
        (url) => url.origin === app && ['/aceitar-convite', '/login'].includes(url.pathname),
        { timeout: 8000 },
      )
      .catch(() => {
        throw Error('fixture_invite_did_not_reach_portal');
      });
    if (new URL(page.url()).pathname !== '/aceitar-convite')
      throw Error('fixture_invite_rejected_by_access');
    console.log('CFISCAL_LAB_PHASE=invite_portal_reached');
    await page
      .getByText(owner.email, { exact: true })
      .waitFor({ timeout: 15000 })
      .catch(() => {
        throw Error('fixture_invite_expected_identity_not_shown');
      });
    console.log('CFISCAL_LAB_PHASE=invite_identity_confirmed');
    await page.getByLabel('Nova senha', { exact: true }).fill(password);
    await page.getByLabel('Confirmar nova senha').fill(password);
    // No URL query, fragments, tokens, emails, request/response bodies or cookies in diagnostics.
    const activationPath = '/api/auth/activate';
    // Observe a clone of the genuine response in Chromium. CDP's body reader
    // can hang when the app immediately transitions away from the form.
    await page.evaluate((acceptedPath) => {
      const fetchOriginal = window.fetch.bind(window);
      window.__cfiscalLabActivationResult = 'pending';
      window.fetch = async (...args) => {
        const response = await fetchOriginal(...args);
        const url = new URL(response.url);
        const method = args[1]?.method ?? args[0]?.method ?? 'GET';
        if (
          url.origin === window.location.origin &&
          url.pathname === acceptedPath &&
          method === 'POST'
        ) {
          void response
            .clone()
            .json()
            .then(
              (body) => {
                window.__cfiscalLabActivationResult =
                  response.status === 200 && body.activated === true ? 'accepted' : 'rejected';
              },
              () => {
                window.__cfiscalLabActivationResult = 'unreadable';
              },
            );
        }
        return response;
      };
    }, activationPath);
    const isActivation = (request) => {
      const url = new URL(request.url());
      return url.origin === app && url.pathname === activationPath && request.method() === 'POST';
    };
    page.on('request', (request) => {
      if (isActivation(request)) console.log('CFISCAL_LAB_PHASE=activation_post_attempted');
    });
    await observeActivationNavigation(page);
    if (activationOnly) assert.equal(await readIdentityState(owner.email), 'PENDING_INVITE');
    console.log('CFISCAL_LAB_ACTIVATION_IDENTITY_BEFORE=' + (await readIdentityState(owner.email)));
    const [response] = await Promise.all([
      page
        .waitForResponse((result) => isActivation(result.request()), { timeout: 16000 })
        .catch(() => null),
      page.getByRole('button', { name: 'Salvar senha' }).click(),
    ]);
    console.log('CFISCAL_LAB_ACTIVATION_IDENTITY_AFTER=' + (await readIdentityState(owner.email)));
    if (!response) throw Error('fixture_invite_activation_response_not_observed');
    assert.equal(response.status(), 200);
    await page
      .waitForFunction(() => window.__cfiscalLabActivationResult === 'accepted', undefined, {
        timeout: 8000,
      })
      .catch(() => {
        throw Error('fixture_invite_activation_body_unconfirmed');
      });
    await page
      .waitForURL((url) => url.origin === app && url.pathname === '/meus-sistemas', {
        timeout: 8000,
      })
      .catch(() => {
        throw Error('fixture_customer_catalog_not_opened');
      });
    console.log('CFISCAL_LAB_PHASE=invite_activation_confirmed');
  } finally {
    await invitation.close();
  }

  const login = await newContext(browser);
  try {
    const page = await login.newPage();
    traceBrowser(page);
    console.log('CFISCAL_LAB_PHASE=first_customer_login');
    await page.goto(app + '/entrar');
    const session = (method, cnpj) =>
      page.evaluate(
        async ({ method, cnpj }) => {
          const response = await fetch('/api/cfiscal/avulsa/session?cnpj=' + cnpj, {
            method,
            redirect: 'error',
          });
          return { status: response.status, body: await response.json() };
        },
        { method, cnpj },
      );
    if (!activationOnly) assert.equal((await session('GET', owner.cnpj)).status, 401);
    await page.getByLabel('E-mail').fill(owner.email);
    await page.getByLabel('Senha', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.waitForURL(app + '/meus-sistemas**');
    if (activationOnly) return;
    for (const method of ['POST', 'GET', 'GET']) {
      const response = await session(method, owner.cnpj);
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, {
        authorized: true,
        consultation: 'paid',
        amountCents: 0,
        orderId: owner.id,
        role: 'customer',
      });
    }
    for (const cnpj of [otherCnpj, '22222222000191']) {
      const response = await session('GET', cnpj);
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, {
        authorized: true,
        consultation: 'not_paid',
        amountCents: 1500,
      });
    }
  } finally {
    await login.close();
  }
}

// Compile the relevant development routes before any invitation is opened.
export async function prepareActivationRoutes(request, { anonymous = false } = {}) {
  const routes = [
    ['/auth/confirm', 307],
    ['/aceitar-convite', 200],
    // Anonymous preflight must confirm the route refuses unauthenticated access.
    ['/api/auth/invite-eligibility', anonymous ? 401 : 403],
    ['/api/auth/activate', anonymous ? 401 : 405],
    // The recovery test visits the dashboard only after the genuine first login.
    ...(anonymous ? [] : [['/meus-sistemas', 200]]),
  ];
  for (const [path, status] of routes) {
    const response = await request.get(app + path, { maxRedirects: 0, timeout: 60000 });
    const actual = response.status();
    await response.dispose();
    if (actual !== status) throw Error('fixture_activation_route_not_ready_' + actual);
    console.log('CFISCAL_LAB_WARM_ROUTE=GET ' + path + ' ' + actual);
  }
}

// The operator must already exist in this freshly initialized Access database,
// with users.manage assigned through its original RBAC migrations.
export async function inviteCustomers(
  browser,
  pool,
  owners,
  operator,
  readLocalMail,
  readIdentityState,
) {
  assert.match(operator.email, /^fixture-[a-z0-9-]+@example\.invalid$/);
  const context = await newContext(browser);
  try {
    const page = await context.newPage();
    traceBrowser(page);
    console.log('CFISCAL_LAB_PHASE=operator_login_in_browser');
    const loginPage = await page.goto(app + '/login');
    if (loginPage?.status() !== 200) throw Error('fixture_operator_login_page_not_ready');
    // fill waits for editable controls, which are enabled after hydration.
    await page.getByLabel('E-mail', { exact: true }).fill(operator.email);
    await page.getByLabel('Senha', { exact: true }).fill(operator.password);
    console.log('CFISCAL_LAB_PHASE=operator_form_ready');
    const signedIn = page
      .waitForResponse(
        (r) => r.url().startsWith(auth + '/auth/v1/token') && r.request().method() === 'POST',
        { timeout: 12000 },
      )
      .catch(() => {
        throw Error('fixture_operator_browser_token_not_observed');
      });
    // Capture the token handshake separately from any Next redirect.
    const [tokenResult] = await Promise.all([
      signedIn,
      page.locator('button[type=submit]').click(),
    ]);
    if (tokenResult.status() !== 200)
      throw Error('fixture_operator_browser_token_' + tokenResult.status());
    await page
      .waitForURL((url) => url.origin === app && url.pathname !== '/login')
      .catch(() => {
        throw Error('fixture_operator_browser_redirect_missing');
      });
    await prepareActivationRoutes(context.request);
    for (const owner of owners) {
      const paid = await pool.query(
        `select r.order_id from cfiscal_avulsa_lab.rights r
        join cfiscal_avulsa_lab.orders o on r.order_id=o.id
        join cfiscal_avulsa_lab.credits c on c.credit_id=r.credit_id and c.order_id=o.id
        where r.customer_id=$1 and r.cnpj=$2 and o.email=$3 and o.state='paid'
        and o.amount_cents=1500 and c.source=$4`,
        [
          owner.customerId,
          owner.cnpj,
          owner.email,
          process.env.CFISCAL_PIX_EVENTS_LAB === 'true' ? 'psp_sandbox' : 'bank_statement_sandbox',
        ],
      );
      assert.deepEqual(paid.rows, [{ order_id: owner.id }]);
      console.log('CFISCAL_LAB_PHASE=issue_invite_from_access');
      await page.goto(app + '/usuarios');
      const form = page.locator('form').filter({ has: page.locator('input[name=firstName]') });
      await form.locator('[name=firstName]').fill('Cliente');
      await form.locator('[name=lastName]').fill('Sintético');
      await form.locator('[name=email]').fill(owner.email);
      await form.locator('[name=clientId]').selectOption(owner.customerId);
      await form.getByRole('button', { name: 'Cadastrar ou vincular' }).click();
      await form.getByRole('status').waitFor();
      const link = await readLocalMail(owner.email);
      await exerciseCustomer(
        browser,
        owner,
        owners.find((other) => other.id !== owner.id).cnpj,
        link,
        readIdentityState,
      );
    }
    const q = await pool.query(
      'select count(*)::int as orders, sum(amount_cents)::int as cents from cfiscal_avulsa_lab.orders',
    );
    assert.deepEqual(q.rows, [{ orders: 2, cents: 3000 }]);
  } finally {
    await context.close();
  }
}
