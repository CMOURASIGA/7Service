import { describe, expect, it } from 'vitest';

import {
  MAX_LOCAL_NFSE,
  MAX_NFSE_PER_SELECTION,
  excessNfseFiles,
  validateLocalNfse,
} from './local-nfse';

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

  it('NFSE-01: tells the user how many selected XMLs exceed the 20-file batch', () => {
    expect(MAX_NFSE_PER_SELECTION).toBe(20);
    expect(excessNfseFiles(0)).toBe(0);
    expect(excessNfseFiles(20)).toBe(0);
    expect(excessNfseFiles(21)).toBe(1);
    expect(excessNfseFiles(45)).toBe(25);
  });

  it('limits locally imported summaries', () => {
    expect(MAX_LOCAL_NFSE).toBe(150);
    expect(() => validateLocalNfse(Array.from({ length: 151 }, () => row))).toThrow();
  });
});
