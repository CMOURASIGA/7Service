import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  fetchOrder: vi.fn(),
  ownership: vi.fn(),
  paid: vi.fn(),
  classify: vi.fn(),
  createAdmin: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/cfiscal/order-webhook', () => ({
  verifyMercadoPagoOrderWebhook: mocks.verify,
}));
vi.mock('@/lib/cfiscal/mercado-pago-orders', () => ({
  fetchCfiscalOrder: mocks.fetchOrder,
  validateCfiscalOrderOwnership: mocks.ownership,
  validatePaidCfiscalOrder: mocks.paid,
  classifyCfiscalOrderReversal: mocks.classify,
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: mocks.createAdmin,
}));

import { POST } from './route';

const id = 'ORD01JYH1Z1YJN4HZ8J3Q0RB3YP6D';
const purchase = { id: '11111111-2222-4333-8444-555555555555', status: 'APPROVED' };

function request(body: unknown) {
  return new NextRequest(
    'https://7service.example.test/api/webhooks/mercadopago?data.id=' + id,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
}

const notification = {
  id: 'synthetic_event_1',
  action: 'order.updated',
  type: 'order',
  live_mode: false,
  data: { id },
};

describe('CFiscal signed Orders webhook integration contract', () => {
  let upsert: ReturnType<typeof vi.fn>;
  let rpc: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('CFISCAL_CHECKOUT_MODE', 'test');
    vi.stubEnv('MERCADOPAGO_WEBHOOK_SECRET_TEST', 'synthetic-secret');
    vi.stubEnv('MERCADOPAGO_ACCESS_TOKEN_TEST', 'synthetic-access-token');
    vi.stubEnv('CFISCAL_MP_APPLICATION_ID', 'synthetic-app');
    vi.stubEnv('CFISCAL_MP_SELLER_ID_TEST', 'synthetic-seller');
    vi.stubEnv('CFISCAL_CHECKOUT_ENABLED', 'false');
    vi.stubEnv('CFISCAL_ARCHIVE_ENABLED', 'false');
    vi.stubEnv('CFISCAL_LICENSE_ACTIVATION_ENABLED', 'false');

    mocks.verify.mockReturnValue({ valid: true, orderId: id });
    mocks.fetchOrder.mockResolvedValue({ id, status: 'processed' });
    mocks.ownership.mockReturnValue(true);
    mocks.paid.mockReturnValue(true);
    mocks.classify.mockReturnValue(null);
    upsert = vi.fn().mockResolvedValue({ error: null });
    rpc = vi.fn().mockResolvedValue({ data: { result: 'reversed' }, error: null });
    const admin = {
      rpc,
      from: vi.fn((name: string) => {
        if (name === 'cfiscal_checkout_orders') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: purchase, error: null }),
              }),
            }),
          };
        }
        if (name === 'cfiscal_webhook_events') {
          return {
            upsert,
            update: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        }
        throw new Error('Unexpected table ' + name);
      }),
    };
    mocks.createAdmin.mockReturnValue(admin);
  });

  afterEach(() => vi.unstubAllEnvs());

  it('recusa pedidos quando o checkout está inativo sem chamar o provedor', async () => {
    vi.stubEnv('CFISCAL_CHECKOUT_MODE', 'disabled');
    const result = await POST(request(notification));
    expect(result.status).toBe(503);
    expect(mocks.fetchOrder).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejeita HMAC inválido sem consultar pagamento nem banco', async () => {
    mocks.verify.mockReturnValue({ valid: false, reason: 'bad_signature' });
    const result = await POST(request(notification));
    expect(result.status).toBe(401);
    expect(mocks.fetchOrder).not.toHaveBeenCalled();
    expect(mocks.createAdmin).not.toHaveBeenCalled();
  });

  it('não ativa licença sem as três flags comerciais', async () => {
    const result = await POST(request(notification));
    expect(result.status).toBe(503);
    expect((await result.json()).licenseActivated).toBe(false);
    expect(upsert).toHaveBeenCalledOnce();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('recebe evento pendente sem conceder licença', async () => {
    mocks.paid.mockReturnValue(false);
    const result = await POST(request(notification));
    expect(result.status).toBe(200);
    expect((await result.json()).licenseActivated).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('revoga chargeback conciliado somente com a ativação autorizada', async () => {
    mocks.paid.mockReturnValue(false);
    mocks.classify.mockReturnValue('CHARGED_BACK');
    vi.stubEnv('CFISCAL_LICENSE_ACTIVATION_ENABLED', 'true');
    const result = await POST(request(notification));
    expect(result.status).toBe(200);
    expect((await result.json()).reversed).toBe(true);
    expect(rpc).toHaveBeenCalledWith('cfiscal_revoke_order', {
      p_order_id: purchase.id,
      p_mp_order_id: id,
      p_reason: 'CHARGED_BACK',
    });
  });

  it('bloqueia reversão quando a flag de ativação permanece desligada', async () => {
    mocks.paid.mockReturnValue(false);
    mocks.classify.mockReturnValue('CHARGED_BACK');
    const result = await POST(request(notification));
    expect(result.status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('não concede licença se a titularidade da Order divergir', async () => {
    mocks.ownership.mockReturnValue(false);
    const result = await POST(request(notification));
    expect(result.status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});
