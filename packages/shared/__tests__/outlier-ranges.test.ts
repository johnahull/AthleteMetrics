import { describe, it, expect } from 'vitest';
import { checkOutlier, OCR_ACCEPT_RANGES, OUTLIER_RANGES } from '../outlier-ranges';

describe('checkOutlier', () => {
  it('accepts ordinary values', () => {
    const ordinary: Array<[string, number]> = [
      ['AGILITY_5105', 4.6], ['AGILITY_5105', 6.4], ['AGILITY_505_UNRESOLVED', 1.9], ['AGILITY_505_UNRESOLVED', 3.6],
      ['T_TEST', 12.5], ['VERTICAL_JUMP', 14], ['DASH_40YD', 6.3], ['RSI', 0.8], ['FLY10_TIME_UNRESOLVED', 1.1],
    ];
    for (const [metric, value] of ordinary) expect(checkOutlier(metric, value), `${metric} ${value}`).toBeNull();
  });

  it('words each unit correctly', () => {
    expect(checkOutlier('AGILITY_5105', 8.5)).toBe('5-10-5 agility time 8.5s is unusually slow (> 8s)');
    expect(checkOutlier('VERTICAL_JUMP', 45)).toBe('vertical jump 45 in is unusually high (> 40 in)');
    expect(checkOutlier('RSI', 4.5)).toBe('RSI 4.5 is unusually high (> 4)');
    expect(checkOutlier('TOP_SPEED', 26)).toBe('top speed 26 mph is unusually fast (> 25 mph)');
  });

  it('never shows the protocol-neutral tokens', () => {
    for (const metric of ['AGILITY_505_UNRESOLVED', 'FLY10_TIME_UNRESOLVED']) {
      expect(checkOutlier(metric, 100)).not.toContain('UNRESOLVED');
    }
  });

  it('OCR accepts every ordinary 5-10-5', () => {
    expect(OCR_ACCEPT_RANGES.AGILITY_5105.max).toBe(OUTLIER_RANGES.AGILITY_5105.max);
  });
});
