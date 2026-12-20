/**
 * Plausibility ranges for measured values: a value outside them is flagged, never refused.
 * Used by the Dashr CSV parser and by manual run entry (dialog warnings). Hard limits live in
 * site_metrics.validationMin / validationMax.
 */

// Outlier ranges: values outside these bounds are flagged
export const OUTLIER_RANGES: Record<string, { min: number; max: number; label: string; mph?: true }> = {
  DASH_5YD: { min: 0.8, max: 2.5, label: '5yd split' },
  DASH_10YD: { min: 1.0, max: 4.0, label: '10yd dash' },
  DASH_20YD: { min: 2.0, max: 6.0, label: '20yd dash' },
  DASH_30YD: { min: 3.0, max: 8.0, label: '30yd dash' },
  DASH_40YD: { min: 4.0, max: 10.0, label: '40yd dash' },
  DASH_50YD: { min: 5.0, max: 12.5, label: '50yd dash' },
  DASH_60YD: { min: 6.0, max: 15.0, label: '60yd dash' },
  DASH_10M: { min: 1.0, max: 4.0, label: '10m dash' },
  DASH_20M: { min: 2.0, max: 6.0, label: '20m dash' },
  DASH_30M: { min: 3.0, max: 8.0, label: '30m dash' },
  DASH_40M: { min: 4.0, max: 10.0, label: '40m dash' },
  FLY10_TIME: { min: 0.8, max: 3.0, label: '10yd fly' },
  FLY10_TIME_RI5: { min: 0.8, max: 3.0, label: '10yd fly (5yd run-in)' },
  FLY10_TIME_RI10: { min: 0.8, max: 3.0, label: '10yd fly (10yd run-in)' },
  FLY10_TIME_RI15: { min: 0.8, max: 3.0, label: '10yd fly (15yd run-in)' },
  FLY10_TIME_RI30: { min: 0.8, max: 3.0, label: '10yd fly (30yd run-in)' },
  FLY10M_TIME: { min: 0.8, max: 3.0, label: '10m fly' },
  FLY20_TIME: { min: 1.6, max: 6.0, label: '20yd fly' },
  // 5-0-5 ranges differ by protocol: 5 yd is ~8.6% shorter than 5 m, so yard times run ~9% faster.
  AGILITY_505_M: { min: 1.5, max: 5.0, label: '505 agility (m)' },
  AGILITY_505_M_L: { min: 1.5, max: 5.0, label: '505 agility (m, L)' },
  AGILITY_505_M_R: { min: 1.5, max: 5.0, label: '505 agility (m, R)' },
  AGILITY_505_YD: { min: 1.3, max: 4.6, label: '505 agility (yd)' },
  AGILITY_505_YD_L: { min: 1.3, max: 4.6, label: '505 agility (yd, L)' },
  AGILITY_505_YD_R: { min: 1.3, max: 4.6, label: '505 agility (yd, R)' },
  AGILITY_5105: { min: 3.5, max: 8.0, label: '5-10-5 agility' },
  AGILITY_5105_L: { min: 3.5, max: 8.0, label: '5-10-5 agility (L)' },
  AGILITY_5105_R: { min: 3.5, max: 8.0, label: '5-10-5 agility (R)' },
  RSI: { min: 0.1, max: 4.0, label: 'RSI' },
  TOP_SPEED_MPH: { min: 10, max: 25, label: 'top speed', mph: true },
};

/**
 * Check if a measurement value is an outlier
 */
export function checkOutlier(metric: string, value: number): string | null {
  const range = OUTLIER_RANGES[metric];
  if (!range) return null;
  if (range.mph) {
    if (value < range.min) return `${range.label} ${value} mph is unusually slow (< ${range.min} mph)`;
    if (value > range.max) return `${range.label} ${value} mph is unusually fast (> ${range.max} mph)`;
    return null;
  }
  if (value < range.min) return `${range.label} time ${value}s is unusually fast (< ${range.min}s)`;
  if (value > range.max) return `${range.label} time ${value}s is unusually slow (> ${range.max}s)`;
  return null;
}
