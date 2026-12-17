import 'server-only';
export async function rtcReady(motor: unknown) {
  const origin = process.env.CFISCAL_RTC_ORIGIN;
  const token = process.env.CFISCAL_RTC_TOKEN;
  const route =
    motor === 'regular' ? 'regime-geral' : motor === 'simples' ? 'simples-nacional' : null;
  try {
    if (
      process.env.VERCEL_ENV !== 'production' ||
      !route ||
      !origin?.startsWith('https://') ||
      new URL(origin).origin !== origin ||
      origin.includes('cfiscal-preview') ||
      !token
    )
      return false;
    const response = await fetch(origin + '/ready/' + route, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(7000),
    });
    return response.status === 200 && (await response.json())?.ready === true;
  } catch {
    return false;
  }
}
