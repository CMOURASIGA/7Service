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
