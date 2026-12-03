export const CFISCAL_COMMERCIAL_OPERATIONS = [
  'audit_ibs_total',
  'export_audit',
  'import_nfse_local',
  'export_nfse_local',
  'list_nfse_local',
] as const;

export type CfiscalCommercialOperation = (typeof CFISCAL_COMMERCIAL_OPERATIONS)[number];

/** Never accept fiscal payloads on this endpoint. They must remain in the browser. */
export function parseCfiscalOperation(input: unknown): CfiscalCommercialOperation | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== 'operation') return null;
  const operation = (input as Record<string, unknown>).operation;
  return typeof operation === 'string' &&
    CFISCAL_COMMERCIAL_OPERATIONS.some((allowed) => allowed === operation)
    ? (operation as CfiscalCommercialOperation)
    : null;
}
