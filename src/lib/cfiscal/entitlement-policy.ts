/**
 * Decisão comercial de entitlement, executada somente com dados do servidor.
 * Sem banco pronto, não há autorização. Nunca confiar em localStorage,
 * relógio do navegador ou parâmetros enviados pelo comprador.
 */
export type CfiscalEntitlementRow = {
  status: string;
  starts_at: string;
  ends_at: string;
  order_id: string;
  client_id: string;
};

export function decideCfiscalEntitlement(input: {
  license: CfiscalEntitlementRow | null;
  orderStatus: string | null;
  membershipActive: boolean;
  termsArchived: boolean;
  serverNow: Date;
}): { authorized: boolean; expiresAt: string | null; reason: string } {
  const { license, orderStatus, membershipActive, termsArchived, serverNow } = input;
  if (!Number.isFinite(serverNow.getTime()))
    return { authorized: false, expiresAt: null, reason: 'invalid_server_time' };
  if (!license) return { authorized: false, expiresAt: null, reason: 'not_licensed' };
  if (license.status !== 'ACTIVE' || orderStatus !== 'APPROVED')
    return { authorized: false, expiresAt: null, reason: 'license_inactive' };
  if (!membershipActive || !termsArchived)
    return { authorized: false, expiresAt: null, reason: 'entitlement_requirements_unmet' };
  const starts = new Date(license.starts_at).getTime();
  const ends = new Date(license.ends_at).getTime();
  if (
    !Number.isFinite(starts) ||
    !Number.isFinite(ends) ||
    starts > serverNow.getTime() ||
    ends <= serverNow.getTime() ||
    ends - starts !== 168 * 60 * 60 * 1000
  ) {
    return { authorized: false, expiresAt: null, reason: 'expired_or_invalid_period' };
  }
  return { authorized: true, expiresAt: license.ends_at, reason: 'active' };
}
