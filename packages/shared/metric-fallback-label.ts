/**
 * Last-resort metric display name when the caller has no labels map. Unknown codes
 * stay legible (CUSTOM_DEADLIFT_1RM -> "CUSTOM DEADLIFT 1RM").
 */
export function metricFallbackLabel(metric: string): string {
  const displayNames: Record<string, string> = {
    FLY10_TIME: '10-Yard Fly Time',
    VERTICAL_JUMP: 'Vertical Jump',
    DASH_40YD: '40-Yard Dash',
    AGILITY_505_M: '5-0-5 Agility (m)',
    AGILITY_505_YD: '5-0-5 Agility (yd)',
    AGILITY_5105: '5-10-5 Agility',
    T_TEST: 'T-Test Agility',
    TOP_SPEED: 'Top Speed',
    RSI: 'Reactive Strength Index',
  };

  return displayNames[metric] ?? metric.replace(/_/g, ' ');
}
