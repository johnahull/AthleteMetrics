import { describe, it, expect } from 'vitest';
import { calculateRegression } from '../ScatterPlotChart';

const points = (pairs: Array<[number, number]>) =>
  pairs.map(([x, y]) => ({ x, y })) as Parameters<typeof calculateRegression>[0];

describe('calculateRegression', () => {
  it('returns null with fewer than two usable points', () => {
    expect(calculateRegression(points([]))).toBeNull();
    expect(calculateRegression(points([[1, 2]]))).toBeNull();
    expect(calculateRegression(points([[1, 2], [NaN, 3], [4, Infinity]]))).toBeNull();
  });

  it('fits slope and intercept', () => {
    const result = calculateRegression(points([[1, 4], [2, 3], [3, 2], [4, 1]]));
    expect(result!.slope).toBeCloseTo(-1, 5);
    expect(result!.intercept).toBeCloseTo(5, 5);
  });

  it('ignores invalid points', () => {
    const result = calculateRegression(points([[1, 1], [2, 2], [NaN, 100]]));
    expect(result!.slope).toBeCloseTo(1, 5);
    expect(result!.intercept).toBeCloseTo(0, 5);
  });

  it('returns null when every x is the same', () => {
    expect(calculateRegression(points([[2, 1], [2, 5]]))).toBeNull();
  });
});
