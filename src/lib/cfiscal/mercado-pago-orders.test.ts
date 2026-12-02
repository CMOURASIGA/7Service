import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import {
  buildCfiscalOrder,
  classifyCfiscalOrderReversal,
  createCfiscalOrder,
  fetchCfiscalOrder,
  validateCfiscalOrderOwnership,
  validatePaidCfiscalOrder,
} from './mercado-pago-orders';

const input = {
  orderId: '11111111-2222-4333-8444-555555555555',
  payerEmail: 'exemplo@teste.com.br',
  successUrl: 'https://cfiscal-preview.vercel.app/pagamento/sucesso',
  pendingUrl: 'https://cfiscal-preview.vercel.app/pagamento/pendente',
  failureUrl: 'https://cfiscal-preview.vercel.app/pagamento/falha',
};
const id = 'ORDTST01KS5AJ6HTK2HRQ3XJ3C2JCKP9';

describe('CFiscal Orders API', () => {
  it('cria ordem de R$100 com checkout manual e URLs HTTPS', () => {
    const body = buildCfiscalOrder(input);
    expect(body).toMatchObject({
      type: 'online',
      processing_mode: 'manual',
      total_amount: '100.00',
      external_reference: input.orderId,
      items: [{ unit_price: '100.00', quantity: 1 }],
    });
    expect(() => buildCfiscalOrder({ ...input, successUrl: 'http://inseguro.test' })).toThrow();
  });
  it('envia pedido pelo servidor com idempotencia e valida o checkout_url', async () => {
    const fn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id,
        external_reference: input.orderId,
        total_amount: '100.00',
        checkout_url: 'https://www.mercadopago.com.br/checkout/v1/redirect?order_id=' + id,
      }),
    });
    const response = await createCfiscalOrder(input, {
      accessToken: 'SOMENTE-TESTE',
      fetchFn: fn as unknown as typeof fetch,
    });
    expect(response.id).toBe(id);
    expect(fn.mock.calls[0][0]).toBe('https://api.mercadopago.com/v1/orders');
    expect(fn.mock.calls[0][1].headers['X-Idempotency-Key']).toBe(input.orderId);
    expect(fn.mock.calls[0][1].headers.Authorization).toBe('Bearer SOMENTE-TESTE');
  });
  it('classifica chargeback e reembolsos consultados na Orders API', () => {
    const base = {
      id,
      external_reference: input.orderId,
      total_amount: '100.00',
      currency: 'BRL',
    };
    expect(
      classifyCfiscalOrderReversal({
        ...base,
        status: 'charged_back',
        status_detail: 'in_process',
      }),
    ).toBe('CHARGED_BACK');
    expect(
      classifyCfiscalOrderReversal({ ...base, status: 'charged_back', status_detail: 'settled' }),
    ).toBe('CHARGED_BACK');
    expect(
      classifyCfiscalOrderReversal({ ...base, status: 'refunded', status_detail: 'refunded' }),
    ).toBe('REFUNDED');
    expect(
      classifyCfiscalOrderReversal({
        ...base,
        status: 'processed',
        status_detail: 'partially_refunded',
      }),
    ).toBe('REFUNDED');
    expect(
      classifyCfiscalOrderReversal({ ...base, status: 'canceled', status_detail: 'expired' }),
    ).toBe('CANCELLED');
    expect(
      classifyCfiscalOrderReversal({ ...base, status: 'processed', status_detail: 'accredited' }),
    ).toBeNull();
    expect(classifyCfiscalOrderReversal({ ...base, status: 'created' })).toBeNull();
  });

  it('consulta ordem mas jamais aceita pagamento apenas pelo webhook', async () => {
    const order = {
      id,
      status: 'processed',
      status_detail: 'accredited',
      total_amount: '100.00',
      total_paid_amount: '100.00',
      currency: 'BRL',
      external_reference: input.orderId,
      integration_data: { application_id: '2007781784136733' },
      user_id: '3898260684',
      live_mode: false,
      transactions: { payments: [{ status: 'processed', status_detail: 'accredited' }] },
    };
    const fn = vi.fn().mockResolvedValue({ ok: true, json: async () => order });
    expect(
      await fetchCfiscalOrder(id, { accessToken: 'TEST', fetchFn: fn as unknown as typeof fetch }),
    ).toEqual(order);
    const expected = {
      orderId: input.orderId,
      applicationId: '2007781784136733',
      sellerUserId: '3898260684',
    };
    expect(validatePaidCfiscalOrder(order, expected)).toBe(true);
    expect(validatePaidCfiscalOrder({ ...order, total_paid_amount: '0.00' }, expected)).toBe(false);
    expect(
      validatePaidCfiscalOrder({ ...order, status_detail: 'partially_refunded' }, expected),
    ).toBe(false);
    expect(
      validateCfiscalOrderOwnership(
        { ...order, status: 'refunded', status_detail: 'refunded' },
        expected,
      ),
    ).toBe(true);
    expect(
      validatePaidCfiscalOrder(
        { ...order, status: 'refunded', status_detail: 'refunded' },
        expected,
      ),
    ).toBe(false);
    expect(
      validatePaidCfiscalOrder(
        { ...order, transactions: { payments: [{ status: 'processing' }] } },
        expected,
      ),
    ).toBe(false);
    expect(
      validatePaidCfiscalOrder({ ...order, external_reference: 'outra-compra' }, expected),
    ).toBe(false);
    expect(validatePaidCfiscalOrder({ ...order, status: 'created' }, expected)).toBe(false);
    expect(validatePaidCfiscalOrder({ ...order, live_mode: true }, expected)).toBe(false);
    expect(validatePaidCfiscalOrder(order, { ...expected, sellerUserId: 'outra-conta' })).toBe(
      false,
    );
  });
});
