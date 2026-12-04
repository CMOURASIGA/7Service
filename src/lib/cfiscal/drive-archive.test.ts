import { describe, expect, it, vi } from 'vitest';

import {
  checkCfiscalArchiveReadiness,
  getCfiscalReceiptHash,
  isValidArchiveSignature,
  signCfiscalArchivePayload,
  uploadCfiscalTermsReceipt,
  verifyCfiscalArchiveResponse,
  type ArchiveEnvelope,
  type CfiscalTermsReceipt,
} from './drive-archive';

const secret = 'f'.repeat(64);
const receipt: CfiscalTermsReceipt = {
  orderId: '11111111-2222-4333-8444-555555555555',
  identityId: '77777777-8888-4999-aaaa-bbbbbbbbbbbb',
  termsVersionId: '11111111-aaaa-4333-bbbb-cccccccccccc',
  termsSha256: 'a'.repeat(64),
  contractAccepted: true,
  risksAcknowledged: true,
  acceptedAt: '2026-12-02T14:00:00.000Z',
};
const receiptHash = getCfiscalReceiptHash(receipt);

describe('Diagnóstico de arquivamento sem vazamento de segredos', () => {
  const endpoint = 'https://script.google.com/macros/s/AKfycbyourdeployment/exec';
  it('distingue ausência, segredo fraco e endpoint inválido', () => {
    expect(checkCfiscalArchiveReadiness({ endpoint: null, secret })).toEqual({
      ready: false,
      reason: 'archive_not_configured',
    });
    expect(checkCfiscalArchiveReadiness({ endpoint, secret: '' })).toEqual({
      ready: false,
      reason: 'archive_not_configured',
    });
    expect(checkCfiscalArchiveReadiness({ endpoint, secret: 'short' })).toEqual({
      ready: false,
      reason: 'archive_secret_invalid',
    });
    expect(
      checkCfiscalArchiveReadiness({
        endpoint: 'https://script.google.com.evil.test/macros/s/id/exec',
        secret,
      }),
    ).toEqual({ ready: false, reason: 'archive_endpoint_not_trusted' });
    expect(checkCfiscalArchiveReadiness({ endpoint, secret })).toEqual({ ready: true });
  });
  it('não envia requisições externas quando a configuração falha', async () => {
    const fn = vi.fn();
    await expect(
      uploadCfiscalTermsReceipt({
        receipt,
        expectedHash: receiptHash,
        endpoint,
        secret: 'short',
        fetchFn: fn as unknown as typeof fetch,
      }),
    ).rejects.toThrow('archive_secret_invalid');
    expect(fn).not.toHaveBeenCalled();
  });
  it('não confirma arquivamento com erro HTTP ou hash divergente', async () => {
    const params = { receipt, expectedHash: receiptHash, endpoint, secret };
    await expect(
      uploadCfiscalTermsReceipt({
        ...params,
        fetchFn: vi.fn().mockResolvedValue({ ok: false, status: 503 }) as unknown as typeof fetch,
      }),
    ).rejects.toThrow('archive_http_failed');
    await expect(
      uploadCfiscalTermsReceipt({
        ...params,
        fetchFn: vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            ok: true,
            fileId: '1AbCdEFGHijklmNoPqRsTuVwX',
            receiptSha256: '0'.repeat(64),
          }),
        }) as unknown as typeof fetch,
      }),
    ).rejects.toThrow('archive_unconfirmed');
  });
});

