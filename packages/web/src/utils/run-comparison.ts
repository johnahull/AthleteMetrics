/** Compare runs across athletes (AM-FEAT-040): pure logic. Head-to-head views take 2 to 6 athletes. */
import type { ComparisonAthlete, ComparisonRow } from '@shared/run-comparison';
import { FLY10_RUN_IN_YD, FLY10_CODE_BY_RUN_IN_YD, type FlyRunInYd } from '@shared/fly-run-in';
import { segmentMph } from './fly-runs';
import { groupSprintRuns, type SprintRun, type SprintUnit } from './sprint-runs';

/** Head of performance's judgement: gate times closer than this are not a real difference */
export const TOO_CLOSE_S = 0.05;
/** Over a distance this short the timing error is as large as the differences: no winner */
const NO_WINNER_UP_TO = 5;

export type RangeDays = 90 | 365;

export interface CompareRun extends SprintRun {
  /** Unique across athletes: run keys from older imports carry no athlete */
  id: string;
  athleteId: string;
  source: ComparisonRow['source'];
  age: number;
}

/**
 * One athlete's comparable runs, newest first: a stored Final Time and not pooled. Grouped one athlete at a time,
 * so two athletes of one import batch never merge.
 */
export function comparableRuns(athlete: ComparisonAthlete, unit: SprintUnit): CompareRun[] {
  return groupSprintRuns(athlete.rows, unit)
    .filter(run => run.hasFinal && !run.pooled)
    .map(run => {
      const own = athlete.rows.filter(r =>
        run.runId
          ? r.calculationMetadata?.runId === run.runId
          : r.date === run.date && r.metric.startsWith('DASH_') && !r.calculationMetadata?.runId
            && (!run.key.startsWith('batch|') || run.key.startsWith(`batch|${r.importBatchId}|`)));
      return {
        ...run,
        id: `${athlete.id}|${run.key}`,
        athleteId: athlete.id,
        source: own.some(r => r.source === 'device') ? 'device' : own[0]?.source ?? 'manual',
        age: own[0]?.age ?? 0,
      };
    });
}

export const finalTime = (run: SprintRun) => run.gates.find(g => g.distance === run.finalDistance)!.time;
export const gateTime = (run: SprintRun, distance: number) =>
  distance === 0 ? 0 : run.gates.find(g => g.distance === distance)?.time;

/** Final distances anyone has a comparable run at: first the one most athletes ran since `since`, then the most run */
export function dashDistances(runs: CompareRun[], since = ''): number[] {
  const count = new Map<number, number>();
  const athletes = new Map<number, Set<string>>();
  for (const run of runs) {
    count.set(run.finalDistance, (count.get(run.finalDistance) ?? 0) + 1);
    if (run.date >= since) athletes.set(run.finalDistance, (athletes.get(run.finalDistance) ?? new Set()).add(run.athleteId));
  }
  const ran = (d: number) => athletes.get(d)?.size ?? 0;
  return [...count.keys()].sort((a, b) => ran(b) - ran(a) || count.get(b)! - count.get(a)! || a - b);
}

const fastest = (runs: CompareRun[]) => runs.reduce((a, b) => (finalTime(b) < finalTime(a) ? b : a));

