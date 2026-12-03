import { describe, expect, it } from 'vitest';

import { MAX_LOCAL_NFSE, validateLocalNfse } from './local-nfse';

const row = {
  id: 'a'.repeat(64),
  number: '1',
  cnpj: '12345678000190',
  company: 'Empresa Sintetica',
  competence: '2026-12-01',
  totalIbs: '1.20',
  stateIbs: '0.60',
  municipalIbs: '0.60',
  importedAt: '2026-12-03T00:00:00Z',
};

describe('CFiscal: summaries stay in the browser', () => {
  it('accepts a synthetic NFS-e summary', () => {
    expect(validateLocalNfse([row])).toEqual([row]);
  });

  it('rejects malformed or unknown local storage records', () => {
    expect(() => validateLocalNfse({})).toThrow();
    expect(() => validateLocalNfse([{ ...row, id: 'bad' }])).toThrow();
    expect(() => validateLocalNfse([{ ...row, cnpj: 'bad' }])).toThrow();
    expect(() => validateLocalNfse([null])).toThrow();
  });

  it('limits locally imported summaries', () => {
    expect(MAX_LOCAL_NFSE).toBe(150);
    expect(() => validateLocalNfse(Array.from({ length: 151 }, () => row))).toThrow();
  });
});
