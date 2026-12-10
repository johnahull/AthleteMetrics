/**
 * FLY10 run-in variants (AM-FEAT-017). The metric code is authoritative for the
 * run-in distance; a supplied flyInDistance that disagrees is rejected.
 * FLY10M_TIME (meters) has no variants and is never checked.
 */
import { MeasurementValueValidationError } from './measurement-value-validation';

export const FLY10_RUN_IN_YD: Readonly<Record<string, number>> = {
  FLY10_TIME_RI5: 5,
  FLY10_TIME_RI10: 10,
  FLY10_TIME_RI15: 15,
  FLY10_TIME: 20,
  FLY10_TIME_RI30: 30,
};

/**
 * Top speed (TOP_SPEED_MPH) comes from a 10 yd fly with a run-in of at least this many yards: the athlete has built speed
 * for 20 yd or more. Shorter run-ins still include acceleration, so they are average speeds, not top speed.
 */
export const TOP_SPEED_MIN_RUN_IN_YD = 20;

/** The 10 yd fly codes top speed is made from: FLY10_TIME (run-in 20) and FLY10_TIME_RI30. */
export const TOP_SPEED_FLY_CODES: readonly string[] = Object.entries(FLY10_RUN_IN_YD)
  .filter(([, runIn]) => runIn >= TOP_SPEED_MIN_RUN_IN_YD)
  .map(([code]) => code);

/** Run-in distances (yd) a user can pick when a photo import finds a 10-yard fly reading. */
export type FlyRunInYd = 5 | 10 | 15 | 20 | 30;

/** The FLY10 metric code for each run-in distance (inverse of FLY10_RUN_IN_YD). */
export const FLY10_CODE_BY_RUN_IN_YD: Readonly<Record<FlyRunInYd, string>> = {
  5: 'FLY10_TIME_RI5',
  10: 'FLY10_TIME_RI10',
  15: 'FLY10_TIME_RI15',
  20: 'FLY10_TIME',
  30: 'FLY10_TIME_RI30',
};

/**
 * Run-in-neutral token the OCR parser emits for a 10-yard fly reading. The photo route resolves it to one of
 * the five FLY10 codes from the user's choice (options.flyRunIn) and it must never reach storage or a response.
 */
export const OCR_FLY10_NEUTRAL_METRIC = 'FLY10_TIME_UNRESOLVED';

/** A client-supplied flyRunIn: only the five numeric distances count; anything else is undefined (invalid). */
export function parseFlyRunInChoice(v: unknown): FlyRunInYd | undefined {
  return typeof v === 'number' && Object.prototype.hasOwnProperty.call(FLY10_CODE_BY_RUN_IN_YD, v)
    ? (v as FlyRunInYd)
    : undefined;
}

type FlyInValue = number | string | null | undefined;

const isBlank = (v: FlyInValue): v is null | undefined | '' => v === null || v === undefined || v === '';

/** Numeric comparison: exports write '20.000000', and 7.5 must not equal 7. */
const sameDistance = (a: FlyInValue, b: FlyInValue): boolean => {
  if (isBlank(a) || isBlank(b)) return isBlank(a) && isBlank(b);
  return toNumber(a) === toNumber(b);
};

/** Strict numeric parse: '20abc' and '' are NaN, not 20 and 0. */
const toNumber = (v: FlyInValue): number => (typeof v === 'number' ? v : Number(String(v).trim()));

/**
 * Route input (CSV cell or JSON body value) -> value for the checker and storage.
 * Blank is "not supplied"; numeric text keeps its fraction (20.4 is not 20).
 * Garbage becomes NaN on a fly code (so the checker rejects it) and is dropped otherwise:
 * callers must pass the result through assertFlyInDistanceMatches before storing it.
 */
export function parseFlyInInput(metric: string, raw: FlyInValue): number | undefined {
  if (isBlank(raw) || String(raw).trim() === '') return undefined;
  const n = toNumber(raw);
  if (Number.isFinite(n)) return n;
  return FLY10_RUN_IN_YD[metric] !== undefined ? NaN : undefined;
}

/** Null/undefined/blank is accepted; anything else must equal the code's run-in. */
export function assertFlyInDistanceMatches(metric: string, flyInDistance: FlyInValue): void {
  const expected = FLY10_RUN_IN_YD[metric];
  if (expected === undefined || isBlank(flyInDistance)) return;
  if (toNumber(flyInDistance) !== expected) {
    throw new MeasurementValueValidationError(
      `Fly-in distance must be ${expected} yd for ${metric} (or left blank); the metric sets the run-in`,
      'flyInDistance',
    );
  }
}

/**
 * Update check on the effective (metric, flyInDistance) pair. Only runs when the
 * request changes the metric or supplies a different flyInDistance, so legacy
 * rows (e.g. FLY10_TIME storing 10) stay editable.
 */
export function assertFlyInDistanceOnUpdate(
  existing: { metric: string; flyInDistance?: FlyInValue },
  patch: { metric?: string | null; flyInDistance?: FlyInValue },
): void {
  const metricChanged = !!patch.metric && patch.metric !== existing.metric;
  const flyInChanged = patch.flyInDistance !== undefined && !sameDistance(patch.flyInDistance, existing.flyInDistance);
  if (!metricChanged && !flyInChanged) return;
  const metric = patch.metric || existing.metric;
  const flyIn = patch.flyInDistance !== undefined ? patch.flyInDistance : existing.flyInDistance;
  assertFlyInDistanceMatches(metric, flyIn);
}

/** Display text for a measurement's fly-in distance: the code's run-in for fly codes, else the stored value. */
export function formatFlyInDistance(metric: string, stored: FlyInValue): string {
  const runIn = FLY10_RUN_IN_YD[metric];
  if (runIn !== undefined) return `${runIn}yd`;
  return isBlank(stored) || stored === 0 ? '-' : `${stored}yd`;
}