export function daysBefore(today: string, days: number): string {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

/**
 * The run compared for each athlete when the coach picks none: the best one on the latest date every athlete ran,
 * else each one's best inside the range. A typed-in run is never chosen over a timed one.
 */
export function defaultRuns(runsByAthlete: CompareRun[][], today: string, range: RangeDays): Map<string, CompareRun> {
  const since = daysBefore(today, range);
  const eligible = runsByAthlete
    .map(runs => {
      const inRange = runs.filter(r => r.date >= since);
      const timed = inRange.filter(r => r.source === 'device');
      return timed.length ? timed : inRange;
    })
    .filter(runs => runs.length > 0);
  const shared = eligible.length
    ? [...new Set(eligible[0].map(r => r.date))].filter(d => eligible.every(runs => runs.some(r => r.date === d))).sort().pop()
    : undefined;
  return new Map(eligible.map(runs => {
    const run = fastest(shared ? runs.filter(r => r.date === shared) : runs);
    return [run.athleteId, run];
  }));
}

export type Mark = 'fastest' | 'close' | null;

/** Marks for one column of times (lower is better). `distance` is the length the times cover. */
export function markColumn(times: (number | undefined)[], distance: number): Mark[] {
  const present = times.filter((t): t is number => t !== undefined);
  if (present.length < 2 || distance <= NO_WINNER_UP_TO) return times.map(() => null);
  const best = Math.min(...present);
  const near = (t: number | undefined) => t !== undefined && Math.round((t - best) * 1000) <= TOO_CLOSE_S * 1000;
  const tied = times.filter(near).length > 1;
  return times.map(t => (near(t) ? (tied ? 'close' : 'fastest') : null));
}

export const allGates = (runs: SprintRun[]) =>
  [...new Set(runs.flatMap(r => r.gates.map(g => g.distance)))].sort((a, b) => a - b);

export const sharedGates = (runs: SprintRun[]) =>
  allGates(runs).filter(d => runs.every(r => gateTime(r, d) !== undefined));

export interface Segment { from: number; to: number }

/** Segments between gates every run has, the first from the start: only those compare like with like */
export function sharedSegments(runs: SprintRun[]): Segment[] {
  const gates = [0, ...sharedGates(runs)];
  return gates.slice(1).map((to, i) => ({ from: gates[i], to }));
}

export function segmentTime(run: SprintRun, { from, to }: Segment): number | undefined {
  const a = gateTime(run, from);
  const b = gateTime(run, to);
  return a === undefined || b === undefined || b <= a ? undefined : Math.round((b - a) * 1000) / 1000;
}

/** Warnings about reading the picked runs side by side */
export function compareWarnings(runs: CompareRun[], genders: (string | null)[]): string[] {
  const warnings = ['Start stance and distance behind the first gate are not recorded, so dash times may not match across athletes.'];
  if (new Set(runs.map(r => r.date)).size > 1) warnings.push('These runs are from different sessions.');
  if (runs.some(r => r.source !== 'device')) warnings.push('Some runs were not timed by a connected device.');
  const ages = runs.map(r => r.age);
  if (ages.length > 1 && Math.max(...ages) - Math.min(...ages) > 2) warnings.push('These athletes are more than 2 years apart in age.');
  if (new Set(genders.filter(g => g === 'Male' || g === 'Female')).size > 1) warnings.push('These runs include both sexes.');
  warnings.push('Growth stage is not recorded.');
  return warnings;
}

/** Run-ins (yd) with a 10 yd fly among the rows. A 10 m fly has no modelled run-in: null. */
export function flyRunIns(athletes: ComparisonAthlete[], unit: SprintUnit): (number | null)[] {
  const metrics = new Set(athletes.flatMap(a => a.rows.map(r => r.metric)));
  if (unit === 'M') return metrics.has('FLY10M_TIME') ? [null] : [];
  return Object.entries(FLY10_RUN_IN_YD).filter(([code]) => metrics.has(code)).map(([, runIn]) => runIn).sort((a, b) => b - a);
}

const flyCode = (runIn: number | null) => (runIn === null ? 'FLY10M_TIME' : FLY10_CODE_BY_RUN_IN_YD[runIn as FlyRunInYd]);

export interface FlyBoardRow {
  id: string;
  name: string;
  /** In run order when every rep has a time of day (`ordered`), else fastest first */
  reps: number[];
  ordered: boolean;
  best: number;
  average: number;
  /** (slowest − best) / best in percent; null under 3 reps */
  spread: number | null;
  typed: boolean;
}

/** One day's 10 yd (or m) flies at one run-in, fastest athlete first. Every source counts; a repeated run id once. */
export function flyBoardRows(athletes: ComparisonAthlete[], unit: SprintUnit, runIn: number | null): FlyBoardRow[] {
  const code = flyCode(runIn);
  return athletes.flatMap(athlete => {
    const byRep = new Map<string, { time: number; runAt: string | null; typed: boolean }>();
    athlete.rows.forEach((row, i) => {
      const time = parseFloat(row.value);
      if (row.metric !== code || !(time > 0)) return;
      const key = row.calculationMetadata?.runId ?? `row|${i}`;
      const seen = byRep.get(key);
      if (!seen || time < seen.time) byRep.set(key, { time, runAt: row.runAt, typed: row.source !== 'device' });
    });
    const reps = [...byRep.values()];
    if (reps.length === 0) return [];
    const ordered = reps.length > 1 && reps.every(r => r.runAt);
    reps.sort((a, b) => (ordered ? a.runAt!.localeCompare(b.runAt!) : a.time - b.time));
    const times = reps.map(r => r.time);
    const best = Math.min(...times);
    return [{
      id: athlete.id,
      name: athlete.name,
      reps: times,
      ordered,
      best,
      average: times.reduce((sum, t) => sum + t, 0) / times.length,
      spread: times.length >= 3 ? ((Math.max(...times) - best) / best) * 100 : null,
      typed: reps.some(r => r.typed),
    }];
  }).sort((a, b) => a.best - b.best);
}

/**
 * Seconds ahead (positive) or behind (negative) the reference at each gate both ran. From a later `start` gate the
 * first part of both runs is left out.
 */
export function gapAt(run: SprintRun, reference: SprintRun, gate: number, start = 0): number | undefined {
  const times = [gateTime(reference, gate), gateTime(reference, start), gateTime(run, gate), gateTime(run, start)];
  if (times.some(t => t === undefined)) return undefined;
  const [refGate, refStart, runGate, runStart] = times as number[];
  return Math.round((refGate - refStart - (runGate - runStart)) * 1000) / 1000;
}

/** How a result is shown; marks, sorting and medians always compare times */
export type Measure = 'time' | 'speed';

/** Too few athletes make a median say nothing */
export const MEDIAN_MIN_ATHLETES = 10;

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export const AGE_BANDS: Record<string, [number, number]> = {
  '12-13': [12, 13], '14-15': [14, 15], '16-17': [16, 17], '18+': [18, 200], 'under 12': [0, 11],
};

/** Which side of both medians; null inside the timing error of either */
export function quadrant(ten: number, fly: number, medianTen: number, medianFly: number): string | null {
  const inside = (a: number, b: number) => Math.round(Math.abs(a - b) * 1000) <= TOO_CLOSE_S * 1000;
  if (inside(ten, medianTen) || inside(fly, medianFly)) return null;
  return `${ten < medianTen ? 'Faster' : 'Slower'} start, ${fly < medianFly ? 'higher' : 'lower'} top speed`;
}

/**
 * Where a run is in the ghost race: its gates from `start`, as seconds since `start` and percent of the way to its
 * final gate. Between gates the position is an even-speed estimate. `start` must be 0 or a gate distance of the run. */
export function racePoints(run: SprintRun, start = 0): { time: number; percent: number }[] {
  const zero = gateTime(run, start)!;
  const gates = run.gates.filter(g => g.distance > start && g.distance <= run.finalDistance);
  return [{ time: 0, percent: 0 }, ...gates.map(g => ({
    time: Math.round((g.time - zero) * 1000) / 1000,
    percent: ((g.distance - start) / (run.finalDistance - start)) * 100,
  }))];
}
