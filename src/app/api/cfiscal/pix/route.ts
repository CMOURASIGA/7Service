import { rtcReady } from '@/lib/cfiscal/rtc-ready';
import {
  findIdentity,
  currentCustomer,
  database,
  ledger,
  mercado,
  settings,
  validCnpj,
} from '@/lib/cfiscal/pix';

const reply = (status: string, code = 200, pix?: string) =>
  Response.json({ status, pix }, { status: code, headers: { 'Cache-Control': 'no-store' } });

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
      if (ok && process.env.CFISCAL_PIX_SALES === 'enabled') {
        try {
          settings();
          sales = true;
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
    if (customer) {
      if (customer.email.toLowerCase() !== email) return reply('account', 403);
      const right = await db
        .from(ledger)
        .select('id')
        .eq('identity_id', customer.id)
        .eq('cnpj', cnpj)
        .eq('status', 'paid')
        .maybeSingle();
      if (right.error) throw Error('rights');
      if (right.data) return reply('ready');
    }
    const existing = await db
      .from(ledger)
      .select('*')
      .eq('email', email)
      .eq('cnpj', cnpj)
      .neq('status', 'void')
      .maybeSingle();
    if (existing.error) throw Error('lookup');
    let order = existing.data;
    if (order?.status === 'paid') return reply('login');
    if (input.action !== 'buy' || input.check !== false) return reply('pending');
    if (process.env.CFISCAL_PIX_SALES !== 'enabled') return reply('inactive', 503);
    if (!(await rtcReady(input.motor))) return reply('warming', 503);
    const { collector } = settings();
    if (!order) {
      await findIdentity(db, email);
      const seller = await mercado('/users/me');
      if (String(seller.id) !== collector || seller.site_id !== 'MLB') throw Error('seller');
      const created = await db.from(ledger).insert({ email, cnpj, collector }).select('*').single();
      if (created.error) throw Error('reserve');
      order = created.data;
    }
    if (order.collector !== collector) throw Error('collector');
    const p = order.payment
      ? await mercado('/v1/payments/' + order.payment)
      : await mercado('/v1/payments', order.id, {
          external_reference: order.id,
          transaction_amount: 15,
          payment_method_id: 'pix',
          description: 'CFiscal - consulta por CNPJ',
          payer: { email },
          notification_url: origin + '/api/cfiscal/pix/webhook',
        });
    if (
      !Number.isSafeInteger(p.id) ||
      p.id <= 0 ||
      p.external_reference !== order.id ||
      p.live_mode !== true ||
      p.payment_method_id !== 'pix' ||
      p.transaction_amount !== 15 ||
      p.currency_id !== 'BRL' ||
      String(p.collector_id) !== collector ||
      (order.payment && String(p.id) !== order.payment)
    )
      throw Error('mismatch');
    if (!order.payment) {
      const bound = await db
        .from(ledger)
        .update({ payment: String(p.id) })
        .eq('id', order.id)
        .is('payment', null)
        .eq('status', 'pending')
        .select('id')
        .single();
      if (bound.error) throw Error('bind');
    }
    const pix = p.point_of_interaction?.transaction_data?.qr_code;
    if (p.status !== 'pending' || typeof pix !== 'string') return reply('pending');
    return reply('pending', 200, pix);
  } catch {
    return reply('inactive', 503);
  }
}
