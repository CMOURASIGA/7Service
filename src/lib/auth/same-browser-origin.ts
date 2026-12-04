import type { NextRequest } from 'next/server';

/**
 * Browser-origin validation for cookie-authenticated routes.
 * Compare the browser Origin against the HTTP Host actually received by this
 * application instead of request.nextUrl.origin, which can be rewritten by a
 * reverse proxy. Never trust X-Forwarded-Host supplied by an external client.
 */
export function isSameBrowserOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  if (!origin || origin === 'null') return false;
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash)
    return false;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = request.headers.get('host') ?? request.nextUrl.host;
  if (!host || parsed.host.toLowerCase() !== host.toLowerCase()) return false;

  // Production must use HTTPS. Loopback is permitted for local development.
  const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (!isLoopback && parsed.protocol !== 'https:') return false;

  // A trusted edge must normalize the request to the same scheme the browser used.
  // On loopback, HTTP and local HTTPS can be used for isolated tests.
  return isLoopback || parsed.protocol === request.nextUrl.protocol;
}
