import { NextResponse, type NextRequest } from 'next/server';
import { guestSalesReleased } from '@/lib/cfiscal/guest-gate';
import { createClient } from '@/lib/supabase/server';

// Fixed destination: the proof establishes a session, never a license.
export async function GET(request: NextRequest) {
  let destination: URL;
  try {
    const origin = process.env.CFISCAL_ORIGIN;
    if (!origin?.startsWith('https://') || new URL(origin).origin !== origin) throw Error('origin');
    destination = new URL('/cfiscal/cadastro', origin);
  } catch {
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!guestSalesReleased() || process.env.CFISCAL_PIX_SALES !== 'enabled')
    return NextResponse.redirect(destination);
  const code = request.nextUrl.searchParams.get('code');
  if (!code) {
    destination.searchParams.set('recuperacao', 'erro');
    return NextResponse.redirect(destination);
  }
  const auth = await createClient();
  const { error } = await auth.auth.exchangeCodeForSession(code);
  if (error) destination.searchParams.set('recuperacao', 'erro');
  else destination.searchParams.set('recuperacao', 'confirmada');
  return NextResponse.redirect(destination);
}
