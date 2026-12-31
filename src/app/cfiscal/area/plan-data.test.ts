import { describe, expect, it } from 'vitest';
import { decimal, emptyInputs, parsePlan } from './plan-data';

const base = { revenue: '20000', costs: '8000', payroll: '4000', rate: '10' };

describe('Planejar 2027', () => {
  it('reports a partial operational scenario without a regime, tax rate or XML', () => {
    const p = parsePlan('', base, [], '20');
    expect(p.rows).toHaveLength(12);
    expect(p.annual).toEqual({
      revenue: 24_000_000,
      operating: 9_600_000,
      reserve: null,
      result: null,
    });
    expect(p.softest).toBeNull();
  });

  it('uses one combined reservation and calculates the target revenue', () => {
    const p = parsePlan('das', base, [], '20');
    expect(p.rows[0]).toMatchObject({
      operating: 800_000,
      reserve: 200_000,
      result: 600_000,
      targetRevenue: 1_714_286,
      margin: 30,
    });
    expect(p.annual.result).toBe(7_200_000);
  });

  it('uses seasonal overrides, preserves explicit zero and identifies the weakest month', () => {
    const p = parsePlan('hybrid', base, [{}, { revenue: '0', rate: '0' }], '20');
    expect(p.rows[1]).toMatchObject({ revenue: 0, reserve: 0, result: -1_200_000, margin: null });
    expect(p.softest?.month).toBe('Fev');
  });

  it('does not silently count missing payroll or ambiguous numbers as zero', () => {
    expect(decimal('1.000,00', 99999)).toBeNull();
    expect(decimal('10000,42', 99999)).toBe(1_000_042);
    const p = parsePlan(
      'regular',
      { ...emptyInputs, revenue: '10000', rate: '10', costs: '0' },
      [],
      '10',
    );
    expect(p.annual.operating).toBeNull();
    expect(p.annual.reserve).toBe(1_200_000);
  });

  it('does not invent a target when desired margin plus reserve leaves no room for costs', () => {
    const p = parsePlan('regular', { ...base, rate: '40' }, [], '60');
    expect(p.rows[0].targetRevenue).toBeNull();
  });
});

it('accepts unambiguous Brazilian money and rejects malformed or ambiguous input', () => {
  for (const value of ['14532,26', '14.532,26', '14532.26'])
    expect(decimal(value, 100_000_000, true)).toBe(1_453_226);
  expect(decimal('1.234.567', 100_000_000, true)).toBe(123_456_700);
  for (const value of ['1.234', '12.34,56', '1,234.56', '-1', '1.000,000', 'abc'])
    expect(decimal(value, 100_000_000, true)).toBeNull();
  expect(decimal('100', 99.99)).toBeNull();
  expect(decimal('1.000,00', 99.99)).toBeNull();
  const p = parsePlan(
    'das',
    { revenue: '20.000,00', costs: '14.532,26', payroll: '0', rate: '6' },
    [],
    '10',
  );
  expect(p.rows[0]).toMatchObject({
    revenue: 2_000_000,
    operating: 546_774,
    reserve: 120_000,
    result: 426_774,
  });
});
