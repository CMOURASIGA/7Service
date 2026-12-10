import { createHash } from 'node:crypto';
import { exchangeProbe, type ProbeAction, type CfiscalTermsReceipt } from './drive-archive';
import { sendProbe } from './probe-transport';

export const operationPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function syntheticUuid(operation: string, owner: string, field: string) {
  const bytes = createHash('sha256')
    .update(JSON.stringify(['cfiscal-probe-r4', operation, owner, field]))
    .digest();
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const h = bytes.toString('hex', 0, 16);
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}
export async function runCfiscalArchiveProbe(input: {
  endpoint: string;
  secret: string;
  expectedFolderId: string;
  operationId: string;
  owner: string;
  action: ProbeAction;
  transport?: typeof sendProbe;
}) {
  if (!operationPattern.test(input.operationId)) throw Error('invalid_operation_id');
  const field = (name: string) => syntheticUuid(input.operationId, input.owner, name);
  const receipt: CfiscalTermsReceipt = {
    orderId: field('order'),
    identityId: field('identity'),
    termsVersionId: field('terms'),
    termsSha256: createHash('sha256')
      .update('CFISCAL_ARCHIVE_PROBE_ONLY_NO_CONTRACT')
      .digest('hex'),
    contractAccepted: true,
    risksAcknowledged: true,
    acceptedAt: new Date(
      parseInt(input.operationId.replaceAll('-', '').slice(0, 12), 16),
    ).toISOString(),
    syntheticProbe: true,
  };
  return exchangeProbe({ ...input, receipt, transport: input.transport ?? sendProbe });
}
