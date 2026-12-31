import { describe, it, expect } from 'vitest';
import { initials } from '../initials';
import { urlBase64ToUint8Array } from '../url-base64';
import { getMetricQuadrantLabels } from '../chart-calculations';
import { formatRecordedValue } from '@/lib/metrics';
import { formatCalendarDate, formatEventDateRange } from '../date-utils';

describe('merged small helpers', () => {
  it('takes the first letter of each name', () => {
    expect(initials('ada', 'Lovelace')).toBe('aL');
    expect(initials('', 'Lovelace')).toBe('L');
  });

  it('decodes URL-safe base64 without padding', () => {
    expect(Array.from(urlBase64ToUint8Array('-_8'))).toEqual([251, 255]);
  });

  it('formats one-day and multi-day events', () => {
    const start = new Date(2026, 2, 1);
    expect(formatEventDateRange(start, null)).toBe('Sunday, March 1, 2026');
    expect(formatEventDateRange(start, new Date(2026, 2, 1))).toBe('Sunday, March 1, 2026');
    expect(formatEventDateRange(start, new Date(2026, 2, 3))).toBe('Mar 1 - Mar 3, 2026');
  });
});

describe('formatRecordedValue', () => {
  it('trims stored zeros to the unit minimum and adds the unit', () => {
    expect(formatRecordedValue('28.50', 'in')).toBe('28.5 in');
    expect(formatRecordedValue('99.1', '%')).toBe('99.1%');
    expect(formatRecordedValue('3', null)).toBe('3');
  });

  it('uses the duration format when the metric has one', () => {
    expect(formatRecordedValue('402.500', 's', { unit: 's', displayFormat: 'duration' })).toBe('6:42.5');
  });
});

describe('formatCalendarDate', () => {
  it('shows the stored day, and text that is no date as it is', () => {
    expect(formatCalendarDate('2026-03-01')).toBe('Mar 1, 2026');
    expect(formatCalendarDate('soon')).toBe('soon');
  });
});

describe('getMetricQuadrantLabels', () => {
  const config = (code: string) => ({
    label: { DASH_40YD: '40-Yard Dash', VERTICAL_JUMP: 'Vertical Jump', WEIGHT: 'Body Weight' }[code] ?? code,
    lowerIsBetter: code === 'DASH_40YD',
    metricType: code === 'WEIGHT' ? ('tracking' as const) : undefined,
  });

  it('puts the best corner where both metrics are good', () => {
    const labels = getMetricQuadrantLabels('DASH_40YD', 'VERTICAL_JUMP', config);
    expect(labels.topLeft).toEqual({ label: 'Fast + Explosive', color: 'green' });
    expect(labels.bottomRight).toEqual({ label: 'Needs Speed & Power', color: 'red' });
  });

  it('names a tracking axis High and Low by its display name', () => {
    expect(getMetricQuadrantLabels('WEIGHT', 'VERTICAL_JUMP', config).topRight.label).toBe('High Body Weight, High Vertical');
  });
});
