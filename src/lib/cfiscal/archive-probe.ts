import { createHash, randomUUID } from 'node:crypto';
import {
  getCfiscalReceiptHash,
  uploadCfiscalTermsReceipt,
  type CfiscalTermsReceipt,
} from './drive-archive';

/** One synthetic Drive probe. No payment, order, terms acceptance, or
 * entitlement is ever written to the Access database.
 * The Apps Script must confirm the exact isolated test folder.
 */
export async function runCfiscalArchiveProbe(input: {
  endpoint: string;
  secret: string;
  expectedFolderId: string;
  fetchFn?: typeof fetch;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error('archive_probe_invalid_date');
  const receipt: CfiscalTermsReceipt = {
    orderId: randomUUID(),
    identityId: randomUUID(),
    termsVersionId: randomUUID(),
    termsSha256: createHash('sha256')
      .update('CFISCAL_ARCHIVE_PROBE_ONLY_NO_CONTRACT')
      .digest('hex'),
    contractAccepted: true,
    risksAcknowledged: true,
    acceptedAt: now.toISOString(),
    syntheticProbe: true,
  };
  const receiptSha256 = getCfiscalReceiptHash(receipt);
  const result = await uploadCfiscalTermsReceipt({
    receipt,
    expectedHash: receiptSha256,
    endpoint: input.endpoint,
    secret: input.secret,
    expectedFolderId: input.expectedFolderId,
    fetchFn: input.fetchFn,
  });
  return {
    status: 'ARCHIVE_RESPONSE_VERIFIED' as const,
    fileId: result.fileId,
    receiptSha256,
    synthetic: true as const,
    folderEchoMatched: true as const,
    folderIndependentlyVerified: false as const,
    paymentCreated: false as const,
    licenseActivated: false as const,
  };
}
