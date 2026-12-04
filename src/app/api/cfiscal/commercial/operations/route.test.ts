import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock('@/lib/cfiscal/entitlement-server', () => ({
  resolveCfiscalAccess: mocks.resolve,
}));

import { POST } from './route';

function request(value: unknown, contentType = 'application/json') {
  return new NextRequest('https://access.example.test/api/cfiscal/commercial/operations', {
    method: 'POST',
    headers: { 'content-type': contentType, origin: 'https://access.example.test' },
    body: typeof value === 'string' ? value : JSON.stringify(value),
  });
}

describe('CFiscal commercial operations | direct HTTP route tests', () => {
  beforeEach(() => {
    mocks.resolve.mockReset();
  });

  it('CT-AC-001: chamada direta sem sessao recebe 401 e nunca executa operacao', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: false,
      reason: 'unauthorized',
      httpStatus: 401,
      serverNow: '2026-12-03T13:00:00.000Z',
    });
    const response = await POST(request({ operation: 'audit_ibs_total' }));
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ authorized: false, reason: 'unauthorized' });
  });

  it.each(['not_licensed', 'no_valid_entitlement', 'license_inactive'])(
    'CT-AC-002: licencia invalida (%s) recebe 403',
    async (reason) => {
      mocks.resolve.mockResolvedValue({
        authorized: false,
        reason,
        httpStatus: 403,
        serverNow: '2026-12-03T13:00:00.000Z',
      });
      const response = await POST(request({ operation: 'export_audit' }));
      expect(response.status).toBe(403);
      expect((await response.json()).authorized).toBe(false);
    },
  );

  it.each([
    'audit_ibs_total',
    'export_audit',
    'import_nfse_local',
    'export_nfse_local',
    'list_nfse_local',
  ])('CT-AC-003: sessao e licenca validas autorizam %s', async (operation) => {
    mocks.resolve.mockResolvedValue({
      authorized: true,
      expiresAt: '2026-12-10T13:00:00.000Z',
      serverNow: '2026-12-03T13:00:00.000Z',
    });
    const response = await POST(request({ operation }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authorized: true,
      operation,
      expiresAt: '2026-12-10T13:00:00.000Z',
    });
  });

  it('CT-AC-004: recusa payload fiscal enviado indevidamente', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: true,
      expiresAt: '2026-12-10T13:00:00.000Z',
      serverNow: '2026-12-03T13:00:00.000Z',
    });
    const response = await POST(
      request({ operation: 'audit_ibs_total', xml: '<NFSe>privado</NFSe>' }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'operation_not_allowed' });
  });

  it('CT-AC-005: recusa operacao desconhecida, JSON invalido e tipo incorreto', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: true,
      expiresAt: '2026-12-10T13:00:00.000Z',
      serverNow: '2026-12-03T13:00:00.000Z',
    });
    expect((await POST(request({ operation: 'activate_license' }))).status).toBe(400);
    expect((await POST(request('{', 'application/json'))).status).toBe(400);
    expect((await POST(request('operation=audit_ibs_total', 'text/plain'))).status).toBe(415);
  });

  it('CT-AC-009a: aceita Host de loopback quando nextUrl foi normalizada pelo proxy', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: true,
      expiresAt: '2026-12-10T13:00:00.000Z',
      serverNow: '2026-12-03T13:00:00.000Z',
    });
    const response = await POST(
      new NextRequest('https://localhost:58436/api/cfiscal/commercial/operations', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://127.0.0.1:58436',
          host: '127.0.0.1:58436',
        },
        body: JSON.stringify({ operation: 'list_nfse_local' }),
      }),
    );
    expect(response.status).toBe(200);
  });

  it('CT-AC-009b: recusa POST sem Origin mesmo com autorização de licença', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: true,
      expiresAt: '2026-12-10T13:00:00.000Z',
      serverNow: '2026-12-03T13:00:00.000Z',
    });
    const response = await POST(
      new NextRequest('https://access.example.test/api/cfiscal/commercial/operations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operation: 'list_nfse_local' }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it('CT-AC-009: recusa origin externo mesmo com licenca valida', async () => {
    mocks.resolve.mockResolvedValue({
      authorized: true,
      expiresAt: '2026-12-10T13:00:00.000Z',
      serverNow: '2026-12-03T13:00:00.000Z',
    });
    const response = await POST(
      new NextRequest('https://access.example.test/api/cfiscal/commercial/operations', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://attacker.test' },
        body: JSON.stringify({ operation: 'audit_ibs_total' }),
      }),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'invalid_origin' });
  });

  it('CT-AC-006: consulta sempre entitlement, inclusive no segundo acesso', async () => {
    mocks.resolve
      .mockResolvedValueOnce({
        authorized: true,
        expiresAt: '2026-12-10T13:00:00.000Z',
        serverNow: '2026-12-03T13:00:00.000Z',
      })
      .mockResolvedValueOnce({
        authorized: false,
        reason: 'no_valid_entitlement',
        httpStatus: 403,
        serverNow: '2026-12-03T13:01:00.000Z',
      });
    expect((await POST(request({ operation: 'audit_ibs_total' }))).status).toBe(200);
    expect((await POST(request({ operation: 'export_audit' }))).status).toBe(403);
    expect(mocks.resolve).toHaveBeenCalledTimes(2);
  });
});
