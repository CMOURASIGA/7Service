import { z } from 'zod';
import { mercado, settings } from './pix';

const amount = z.string().regex(/^(?:10|15)(?:\.0{1,2})?$/);
const validPrice = (value: unknown): value is 1000 | 1500 => value === 1000 || value === 1500;
const matches = (value: unknown, cents: number) =>
  amount.safeParse(value).success && Number(value) * 100 === cents;
const account = z.union([z.string(), z.number().int()]).transform(String);
const id = z.string().regex(/^ORD(?!TST)[A-Z0-9]{10,100}$/);
const payment = z.object({
  id: z.string().regex(/^PAY[A-Z0-9]+$/),
  amount,
  paid_amount: z.string().optional(),
  status: z.string(),
  status_detail: z.string().optional(),
  payment_method: z.object({
    id: z.literal('pix'),
    type: z.literal('bank_transfer'),
    qr_code: z.string().optional(),
    qr_code_base64: z.unknown().optional(),
  }),
  refunded_amount: z.string().optional(),
});
const schema = z.object({
  id,
  type: z.literal('online'),
  processing_mode: z.literal('automatic'),
  country_code: z.literal('BRA'),
  external_reference: z.string().uuid(),
  total_amount: amount,
  total_paid_amount: z.string().optional(),
  currency: z.literal('BRL').optional(),
  currency_id: z.literal('BRL').optional(),
  live_mode: z.literal(true).optional(),
  user_id: account,
  integration_data: z.object({ application_id: account }),
  status: z.string(),
  status_detail: z.string().optional(),
  transactions: z.object({
    payments: z.array(payment).max(1).optional(),
    refunds: z.array(z.unknown()).optional(),
  }),
});
export type Order = z.infer<typeof schema>;
export async function createOrder(reference: string, email: string, price: number) {
  if (!validPrice(price)) throw Error('price');
  const value = (price / 100).toFixed(2);
  const created = await mercado('/v1/orders', reference, {
    type: 'online',
    processing_mode: 'automatic',
    external_reference: reference,
    total_amount: value,
    payer: { email },
    transactions: {
      payments: [{ amount: value, payment_method: { id: 'pix', type: 'bank_transfer' } }],
    },
  });
  if (created.external_reference !== reference || !matches(created.total_amount, price))
    throw Error('creation');
  return id.parse(created.id);
}
export async function readOrder(orderId: string, reference: string, price: number) {
  if (!validPrice(price)) throw Error('price');
  const o = schema.parse(await mercado('/v1/orders/' + id.parse(orderId)));
  const config = settings();
  if (
    !matches(o.total_amount, price) ||
    (o.transactions.payments?.some((payment) => !matches(payment.amount, price)) ?? false) ||
    o.id !== orderId ||
    o.external_reference !== reference ||
    o.user_id !== config.collector ||
    o.integration_data.application_id !== config.applicationId
  )
    throw Error('order mismatch');
  return o;
}
// A search result is never treated as proof that a new Pix can be created.
// Only a single independently fetched and fully matched order can be recovered.
export async function findExistingOrder(reference: string, price: number, createdAt: string) {
  z.string().uuid().parse(reference);
  if (!validPrice(price)) throw Error('price');
  const start = Date.parse(createdAt);
  const now = Date.now();
  if (!Number.isFinite(start) || start > now || now - start > 29 * 86400000)
    throw Error('search window');
  const params = new URLSearchParams({
    external_reference: reference,
    begin_date: new Date(Math.max(0, start - 60000)).toISOString(),
    end_date: new Date(now).toISOString(),
    page_size: '100',
  });
  const count = z.union([
    z.number().int().nonnegative(),
    z.string().regex(/^\d+$/).transform(Number),
  ]);
  const pageSchema = z.object({
    data: z.array(z.object({ id, external_reference: z.string() })).max(100),
    paging: z.object({ total: count, total_pages: count, offset: count, limit: count }),
  });
  const ids = new Set<string>();
  let expectedTotal: number | undefined;
  let seen = 0;
  for (let page = 1; page <= 10; page++) {
    params.set('page', String(page));
    const result = pageSchema.parse(await mercado('/v1/orders?' + params.toString()));
    const { total, total_pages: pages, offset, limit } = result.paging;
    if (expectedTotal !== undefined && total !== expectedTotal) throw Error('search changed');
    expectedTotal = total;
    if (limit !== 100 || offset !== (page - 1) * limit || pages !== Math.ceil(total / limit))
      throw Error('search pagination');
    if (result.data.length !== Math.min(limit, Math.max(0, total - offset)))
      throw Error('search incomplete');
    seen += result.data.length;
    for (const order of result.data) {
      if (order.external_reference !== reference || ids.has(order.id))
        throw Error('search mismatch');
      ids.add(order.id);
    }
    if (page >= pages) {
      if (seen !== total || ids.size > 1) throw Error('search ambiguous');
      if (!ids.size) return null;
      const remote = await readOrder([...ids][0], reference, price);
      if (remote.currency !== 'BRL' && remote.currency_id !== 'BRL') throw Error('currency');
      return remote;
    }
  }
  throw Error('search incomplete');
}
export function decision(o: Order) {
  const p = o.transactions.payments?.[0];
  const reversed = [
    'failed',
    'canceled',
    'cancelled',
    'expired',
    'refunded',
    'charged_back',
    'partially_refunded',
  ];
  if (
    [o.status, o.status_detail, p?.status, p?.status_detail].some(
      (s) => s && reversed.includes(s),
    ) ||
    o.transactions.refunds?.length ||
    (p?.refunded_amount !== undefined && !/^0(?:\.0{1,2})?$/.test(p.refunded_amount))
  )
    return 'void';
  if (
    o.status === 'processed' &&
    o.status_detail === 'accredited' &&
    p?.status === 'processed' &&
    p.status_detail === 'accredited' &&
    matches(o.total_paid_amount, Number(o.total_amount) * 100) &&
    matches(p.paid_amount, Number(o.total_amount) * 100)
  )
    return 'paid';
  return 'pending';
}
export function copyCode(o: Order) {
  const p = o.transactions.payments?.[0];
  if (
    decision(o) === 'pending' &&
    o.status === 'action_required' &&
    o.status_detail === 'waiting_transfer' &&
    p?.status === 'action_required' &&
    p.status_detail === 'waiting_transfer'
  )
    return p.payment_method.qr_code;
}
