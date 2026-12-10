// Node HTTPS exposes the TLS handshake separately from Google's processing time.
import { request } from 'node:https';
import type { TLSSocket } from 'node:tls';

export type ProbePhase = 'connection' | 'headers' | 'redirect' | 'json';
type Hop = { status: number; location?: string; body: string };

export async function sendProbe(endpoint: string, envelope: string, operationId: string) {
  const signal = AbortSignal.timeout(45000);
  let phase: ProbePhase = 'connection';
  const start = performance.now();
  const timings: Record<string, number> = {};
  let outcome = 'transport_failure';
  function hop(url: string, body?: string): Promise<Hop> {
    const prefix = body === undefined ? 'redirect' : 'post';
    const began = performance.now();
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method: body === undefined ? 'GET' : 'POST',
          signal,
          headers: body === undefined ? {} : { 'Content-Type': 'text/plain;charset=utf-8' },
        },
        (res) => {
          timings[prefix + 'HeadersMs'] = Math.round(performance.now() - began);
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('error', reject);
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > 32768) res.destroy(new Error('archive_response_too_large'));
            else chunks.push(chunk);
          });
          phase = 'json';
          res.on('end', () => {
            timings[prefix + 'ReadMs'] =
              Math.round(performance.now() - began) - timings[prefix + 'HeadersMs'];
            resolve({
              status: res.statusCode ?? 0,
              location: res.headers.location,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('socket', (socket: TLSSocket) => {
        if (!socket.connecting) {
          timings[prefix + 'ConnectMs'] = 0;
          phase = 'headers';
        } else
          socket.once('secureConnect', () => {
            timings[prefix + 'ConnectMs'] = Math.round(performance.now() - began);
            phase = 'headers';
          });
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  try {
    let reply = await hop(endpoint, envelope);
    if ([302, 303].includes(reply.status) && reply.location) {
      phase = 'redirect';
      const dest = new URL(reply.location);
      if (dest.origin !== 'https://script.googleusercontent.com' || dest.username || dest.password)
        throw Error('archive_redirect_denied');
      reply = await hop(dest.href);
    }
    if (reply.status !== 200) throw Error('archive_http_failed');
    const parseStart = performance.now();
    const json: unknown = JSON.parse(reply.body);
    timings.parseMs = Math.round(performance.now() - parseStart);
    outcome = 'response_received';
    return json;
  } finally {
    console.info('cfiscal_archive_transport', {
      operationId,
      phase,
      outcome: signal.aborted ? 'timeout' : outcome,
      ...timings,
      totalMs: Math.round(performance.now() - start),
    });
  }
}
