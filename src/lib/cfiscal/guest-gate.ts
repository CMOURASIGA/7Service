// Restricted pilot: the operator must authenticate separately before any purchase.
export function guestSalesReleased(): boolean {
  return (
    process.env.CFISCAL_GUEST_PILOT === 'true' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(
      process.env.CFISCAL_PILOT_IDENTITY_ID ?? '',
    ) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.CFISCAL_GUEST_PILOT_EMAIL ?? '') &&
    /^\d{14}$/.test(process.env.CFISCAL_GUEST_PILOT_CNPJ ?? '')
  );
}
export function pilotGuestMatches(email: string, cnpj: string): boolean {
  return (
    guestSalesReleased() &&
    email === process.env.CFISCAL_GUEST_PILOT_EMAIL &&
    cnpj === process.env.CFISCAL_GUEST_PILOT_CNPJ
  );
}
