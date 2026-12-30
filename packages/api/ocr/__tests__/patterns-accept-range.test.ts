import { describe, it, expect } from 'vitest';
import { MEASUREMENT_PATTERNS } from '../patterns/measurement-patterns';
import { OCR_ACCEPT_RANGES } from '@shared/outlier-ranges';

describe('OCR pattern validators', () => {
  it('accepts a 5-10-5 up to the shared limit', () => {
    const { validator } = MEASUREMENT_PATTERNS.AGILITY_5105;
    expect(validator!(OCR_ACCEPT_RANGES.AGILITY_5105.max.toFixed(2))).toBe(true);
    expect(validator!('8.50')).toBe(false);
  });
});
