// Mercado Pago credentials documentation specifies this host for identity only.
export async function verifySeller(token: string, collector: string) {
  try {
    const response = await fetch('https://api.mercadolibre.com/users/me', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (response.status === 401 || response.status === 403) return 'seller_auth_denied';
    if (response.status === 429) return 'seller_rate_limited';
    if (response.status >= 500 || response.status === 408) return 'seller_provider_unavailable';
    if (response.status !== 200) return 'seller_response';
    const user = await response.json().catch(() => null);
    const id = user?.id;
    if (
      !(
        (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ||
        (typeof id === 'string' && /^[1-9][0-9]*$/.test(id))
      ) ||
      typeof user?.site_id !== 'string' ||
      !user.site_id
    )
      return 'seller_response';
    if (String(id) !== collector) return 'seller_mismatch_id';
    if (user.site_id !== 'MLB') return 'seller_mismatch_site';
    return null;
  } catch {
    return 'seller_provider_unavailable';
  }
}
