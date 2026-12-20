import { describe, expect, test } from 'bun:test';
import { formatColumnAverage } from './KaraktererPage';

describe('formatColumnAverage (Karakterer Gennemsnit)', () => {
  test('Danish decimal comma, two decimals, half up', () => {
    expect(formatColumnAverage(6.888)).toBe('6,89');
    expect(formatColumnAverage(6.888, 'da')).toBe('6,89');
    expect(formatColumnAverage(7)).toBe('7,00');
    expect(formatColumnAverage(2.675)).toBe('2,68');
    expect(formatColumnAverage(-0.333)).toBe('-0,33');
  });

  test('English keeps a decimal point', () => {
    expect(formatColumnAverage(6.888, 'en')).toBe('6.89');
    expect(formatColumnAverage(10, 'en')).toBe('10.00');
  });
});
