import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash, randomBytes } from 'node:crypto';
import { after, NextResponse } from 'next/server';
import { guestSalesReleased } from '@/lib/cfiscal/guest-gate';
import { database, ledger, settings, validCnpj } from '@/lib/cfiscal/pix';
import {
  createOrder,
  readOrder,
  copyCode,
  decision,
  findExistingOrder,
} from '@/lib/cfiscal/pix-orders';
import { pixImage } from '@/lib/cfiscal/pix-image';
import { rtcReady } from '@/lib/cfiscal/rtc-ready';
import { verifySeller } from '@/lib/cfiscal/seller';
import { maybeInviteGuest } from '@/lib/cfiscal/guest-invite';
import { createClient } from '@/lib/supabase/server';

const cookie = '__Host-cfiscal-guest';
const reply = (status: string, code = 200, extra: object = {}) =>
  NextResponse.json(
    { status, ...extra },
    { status: code, headers: { 'Cache-Control': 'no-store' } },
  );
const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

export async function POST(req: Request) {
  try {
    if (!guestSalesReleased()) return reply('closed', 403);
    if (
      process.env.VERCEL_ENV !== 'production' ||
      !process.env.CFISCAL_ORIGIN ||
      req.headers.get('origin') !== process.env.CFISCAL_ORIGIN ||
      !req.headers.get('content-type')?.startsWith('application/json')
    )
      return reply('invalid', 403);
    const input = await req.json();
    const config = settings();
    const db = database();
    if (input.action === 'recovery_email') {
      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      const cnpj = typeof input.cnpj === 'string' ? input.cnpj.replace(/[./ -]/g, '') : '';
      if (email.length > 254 || !/^[^\s@*]+@[^\s@]+\.[^\s@]+$/.test(email) || !validCnpj(cnpj))
        return reply('invalid', 400);
      const attempt = await db.rpc('cfiscal_begin_guest_recovery', {
        p_email: email,
        p_cnpj: cnpj,
      });
      if (!attempt.error && attempt.data === true) {
        const auth = await createClient();
        await auth.auth
          .signInWithOtp({
            email,
            options: {
              shouldCreateUser: true,
              emailRedirectTo: config.origin + '/cfiscal/recover-confirm',
            },
          })
          .catch(() => null);
      }
      return reply('recovery_requested');
    }
    if (input.action === 'recover') {
      const cnpj = typeof input.cnpj === 'string' ? input.cnpj.replace(/[./ -]/g, '') : '';
      if (!validCnpj(cnpj)) return reply('invalid', 400);
      const secret = randomBytes(32).toString('base64url');
      const auth = await createClient();
      const verified = await auth.auth.getUser();
      if (verified.error || !verified.data.user?.email_confirmed_at)
        return reply('unavailable', 403);
      const { data, error } = await (auth as unknown as SupabaseClient).rpc(
        'cfiscal_recover_guest_order',
        { p_cnpj: cnpj, p_token_hash: hash(secret) },
      );
      if (error || data !== true) return reply('unavailable', 403);
      const response = reply('recovered');
      response.cookies.set(cookie, secret, {
        secure: true,
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
        maxAge: 86400,
      });
      return response;
    }
    if (input.action === 'start') {
      if (process.env.CFISCAL_PIX_SALES !== 'enabled') return reply('closed', 403);
      if (
        req.headers
          .get('cookie')
          ?.split(';')
          .some((part) => part.trim().startsWith(cookie + '='))
      )
        return reply('resume', 409);
      const first = typeof input.firstName === 'string' ? input.firstName.trim() : '';
      const last = typeof input.lastName === 'string' ? input.lastName.trim() : '';
      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      const cnpj = typeof input.cnpj === 'string' ? input.cnpj.replace(/[./ -]/g, '') : '';
      if (
        !first ||
        first.length > 80 ||
        !last ||
        last.length > 80 ||
        /[\u0000-\u001f\u007f]/.test(first + last) ||
        email.length > 254 ||
        !/^[^\s@*]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !validCnpj(cnpj)
      )
        return reply('invalid', 400);
      const secret = randomBytes(32).toString('base64url');
      const { data: orderId, error } = await db.rpc('cfiscal_reserve_guest_order', {
        p_email: email,
        p_cnpj: cnpj,
        p_collector: config.collector,
        p_token_hash: hash(secret),
        p_first_name: first,
        p_last_name: last,
      });
      if (error) throw Error('reserve');
      if (typeof orderId !== 'string') return reply('unavailable', 409);
      const response = reply('reserved');
      response.cookies.set(cookie, secret, {
        secure: true,
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
        maxAge: 86400,
      });
      return response;
    }
    const raw =
      req.headers
        .get('cookie')
        ?.split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(cookie + '='))
        ?.slice(cookie.length + 1) ?? '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) return reply('unavailable', 403);
    const guest = await db
      .from('cfiscal_guest_orders')
      .select('order_id,provider_attempts,created_at')
      .eq('token_hash', hash(raw))
      .gt('token_expires_at', new Date().toISOString())
      .maybeSingle();
    if (guest.error || !guest.data) return reply('unavailable', 403);
    const found = await db.from(ledger).select('*').eq('id', guest.data.order_id).maybeSingle();
    if (
      found.error ||
      !found.data ||
      found.data.identity_id !== null ||
      found.data.price_cents !== 1000 ||
      found.data.collector !== config.collector
    )
      return reply('unavailable', 403);
    const order = found.data;
    if (order.status === 'settled_unclaimed') {
      if (input.action === 'status' || input.action === 'invite_retry') {
        after(() => maybeInviteGuest(order.id, input.action === 'invite_retry'));
      }
      return reply('settled');
    }
    if (order.status !== 'pending') return reply('unavailable', 409);
    if (input.action === 'verify_email') {
      // Use the reserved mailbox and the existing, rate-limited recovery mechanism.
      // The same response is returned whether delivery succeeds or is limited.
      const attempt = await db.rpc('cfiscal_begin_guest_recovery', {
        p_email: order.email,
        p_cnpj: order.cnpj,
      });
      if (!attempt.error && attempt.data === true) {
        const auth = await createClient();
        await auth.auth
          .signInWithOtp({
            email: order.email,
            options: {
              shouldCreateUser: true,
              emailRedirectTo: config.origin + '/cfiscal/recover-confirm',
            },
          })
          .catch(() => null);
      }
      return reply('verification_requested');
    }
    if (input.action !== 'buy' && input.action !== 'status') return reply('invalid', 400);
    if (
      !order.payment &&
      (!Number.isInteger(guest.data.provider_attempts) || guest.data.provider_attempts !== 0)
    ) {
      // No new order is created on this path, including empty or failed searches.
      const allowed = await db.rpc('cfiscal_guest_provider_attempt', {
        p_order: order.id,
        p_token_hash: hash(raw),
      });
      if (allowed.error || allowed.data !== true) return reply('wait', 429);
      const recovered = await findExistingOrder(order.id, order.price_cents, guest.data.created_at);
      if (!recovered) return reply('review', 409);
      const state = decision(recovered);
      const bound = await db.rpc('cfiscal_guest_bind_recovered', {
        p_order: order.id,
        p_token_hash: hash(raw),
        p_payment: recovered.id,
        p_paid: state === 'paid',
      });
      if (bound.error || bound.data !== true) return reply('unavailable', 409);
      if (state === 'paid') {
        after(() => maybeInviteGuest(order.id, false));
        return reply('settled');
      }
      if (state === 'void') return reply('void', 409);
      const pix = copyCode(recovered);
      return reply(
        'pending',
        200,
        pix
          ? {
              pix,
              qr: pixImage(recovered.transactions.payments?.[0]?.payment_method.qr_code_base64),
            }
          : {},
      );
    }
    if (!order.payment && input.action === 'status') return reply('reserved');
    if (!order.payment && process.env.CFISCAL_PIX_SALES !== 'enabled') return reply('closed', 403);
    if (!order.payment) {
      // A self-declared address is not proof of possession and cannot probe identity state.
      const auth = await createClient();
      const verified = await auth.auth.getUser();
      if (
        verified.error ||
        !verified.data.user?.email_confirmed_at ||
        verified.data.user.email?.toLowerCase() !== order.email.toLowerCase()
      )
        return reply('verify_email', 403);
      const eligible = await db.rpc('cfiscal_guest_delivery_possible', {
        p_order: order.id,
        p_token_hash: hash(raw),
        p_auth_uid: verified.data.user.id,
      });
      // Keep this response generic; never expose identity state.
      if (eligible.error || eligible.data !== true) return reply('not_created', 503);
      if (input.motor !== 'regular' && input.motor !== 'simples') return reply('invalid', 400);
      const choice = await db
        .from('cfiscal_guest_orders')
        .update({ motor: input.motor })
        .eq('order_id', order.id)
        .eq('token_hash', hash(raw));
      if (choice.error) throw Error('motor');
      if (!(await rtcReady(input.motor))) return reply('warming', 503);
    }
    // Seller validation is read-only and must not count as a creation attempt.
    if (!order.payment && (await verifySeller(config.token, config.collector)))
      return reply('not_created', 503);
    const allowed = await db.rpc('cfiscal_guest_provider_attempt', {
      p_order: order.id,
      p_token_hash: hash(raw),
    });
    if (allowed.error || allowed.data !== true) return reply('wait', 429);
    if (!order.payment) {
      const remoteId = await createOrder(order.id, order.email, order.price_cents);
      const bound = await db
        .from(ledger)
        .update({ payment: remoteId })
        .eq('id', order.id)
        .eq('status', 'pending')
        .is('payment', null)
        .select('payment')
        .maybeSingle();
      if (bound.error) throw Error('bind');
      if (!bound.data) {
        const raced = await db.from(ledger).select('payment').eq('id', order.id).maybeSingle();
        if (raced.error || raced.data?.payment !== remoteId) throw Error('bind race');
      }
      order.payment = remoteId;
    }
    const remote = await readOrder(order.payment, order.id, order.price_cents);
    if (decision(remote) === 'void') return reply('void', 409);
    const pix = copyCode(remote);
    return reply(
      'pending',
      200,
      pix
        ? { pix, qr: pixImage(remote.transactions.payments?.[0]?.payment_method.qr_code_base64) }
        : {},
    );
  } catch {
    // Do not log the customer, request, provider payload, or checkout token.
    console.warn('cfiscal.guest.unavailable');
    return reply('unavailable', 503);
  }
}
