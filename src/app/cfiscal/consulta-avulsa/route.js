import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@/lib/supabase/server';
import { openPilot } from '@/lib/cfiscal/piloto/core.mjs';

const cnpj = '00.000.000/0001-91';
const providerId = 'ORD000000000001';
let pilot;

function localOnly(request) {
  return (
    process.env.NODE_ENV === 'development' &&
    !process.env.VERCEL &&
    process.env.CFISCAL_AVULSA_LOCAL === '1' &&
    process.env.NEXT_PUBLIC_SUPABASE_URL === 'http://127.0.0.1:54321' &&
    request.headers.get('host') === '127.0.0.1:3000'
  );
}

function fixture(subject) {
  let order;
  const db = new DatabaseSync(':memory:');
  const api = openPilot({
    enabled: true,
    participant: subject,
    seller: 'fixture',
    application: 'fixture',
    db,
    authenticate: async (identity) => ({ authenticated: true, subject: identity }),
    createOrder: async (fields) => {
      order ??= {
        ...fields,
        id: providerId,
        user_id: 'fixture',
        integration_data: { application_id: 'fixture' },
      };
      return structuredClone(order);
    },
    readOrder: async () => structuredClone(order),
  });
  return {
    api,
    confirm: async () => {
      if (!order) return 'Crie o pedido primeiro.';
      const status = { status: 'processed', status_detail: 'accredited' };
      Object.assign(order, status, {
        total_paid_amount: '15.00',
        transactions: {
          payments: [
            {
              ...status,
              id: 'PAY000000000001',
              amount: '15.00',
              paid_amount: '15.00',
              payment_method: { id: 'pix', type: 'bank_transfer' },
            },
          ],
        },
      });
      const result = await api.reconcile(providerId);
      return result.replayed
        ? 'Evento já conciliado.'
        : 'Liquidação fictícia confirmada. Convite na fila local.';
    },
  };
}

async function handle(request) {
  if (!localOnly(request)) return new Response(null, { status: 404 });
  if (request.method === 'POST' && request.headers.get('origin') !== 'http://127.0.0.1:3000')
    return new Response(null, { status: 403 });
  const client = await createClient();
  const {
    data: { user },
    error,
  } = await client.auth.getUser();
  if (error || !user || user.id !== process.env.CFISCAL_PILOT_SUBJECT)
    return new Response(null, { status: 403 });
  pilot ??= fixture(user.id);
  let message = '';
  if (request.method === 'POST') {
    const action = (await request.formData()).get('action');
    if (action === 'pedido') {
      const result = await pilot.api.purchase(user.id, cnpj);
      message = result.authorized ? 'CNPJ já liberado.' : 'Pedido fictício de R$ 15,00.';
    } else if (action === 'confirmar') message = await pilot.confirm();
    else if (action === 'consultar' || action === 'outro') {
      const result = await pilot.api.consult(user.id, action === 'outro' ? '00000000000272' : cnpj);
      message = result.authorized
        ? 'Consulta autorizada · R$ 0,00.'
        : 'CNPJ sem liquidação · R$ 15,00.';
    } else return new Response(null, { status: 400 });
  }
  return new Response(
    '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Consulta avulsa | Access</title><main><h1>Consulta avulsa</h1><p>Avaliação local · CNPJ fictício ' +
      cnpj +
      '</p><p role="status">' +
      message +
      '</p><form method="post"><button name="action" value="pedido">Criar pedido</button> <button name="action" value="confirmar">Confirmar liquidação fictícia</button> <button name="action" value="consultar">Consultar CNPJ</button> <button name="action" value="outro">Verificar outro CNPJ</button></form></main></html>',
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
      },
    },
  );
}
export const GET = handle;
export const POST = handle;
