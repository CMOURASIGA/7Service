import { createHmac, timingSafeEqual } from 'node:crypto';

export type WebhookCheck = { valid: true; orderId: string } | { valid: false; reason: string };

export function verifyMercadoPagoOrderWebhook(
  rawUrl: string,
  headers: Headers,
  secret: string,
  nowMs = Date.now(),
): WebhookCheck {
  return verifyResource(rawUrl, headers, secret, nowMs, /^ORD[a-z0-9]{10,100}$/i);
}

export function verifyPixWebhook(url: string, headers: Headers, secret: string) {
  return verifyResource(url, headers, secret, Date.now(), /^[1-9][0-9]{0,19}$/);
}

function verifyResource(
  rawUrl: string,
  headers: Headers,
  secret: string,
  nowMs: number,
  format: RegExp,
): WebhookCheck {
  if (!secret) return { valid: false, reason: 'webhook_not_configured' };
  const url = new URL(rawUrl);
  const signature = headers.get('x-signature') || '';
  const requestId = headers.get('x-request-id') || '';
  const orderId = url.searchParams.get('data.id') || '';
  if (
    url.searchParams.getAll('data.id').length !== 1 ||
    !format.test(orderId) ||
    !requestId ||
    !signature
  )
    return { valid: false, reason: 'missing_signature_data' };

  const params = Object.fromEntries(
    signature.split(',').map((part) => {
      const index = part.indexOf('=');
      return index >= 0 ? [part.slice(0, index).trim(), part.slice(index + 1).trim()] : ['', ''];
    }),
  );
  const ts = params.ts || '';
  const v1 = params.v1 || '';
  if (!/^\d{10,16}$/.test(ts) || !/^[a-f0-9]{64}$/i.test(v1))
    return { valid: false, reason: 'invalid_signature_format' };
  const stamp = Number(ts);
  const timeMs = ts.length <= 10 ? stamp * 1000 : stamp;
  if (!Number.isFinite(timeMs) || Math.abs(nowMs - timeMs) > 10 * 60 * 1000)
    return { valid: false, reason: 'signature_expired' };
  const manifest = `id:${orderId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const computed = createHmac('sha256', secret).update(manifest).digest('hex');
  const actual = Buffer.from(v1, 'hex');
  const expected = Buffer.from(computed, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return { valid: false, reason: 'bad_signature' };
  return { valid: true, orderId };
}
