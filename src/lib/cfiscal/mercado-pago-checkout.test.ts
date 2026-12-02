import { describe, expect, it, vi } from 'vitest';
import { buildCfiscalPreference, createCfiscalCheckoutPreference } from './mercado-pago-checkout';

const input = {
  orderId: '11111111-2222-4333-8444-555555555555',
  notificationUrl: 'https://access.example.com/api/webhooks/mercadopago',
  successUrl: 'https://cfiscal.example.com/pagamento/retorno',
  pendingUrl: 'https://cfiscal.example.com/pagamento/pendente',
  failureUrl: 'https://cfiscal.example.com/pagamento/falha',
};

describe('CFiscal Checkout Pro | segurança e preço', () => {
  it('gera preferência avulsa com preço fixo R$100 e referência interna', () => {
    const body = buildCfiscalPreference(input);
    expect(body.external_reference).toBe(input.orderId);
    expect(body.items[0].unit_price).toBe(100);
    expect(body.items[0].quantity).toBe(1);
    expect(body.items[0].currency_id).toBe('BRL');
    expect(body.notification_url).toBe(input.notificationUrl);
  });
  it('recusa URL http e pedidos sem identidade forte', () => {
    expect(() =>
      buildCfiscalPreference({ ...input, notificationUrl: 'http://example.com' }),
    ).toThrow();
    expect(() => buildCfiscalPreference({ ...input, orderId: 'order-from-browser' })).toThrow();
  });
  it('modo de teste utiliza URL sandbox, jamais o checkout real', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'pref-1',
        init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref=live',
        sandbox_init_point: 'https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref=test',
      }),
    });
    const result = await createCfiscalCheckoutPreference(input, {
      accessToken: 'TEST_TOKEN_DO_NOT_USE',
      mode: 'test',
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(result.checkoutUrl).toContain('sandbox.mercadopago.com.br');
    const args = mockFetch.mock.calls[0];
    expect(args[0]).toBe('https://api.mercadopago.com/checkout/preferences');
    expect(args[1].headers.Authorization).toBe('Bearer TEST_TOKEN_DO_NOT_USE');
    expect(args[1].headers['X-Idempotency-Key']).toBe(input.orderId);
  });
  it('não substitui sandbox ausente pelo link de cobrança real', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'pref-2',
        init_point: 'https://www.mercadopago.com.br/checkout/v1/pay',
      }),
    });
    await expect(
      createCfiscalCheckoutPreference(input, {
        accessToken: 'TEST_TOKEN_DO_NOT_USE',
        mode: 'test',
        fetchFn: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow('não contém preferência');
  });
});
