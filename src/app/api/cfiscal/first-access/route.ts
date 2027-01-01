import { claimSettled, currentCustomer, database, ledger } from '@/lib/cfiscal/pix';
import { guestSalesReleased } from '@/lib/cfiscal/guest-gate';
export async function POST(req: Request) {
  if (
    !guestSalesReleased() ||
    process.env.CFISCAL_PIX_SALES !== 'enabled' ||
    req.headers.get('origin') !== process.env.CFISCAL_ORIGIN
  )
    return new Response(null, { status: 403 });
  const user = await currentCustomer();
  if (!user) return new Response(null, { status: 401 });
  const db = database();
  const open = await db
    .from(ledger)
    .select('id,cnpj')
    .eq('email', user.email.toLowerCase())
    .eq('status', 'settled_unclaimed')
    .is('identity_id', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (open.error) return new Response(null, { status: 503 });
  let order = open.data;
  let needsClaim = true;
  if (!order) {
    const paid = await db
      .from(ledger)
      .select('id,cnpj')
      .eq('identity_id', user.id)
      .eq('status', 'paid')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (paid.error) return new Response(null, { status: 503 });
    order = paid.data;
    needsClaim = false;
  }
  if (!order) return new Response(null, { status: 404 });
  const guest = await db
    .from('cfiscal_guest_orders')
    .select('motor')
    .eq('order_id', order.id)
    .maybeSingle();
  if (guest.error || !guest.data || !['regular', 'simples'].includes(guest.data.motor))
    return new Response(null, { status: 404 });
  if (needsClaim && !(await claimSettled(order.id))) return new Response(null, { status: 403 });
  return Response.json(
    { cnpj: order.cnpj, motor: guest.data.motor },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
