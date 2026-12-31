import { it, expect } from 'vitest';
import { compare, cents, scenario } from './operation-data';
it('compares declared IBS in cents without replacing missing amounts by zero', () => {
  expect(compare(100, 20, 130)).toBe(10);
  expect(compare(100, 20, 110)).toBe(-10);
  expect(compare(0, 0, 0)).toBe(0);
  expect(compare(null, 20, 20)).toBeNull();
  expect(cents('12,34')).toBe(1234);
  expect(cents('')).toBeNull();
  expect(cents('2.234')).toBeNull();
});
it('separates financial exposure from tax', () => {
  expect(scenario(10000, 7500, 4)).toEqual({
    balance: 2500,
    margin: 25,
    periodBalance: 10000,
    volume: 40000,
  });
  expect(scenario(100, 200, 2).balance).toBe(-100);
});
import { standard2027 } from './operation-data';
const n = {
  date: '2027-03-15',
  base: 20000,
  simpleOption: '1',
  special: '0',
  abroad: false,
  cst: '000',
  classification: '000001',
  nbs: '115025000',
};
it('matches RTC simulated full taxation and rounds components separately', () => {
  expect(standard2027(n, 'regular', true)).toEqual({ state: 10, city: 10, ibs: 20, cbs: 2080 });
  expect(standard2027({ ...n, base: 1000 }, 'regular', true)?.ibs).toBe(0);
  expect(standard2027({ ...n, base: 3000 }, 'regular', true)?.ibs).toBe(4);
  expect(standard2027(n, 'regular', false)).toBeNull();
  expect(standard2027(n, 'simples', true)).toBeNull();
});
it.each([
  { date: '2027-01-01' },
  { date: '2027-02-28' },
  { date: '2028-01-01' },
  { date: '2026-12-31' },
  { date: '2027-02-29' },
  { simpleOption: '2' },
  { simpleOption: '3' },
  { simpleOption: '' },
  { abroad: true },
  { special: '1' },
  { base: null },
  { classification: '200043' },
  { cst: '200' },
  { nbs: '' },
])('blocks %j', (patch) => {
  expect(standard2027({ ...n, ...patch }, 'regular', true)).toBeNull();
});
import { simpleService } from './operation-data';
const full = {
  ...n,
  base: 1000000,
  date: '2027-03-15',
  simpleOption: '3',
  taxRegime: '1',
  collection: '1',
  gross: null,
  state: null,
  city: null,
  ibs: null,
  cbs: null,
};
it('requires final service rates and confirmed full Simples', () => {
  expect(simpleService(full, true, '2,39', '0,03')).toEqual({
    motor: 'simples',
    crt: '1',
    activity: '09',
    base: '10000.00',
    date: '2027-03-15',
    classification: '000001',
    is: '0',
    cbs: '2.39',
    ibs: '0.03',
  });
  expect(simpleService(full, false, '2,39', '0,03')).toBeNull();
  for (const rate of ['', '2.3874', '0.00'])
    expect(simpleService(full, true, rate, '0,03')).toBeNull();
  for (const patch of [
    { collection: '3' },
    { simpleOption: '2' },
    { simpleOption: '1' },
    { taxRegime: '2' },
    { date: '2028-01-01' },
    { base: null },
    { nbs: '' },
  ])
    expect(simpleService({ ...full, ...patch }, true, '2,39', '0,03')).toBeNull();
});
