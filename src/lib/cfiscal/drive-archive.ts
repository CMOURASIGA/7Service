import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export type CfiscalTermsReceipt = {
  orderId: string;
  identityId: string;
  termsVersionId: string;
  termsSha256: string;
  contractAccepted: true;
  risksAcknowledged: true;
  acceptedAt: string;
  syntheticProbe?: true;
};

export type ArchiveEnvelope = {
  timestamp: string;
  receipt: CfiscalTermsReceipt;
  receiptSha256: string;
  expectedFolderId?: string;
  action?: 'archive' | 'lookup';
};

/**
 * Validates archive settings without sending or exposing credentials.
 * A successful result does not prove the destination folder is segregated.
 */
export type ArchiveReadiness =
  | { ready: true }
  | {
      ready: false;
      reason: 'archive_not_configured' | 'archive_endpoint_not_trusted' | 'archive_secret_invalid';
    };

export function checkCfiscalArchiveReadiness(input: {
  endpoint?: string | null;
  secret?: string | null;
}): ArchiveReadiness {
  if (!input.endpoint?.trim() || !input.secret?.trim())
    return { ready: false, reason: 'archive_not_configured' };
  if (input.secret.length < 32) return { ready: false, reason: 'archive_secret_invalid' };
  let endpoint: URL;
  try {
    endpoint = new URL(input.endpoint);
  } catch {
    return { ready: false, reason: 'archive_endpoint_not_trusted' };
  }
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.hostname !== 'script.google.com' ||
    !/^\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/.test(endpoint.pathname) ||
    endpoint.port ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.username ||
    endpoint.password
  )
    return { ready: false, reason: 'archive_endpoint_not_trusted' };
  return { ready: true };
}

export function serializeCfiscalTermsReceipt(receipt: CfiscalTermsReceipt): string {
  return JSON.stringify(receipt);
}

export function getCfiscalReceiptHash(receipt: CfiscalTermsReceipt): string {
  return createHash('sha256').update(serializeCfiscalTermsReceipt(receipt), 'utf8').digest('hex');
}

export function signCfiscalArchivePayload(payload: ArchiveEnvelope, secret: string): string {
  if (secret.length < 32) throw new Error('archive_secret_too_short');
  return createHmac('sha256', secret).update(JSON.stringify(payload), 'utf8').digest('hex');
}

export function verifyCfiscalArchiveResponse(
  result: unknown,
  receiptSha256: string,
  expectedFolderId?: string,
): { fileId: string } {
  if (typeof result !== 'object' || !result) throw new Error('archive_invalid_response');
  const response = result as Record<string, unknown>;
  if (
    response.ok !== true ||
    typeof response.fileId !== 'string' ||
    !/^[a-zA-Z0-9_-]{15,256}$/.test(response.fileId) ||
    response.receiptSha256 !== receiptSha256 ||
    (expectedFolderId !== undefined && response.folderId !== expectedFolderId)
  )
    throw new Error('archive_unconfirmed');
  return { fileId: response.fileId };
}

export async function uploadCfiscalTermsReceipt(input: {
  receipt: CfiscalTermsReceipt;
  expectedHash: string;
  endpoint: string;
  secret: string;
  fetchFn?: typeof fetch;
  expectedFolderId?: string;
}): Promise<{ fileId: string }> {
  if (getCfiscalReceiptHash(input.receipt) !== input.expectedHash) {
    throw new Error('receipt_hash_mismatch');
  }
  const readiness = checkCfiscalArchiveReadiness({
    endpoint: input.endpoint,
    secret: input.secret,
  });
  if (!readiness.ready) throw new Error(readiness.reason);

  // Test probes are bound to a specific isolated folder. The remote Apps Script
  // must echo the actual folderId; legacy responses without it fail closed.
  if (
    input.expectedFolderId !== undefined &&
    !/^[A-Za-z0-9_-]{15,256}$/.test(input.expectedFolderId)
  ) {
    throw new Error('archive_test_folder_invalid');
  }
  const payload: ArchiveEnvelope = {
    ...(input.expectedFolderId ? { expectedFolderId: input.expectedFolderId } : {}),
    timestamp: new Date().toISOString(),
    receipt: input.receipt,
    receiptSha256: input.expectedHash,
  };
  const result = await (input.fetchFn || fetch)(input.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      payload,
      signature: signCfiscalArchivePayload(payload, input.secret),
    }),
    cache: 'no-store',
    redirect: 'follow',
    signal: AbortSignal.timeout(15000),
  });
  if (!result.ok) throw new Error('archive_http_failed');
  const body = await result.json().catch(() => null);
  return verifyCfiscalArchiveResponse(body, input.expectedHash, input.expectedFolderId);
}

/**
 * Comparação segura usada em testes de contrato e validação local, sem expor HMAC.
 */
export function isValidArchiveSignature(
  payload: ArchiveEnvelope,
  secret: string,
  signature: string,
): boolean {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const actual = Buffer.from(signature, 'hex');
  const expected = Buffer.from(signCfiscalArchivePayload(payload, secret), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export type ProbeAction = 'archive' | 'lookup';

export async function exchangeProbe(input: {
  endpoint: string;
  secret: string;
  expectedFolderId: string;
  receipt: CfiscalTermsReceipt;
  action: ProbeAction;
  operationId: string;
  transport: (url: string, envelope: string, id: string) => Promise<unknown>;
}) {
  const ready = checkCfiscalArchiveReadiness(input);
  if (!ready.ready) throw new Error(ready.reason);
  const receiptSha256 = getCfiscalReceiptHash(input.receipt);
  const payload: ArchiveEnvelope = {
    action: input.action,
    timestamp: new Date().toISOString(),
    receipt: input.receipt,
    receiptSha256,
    expectedFolderId: input.expectedFolderId,
  };
  // A v2/v3 receiver will reject this shape before accessing Drive.
  const wire = JSON.stringify({
    request: payload,
    signature: signCfiscalArchivePayload(payload, input.secret),
  });
  const pending = {
    status: 'ARCHIVE_UNCONFIRMED' as const,
    operationId: input.operationId,
    receiptSha256,
  };
  try {
    const reply = await input.transport(input.endpoint, wire, input.operationId);
    if (!reply || typeof reply !== 'object') return pending;
    const r = reply as Record<string, unknown>;
    if (
      r.orderId !== input.receipt.orderId ||
      r.folderId !== input.expectedFolderId ||
      r.receiptSha256 !== receiptSha256
    )
      return pending;
    if (r.ok === false && r.state === 'conflict')
      return { ...pending, status: 'ARCHIVE_CONFLICT' as const };
    if (r.ok === false && r.state === 'absent' && input.action === 'lookup')
      return { ...pending, status: 'ARCHIVE_NOT_FOUND' as const };
    const { fileId } = verifyCfiscalArchiveResponse(r, receiptSha256, input.expectedFolderId);
    return {
      ...pending,
      status: 'ARCHIVE_RESPONSE_VERIFIED' as const,
      fileId,
      synthetic: true,
      folderEchoMatched: true,
      folderIndependentlyVerified: false,
      paymentCreated: false,
      licenseActivated: false,
    };
  } catch {
    return pending;
  }
}