describe('Arquivamento de recibos CFiscal no Google Drive', () => {
  it('assina envelope e impede assinatura alterada', () => {
    const envelope: ArchiveEnvelope = {
      timestamp: '2026-12-02T15:00:00.000Z',
      receipt,
      receiptSha256: receiptHash,
    };
    const signature = signCfiscalArchivePayload(envelope, secret);
    expect(isValidArchiveSignature(envelope, secret, signature)).toBe(true);
    expect(
      isValidArchiveSignature({ ...envelope, receiptSha256: 'b'.repeat(64) }, secret, signature),
    ).toBe(false);
    expect(isValidArchiveSignature(envelope, secret, 'a'.repeat(64))).toBe(false);
  });
  it('recusa URL externa e recibo adulterado antes de enviar', async () => {
    const fn = vi.fn();
    const params = {
      receipt,
      expectedHash: receiptHash,
      secret,
      endpoint: 'https://script.google.com/macros/s/ABC123/exec',
      fetchFn: fn as unknown as typeof fetch,
    };
    await expect(
      uploadCfiscalTermsReceipt({
        ...params,
        endpoint: 'https://example.com/recv',
      }),
    ).rejects.toThrow('archive_endpoint_not_trusted');
    await expect(
      uploadCfiscalTermsReceipt({
        ...params,
        expectedHash: 'b'.repeat(64),
      }),
    ).rejects.toThrow('receipt_hash_mismatch');
    expect(fn).not.toHaveBeenCalled();
  });
  it('somente marca upload confirmado quando o arquivo e hash conferem', async () => {
    expect(() =>
      verifyCfiscalArchiveResponse(
        {
          ok: true,
          fileId: 'fileid01234567890',
          receiptSha256: 'a'.repeat(64),
        },
        receiptHash,
      ),
    ).toThrow('archive_unconfirmed');
    const fn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        fileId: '1AbCdEFGHijklmNoPqRsTuVwX',
        receiptSha256: receiptHash,
      }),
    });
    const result = await uploadCfiscalTermsReceipt({
      receipt,
      expectedHash: receiptHash,
      secret,
      endpoint: 'https://script.google.com/macros/s/AKfycbyourdeployment/exec',
      fetchFn: fn as unknown as typeof fetch,
    });
    expect(result.fileId).toBe('1AbCdEFGHijklmNoPqRsTuVwX');
    const sent = JSON.parse(fn.mock.calls[0][1].body);
    expect(isValidArchiveSignature(sent.payload, secret, sent.signature)).toBe(true);
    expect(fn.mock.calls[0][1].method).toBe('POST');
  });
});


describe('Homologação em pasta segregada - receipt archive probe', () => {
  const expectedFolderId = '1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6';
  const endpoint = 'https://script.google.com/macros/s/AKfycbyourdeployment/exec';
  it('refuses an archive response without confirmed destination folder', async () => {
    const probe = { ...receipt, syntheticProbe: true as const };
    const hash = getCfiscalReceiptHash(probe);
    const fn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        fileId: '1AbCdEFGHijklmNoPqRsTuVwX',
        receiptSha256: hash,
      }),
    });
    await expect(
      uploadCfiscalTermsReceipt({
        receipt: probe,
        expectedHash: hash,
        endpoint,
        secret,
        expectedFolderId,
        fetchFn: fn as unknown as typeof fetch,
      }),
    ).rejects.toThrow('archive_unconfirmed');
  });
  it('accepts a test file only when signed receipt hash and actual folder match', async () => {
    const probe = { ...receipt, syntheticProbe: true as const };
    const hash = getCfiscalReceiptHash(probe);
    const fn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        fileId: '1AbCdEFGHijklmNoPqRsTuVwX',
        receiptSha256: hash,
        folderId: expectedFolderId,
      }),
    });
    const result = await uploadCfiscalTermsReceipt({
      receipt: probe,
      expectedHash: hash,
      endpoint,
      secret,
      expectedFolderId,
      fetchFn: fn as unknown as typeof fetch,
    });
    expect(result.fileId).toBe('1AbCdEFGHijklmNoPqRsTuVwX');
    const signed = JSON.parse(fn.mock.calls[0][1].body);
    expect(signed.payload.expectedFolderId).toBe(expectedFolderId);
    expect(signed.payload.receipt.syntheticProbe).toBe(true);
    expect(isValidArchiveSignature(signed.payload, secret, signed.signature)).toBe(true);
  });
});
