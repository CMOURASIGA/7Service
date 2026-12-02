import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyMercadoPagoOrderWebhook } from './order-webhook';

const now = 1_796_236_800_000;
const orderId = 'ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6D';
const requestId = '7db8c21e-7551-4a41-8d89-4c845c144dc9';
const secret = 'synthetic-test-signature-key';
const ts = String(Math.floor(now / 1000));
const payload = `id:${orderId.toLowerCase()};request-id:${requestId};ts:${ts};`;
const signature = createHmac('sha256', secret).update(payload).digest('hex');
const url = 'https://example.com/api/webhooks/mercadopago?data.id=' + orderId;

describe('Mercado Pago Orders | assinatura de webhook', () => {
  it('valida assinatura emitida dentro da janela temporal', () => {
    const headers = new Headers({
      'x-signature': 'ts=' + ts + ',v1=' + signature,
      'x-request-id': requestId,
    });
    expect(verifyMercadoPagoOrderWebhook(url, headers, secret, now)).toEqual({
      valid: true,
      orderId,
    });
  });
  it('recusa assinatura ausente, errada e chave não configurada', () => {
    const headers = new Headers({
      'x-signature': 'ts=' + ts + ',v1=' + 'a'.repeat(64),
      'x-request-id': requestId,
    });
    expect(verifyMercadoPagoOrderWebhook(url, headers, secret, now)).toMatchObject({
      valid: false,
    });
    expect(verifyMercadoPagoOrderWebhook(url, headers, '', now)).toMatchObject({
      valid: false,
      reason: 'webhook_not_configured',
    });
    expect(verifyMercadoPagoOrderWebhook(url, new Headers(), secret, now)).toMatchObject({
      valid: false,
    });
  });
  it('recusa assinatura fora de tempo e troca de pedido', () => {
    const headers = new Headers({
      'x-signature': 'ts=' + ts + ',v1=' + signature,
      'x-request-id': requestId,
    });
    expect(verifyMercadoPagoOrderWebhook(url, headers, secret, now + 700_000)).toMatchObject({
      valid: false,
      reason: 'signature_expired',
    });
    expect(
      verifyMercadoPagoOrderWebhook(
        url.replace(orderId, 'ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6E'),
        headers,
        secret,
        now,
      ),
    ).toMatchObject({
      valid: false,
    });
  });
});
