import { pixImage } from '@/lib/cfiscal/pix-image';
import { createOrder, readOrder, copyCode } from '@/lib/cfiscal/pix-orders';
import { rtcReady } from '@/lib/cfiscal/rtc-ready';
import {
  claimSettled,
  currentCustomer,
  database,
  ledger,
  settings,
  validCnpj,
} from '@/lib/cfiscal/pix';

const reply = (status: string, code = 200, pix?: string, qr?: string) =>
  Response.json({ status, pix, qr }, { status: code, headers: { 'Cache-Control': 'no-store' } });

async function pendingPix(payment: string, reference: string, price: number) {
  const remote = await readOrder(payment, reference, price);
  const pix = copyCode(remote);
  if (!pix) return reply('pending');
  return reply(
    'pending',
    200,
    pix,
    pixImage(remote.transactions.payments?.[0]?.payment_method.qr_code_base64),
  );
}

// Mercado Pago credentials documentation specifies this host for identity only.
async function verifySeller(token: string, collector: string) {
  try {
    const response = await fetch('https://api.mercadolibre.com/users/me', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (response.status === 401 || response.status === 403) return 'seller_auth_denied';
    if (response.status === 429) return 'seller_rate_limited';
    if (response.status >= 500 || response.status === 408) return 'seller_provider_unavailable';
    if (response.status !== 200) return 'seller_response';
    const user = await response.json().catch(() => null);
    const id = user?.id;
    if (
      !(
        (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ||
        (typeof id === 'string' && /^[1-9][0-9]*$/.test(id))
      ) ||
      typeof user?.site_id !== 'string' ||
      !user.site_id
    )
      return 'seller_response';
    if (String(id) !== collector) return 'seller_mismatch_id';
    if (user.site_id !== 'MLB') return 'seller_mismatch_site';
    return null;
  } catch {
    return 'seller_provider_unavailable';
  }
}

export async function POST(req: Request) {
  // Only static stage names may reach logs. Never log request, errors or env values.
  let stage = 'request';
  try {
    const origin = process.env.CFISCAL_ORIGIN;
    if (
      process.env.VERCEL_ENV !== 'production' ||
      !origin ||
      req.headers.get('origin') !== origin ||
      !req.headers.get('content-type')?.startsWith('application/json')
    )
      return reply('invalid', 403);
    const input = await req.json();
    if (input.action === 'wake') {
      stage = 'rtc';
      const ok = await rtcReady(input.motor);
      return Response.json(
        { ready: ok, status: ok ? 'ready' : 'warming' },
        { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    // Read-only entitlement lookup. Never call Orders or provision access here.
    if (input.action === 'area') {
      const customer = await currentCustomer();
      if (!customer) return reply('login', 401);
      if (typeof input.cnpj !== 'string' || !validCnpj(input.cnpj)) return reply('invalid', 400);
      stage = 'ledger_read';
      const { data, error } = await database()
        .from(ledger)
        .select('identity_id,cnpj,status')
        .eq('identity_id', customer.id)
        .eq('cnpj', input.cnpj)
        .eq('status', 'paid')
        .maybeSingle();
      if (error) throw Error('rights');
      if (
        !data ||
        data.identity_id !== customer.id ||
        data.cnpj !== input.cnpj ||
        data.status !== 'paid'
      )
        return reply('restricted', 403);
      return Response.json(
        { status: 'ready', cnpj: data.cnpj },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }
    const email = String(input.email || '')
      .trim()
      .toLowerCase();
    const cnpj = String(input.cnpj || '').replace(/[./ -]/g, '');
    if (
      email.includes('*') ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !validCnpj(cnpj)
    )
      return reply('invalid', 400);
    stage = 'identity';
    const customer = await currentCustomer();
    if (!customer) return reply('login', 401);
    if (customer.email.toLowerCase() !== email) return reply('account', 403);
    stage = 'ledger_read';
    const db = database();
    const existing = await db
      .from(ledger)
      .select('*')
      .eq('identity_id', customer.id)
      .eq('cnpj', cnpj)
      .neq('status', 'void')
      .maybeSingle();
    if (existing.error) throw Error('lookup');
    let order = existing.data;
    if (order?.status === 'paid') return reply('ready');
    if (!order) {
      // Email is taken from the verified session, never from an anonymous request.
      const unclaimed = await db
        .from(ledger)
        .select('*')
        .eq('email', customer.email.toLowerCase())
        .eq('cnpj', cnpj)
        .is('identity_id', null)
        .neq('status', 'void')
        .maybeSingle();
      if (unclaimed.error) throw Error('lookup');
      if (unclaimed.data?.status === 'settled_unclaimed') {
        stage = 'claim';
        if (!(await claimSettled(unclaimed.data.id))) return reply('unavailable', 503);
        return reply('ready');
      }
      // Never create a second order while the verified customer's first order is pending.
      if (unclaimed.data) return reply('pending');
    }
    const mode = process.env.CFISCAL_PIX_SALES;
    if (mode === 'disabled' || mode === 'enabled') {
      console.warn('cfiscal.pix.sales_closed');
      return reply('closed', 403);
    }
    stage = mode ? 'mode_invalid' : 'mode_missing';
    if (mode !== 'pilot') throw Error();
    const identity = process.env.CFISCAL_PILOT_IDENTITY_ID;
    const company = process.env.CFISCAL_PILOT_CNPJ;
    stage = 'pilot_missing';
    if (!identity || !company) throw Error();
    stage = 'pilot_identity_invalid';
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(identity)) throw Error();
    stage = 'pilot_company_invalid';
    if (!validCnpj(company)) throw Error();
    if (customer.id !== identity || cnpj !== company) {
      console.warn('cfiscal.pix.pilot_mismatch');
      return reply('inactive', 403);
    }
    if (order && (order.identity_id !== customer.id || order.email !== email))
      return reply('account', 403);
    stage = 'payment_configuration';
    const { collector, token } = settings();
    const buying = input.action === 'buy' && input.check === false;
    if (buying) {
      stage = 'rtc';
      if (!(await rtcReady(input.motor))) return reply('warming', 503);
    }
    const failure =
      order && order.collector !== collector
        ? 'seller_mismatch_ledger'
        : await verifySeller(token, collector);
    if (failure) {
      console.warn('cfiscal.pix.' + failure);
      return reply(order ? 'unavailable' : 'not_created', 503);
    }
    if (order && (order.status !== 'pending' || order.cnpj !== cnpj)) throw Error('binding');
    if (!buying) {
      if (!order?.payment) return reply('eligible');
      if (input.action !== 'check' || input.check !== true) return reply('pending');
      stage = 'order_read';
      return await pendingPix(order.payment, order.id, order.price_cents);
    }

    stage = 'order';
    if (!order) {
      const created = await db
        .from(ledger)
        .insert({ email, cnpj, collector, identity_id: customer.id, price_cents: 1000 })
        .select('*')
        .single();
      if (created.error) throw Error('reserve');
      order = created.data;
    }
    if (order.identity_id !== customer.id || order.collector !== collector)
      throw Error('collector');
    const remoteId = order.payment ?? (await createOrder(order.id, email, order.price_cents));
    if (!order.payment) {
      const bound = await db
        .from(ledger)
        .update({ payment: remoteId })
        .eq('id', order.id)
        .is('payment', null)
        .eq('status', 'pending')
        .select('id')
        .single();
      if (bound.error) throw Error('bind');
    }
    return await pendingPix(remoteId, order.id, order.price_cents);
  } catch {
    console.warn('cfiscal.pix.' + stage);
    return reply('unavailable', 503);
  }
}
