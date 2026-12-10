import { describe, expect, it } from 'vitest';
import { runCfiscalArchiveProbe } from './archive-probe';
import type { ArchiveEnvelope } from './drive-archive';

const base = {
  operationId: '019afed0-0000-7000-8000-000000000001',
  owner: 'synthetic-operator',
  secret: 'a'.repeat(64),
  expectedFolderId: '1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6',
  endpoint: 'https://script.google.com/macros/s/test/exec',
};

describe('R4 logical operation', () => {
  for (const fail of ['before', 'after'] as const) {
    it('recovers with the same receipt after a timeout ' + fail + ' writing', async () => {
      const seen: string[] = [];
      const files = new Map<string, string>();
      let first = true;
      async function transport(_url: string, body: string) {
        const p: ArchiveEnvelope = JSON.parse(body).request;
        seen.push(JSON.stringify(p.receipt));
        if (first && fail === 'before') {
          first = false;
          throw new DOMException('test', 'TimeoutError');
        }
        const reply = {
          orderId: p.receipt.orderId,
          folderId: p.expectedFolderId,
          receiptSha256: p.receiptSha256,
        };
        if (p.action === 'lookup' && !files.has(p.receipt.orderId))
          return { ...reply, ok: false, state: 'absent' };
        if (!files.has(p.receipt.orderId)) files.set(p.receipt.orderId, 'synthetic-file-0000001');
        if (first) {
          first = false;
          throw new DOMException('test', 'TimeoutError');
        }
        return { ...reply, ok: true, fileId: files.get(p.receipt.orderId) };
      }
      const run = (action: 'archive' | 'lookup') =>
        runCfiscalArchiveProbe({ ...base, action, transport });
      expect((await run('archive')).status).toBe('ARCHIVE_UNCONFIRMED');
      expect((await run('lookup')).status).toBe(
        fail === 'before' ? 'ARCHIVE_NOT_FOUND' : 'ARCHIVE_RESPONSE_VERIFIED',
      );
      expect((await run('archive')).status).toBe('ARCHIVE_RESPONSE_VERIFIED');
      expect(files.size).toBe(1);
      expect(new Set(seen).size).toBe(1);
    });
  }
  it('keeps independent synthetic identities for different operators', async () => {
    const ids = new Set<string>();
    for (const owner of ['alice', 'bob']) {
      await runCfiscalArchiveProbe({
        ...base,
        owner,
        action: 'lookup',
        transport: async (_url, body) => {
          ids.add(JSON.parse(body).request.receipt.orderId);
          return null;
        },
      });
    }
    expect(ids.size).toBe(2);
  });
});
