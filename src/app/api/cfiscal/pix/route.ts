import { createOrder, readOrder, copyCode } from '@/lib/cfiscal/pix-orders';
import { rtcReady } from '@/lib/cfiscal/rtc-ready';
import { currentCustomer, database, ledger, mercado, settings, validCnpj } from '@/lib/cfiscal/pix';

const reply = (status: string, code = 200, pix?: string) =>
  Response.json({ status, pix }, { status: code, headers: { 'Cache-Control': 'no-store' } });

function pilot(id?: string) {
  return (
    process.env.CFISCAL_PIX_SALES === 'pilot' &&
    !!id &&
    id === process.env.CFISCAL_PILOT_IDENTITY_ID &&
    validCnpj(process.env.CFISCAL_PILOT_CNPJ ?? '')
  );
}

export async function POST(req: Request) {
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
      const ok = await rtcReady(input.motor);
      let sales = false;
      if (ok && process.env.CFISCAL_PIX_SALES === 'pilot') {
        try {
          settings();
          sales = pilot((await currentCustomer())?.id);
        } catch {
          sales = false;
        }
      }
      return Response.json(
        { ready: ok, sales },
        { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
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
    const db = database();
    const customer = await currentCustomer();
    if (!customer) return reply('login', 401);
    if (customer.email.toLowerCase() !== email) return reply('account', 403);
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
    if (!pilot(customer.id) || cnpj !== process.env.CFISCAL_PILOT_CNPJ)
      return reply('inactive', 403);
    if (order && (order.identity_id !== customer.id || order.email !== email))
      return reply('account', 403);
    if (input.action !== 'buy' || input.check !== false)
      return reply(order?.payment ? 'pending' : 'eligible');
    if (!(await rtcReady(input.motor))) return reply('warming', 503);
    const { collector } = settings();
    if (!order) {
      const seller = await mercado('/users/me');
      if (String(seller.id) !== collector || seller.site_id !== 'MLB') throw Error('seller');
      const created = await db
        .from(ledger)
        .insert({ email, cnpj, collector, identity_id: customer.id })
        .select('*')
        .single();
      if (created.error) throw Error('reserve');
      order = created.data;
    }
    if (order.identity_id !== customer.id || order.collector !== collector)
      throw Error('collector');
    const remoteId = order.payment ?? (await createOrder(order.id, email));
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
    const pix = copyCode(await readOrder(remoteId, order.id));
    if (!pix) return reply('pending');
    return reply('pending', 200, pix);
  } catch {
    return reply('inactive', 503);
  }
}
