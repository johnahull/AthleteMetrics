import type { FlyRunMeasurement } from '@shared/report-sprint-runs-types';
import { FLY10_RUN_IN_YD } from '@shared/fly-run-in';
import { bestCellKeys, bestMphCellKeys, filterRunsByRange, type SprintInterval, type SprintRange, type SprintRun, type SprintUnit } from './sprint-runs';

export type { FlyRunMeasurement };

/** Dash segment column a yards fly leg sits in; run-ins 5 and 15 (5–15, 15–25) go under 'other' */
export type FlyColumn = '10-20' | '20-30' | '30-40' | 'other';

export interface FlyLeg {
  /** Run-in (yd) from the metric code; null for a 10 m fly */
  runInYd: number | null;
  time: number;
  mph: number;
  /** Segment start / end (yd); null for a 10 m fly */
  from: number | null;
  to: number | null;
  /** null for a 10 m fly */
  column: FlyColumn | null;
}

/** A Flying 20's 20 yd drill time (FLY20_TIME, the run's Final Time); not a leg */
export interface FlyDrill {
  time: number;
  /** Average over the 20 yd */
  mph: number;
}

export interface FlyRep {
  key: string;
  /**
   * 'fly20': a DashR Flying 20 (a FLY20_TIME drill and/or its split legs under one run id; the row cap can cut
   * either side, so the drill or legs may be missing). 'fly10': a single 10 yd fly.
   */
  kind: 'fly10' | 'fly20';
  /** 10 yd legs ordered by run-in (FLY10* rows only) */
  legs: FlyLeg[];
  /** null for a single fly, or a Flying 20 whose drill row was cut */
  drill: FlyDrill | null;
  /** Fastest 10 yd leg; null when the rep has no legs (a drill whose legs were cut). Never the drill's mph */
  topMph: number | null;
  /** Legs in the 10–20 / 20–30 / 30–40 columns */
  columns: Partial<Record<Exclude<FlyColumn, 'other'>, FlyLeg>>;
  /** Legs under "Other run-in", in run-in order */
  other: FlyLeg[];
  /** The device run id; absent for a manual or photo fly and a device row without one. What a form review links to. */
  runId?: string;
}

export interface FlySession {
  /**
   * A device session is one organization + one date: the athlete profile loads every organization's rows
   * together, and two organizations' runs on one day are not one session. A null organization is its own bucket.
   */
  key: string;
  date: string;
  source: FlyRunMeasurement['source'];
  organizationId: string | null;
  /**
   * Input order, which within a date is server order (run id, then row id), NOT run order: the payload has no
   * time of day. That holds for reps without a run id too. Callers must not number reps by position.
   */
  reps: FlyRep[];
  repCount: number;
  /** Over reps with a Top mph; null when no rep has one */
  bestTopMph: number | null;
  lowestTopMph: number | null;
  /** Lowest rep's Top mph as a whole % of the best, rounded down (100 only when equal) */
  lowestPctOfBest: number | null;
  /** One rep: rendered as one row, no summary line */
  single: boolean;
}

export interface FlyTile {
  /** 'runIn': best 10 yd fly at one run-in; 'fly20': best Flying 20 drill; 'fly10m': the 10 m fly (meters) */
  kind: 'runIn' | 'fly20' | 'fly10m';
  /** Set for 'runIn' tiles only */
  runInYd: number | null;
  bestTime: number;
  /** Over 10 yd / 10 m, or 20 yd for the 'fly20' tile */
  bestMph: number;
  /** Date of the best run; the earliest on a tie */
  prDate: string;
  /** Best mph minus the fastest mph on the oldest date; null when the best is on the oldest date */
  trendMph: number | null;
  runCount: number;
}

export interface FlySummary {
  tiles: FlyTile[];
  /** bestTopMph is null when no rep has a 10 yd leg */
  headline: { bestTopMph: number | null; repCount: number };
}

const YD_PER_S_TO_MPH = 3600 / 1760;
const M_PER_S_TO_MPH = 2.23694;
const COLUMN_BY_FROM: Record<number, FlyColumn> = { 10: '10-20', 20: '20-30', 30: '30-40' };

/** Average speed over a segment; null for a zero, negative or non-finite distance or time */
export function segmentMph(distance: number, seconds: number, unit: SprintUnit): number | null {
  if (!(distance > 0) || !(seconds > 0) || !Number.isFinite(distance) || !Number.isFinite(seconds)) return null;
  return (distance / seconds) * (unit === 'YD' ? YD_PER_S_TO_MPH : M_PER_S_TO_MPH);
}

export const formatMph = (mph: number | null): string => (mph === null ? '–' : mph.toFixed(1));

/** Top mph of a dash run: its fastest 10-wide segment after the 0–10 start; null when it has none */
export function dashTopMph(intervals: SprintInterval[], unit: SprintUnit): number | null {
  let top: number | null = null;
  for (const i of intervals) {
    if (i.from === 0 || i.to - i.from !== 10) continue;
    const mph = segmentMph(10, i.time, unit);
    if (mph !== null && (top === null || mph > top)) top = mph;
  }
  return top;
}

/** Fastest Top 10 mph over dash runs, with its date; on a tie the earlier date (first seen on the same date); null when none has one */
export function bestTopMph(runs: SprintRun[]): { mph: number; date: string } | null {
  let best: { mph: number; date: string } | null = null;
  for (const run of runs) {
    const mph = run.pooled ? null : dashTopMph(run.intervals, run.unit);
    if (mph !== null && (best === null || mph > best.mph || (mph === best.mph && run.date < best.date))) best = { mph, date: run.date };
  }
  return best;
}

const FLY20_DRILL = 'FLY20_TIME';

interface ParsedRow {
  row: FlyRunMeasurement;
  leg?: FlyLeg;
  drill?: FlyDrill;
}

/**
 * Verified fly rows of one unit: FLY10M_TIME is a meters leg; the FLY10_TIME* codes are yards legs; FLY20_TIME
 * (yards) is a Flying 20 drill. Bad values are dropped.
 */
function parseRows(rows: FlyRunMeasurement[], unit: SprintUnit): ParsedRow[] {
  const out: ParsedRow[] = [];
  for (const row of rows) {
    if (!row.isVerified) continue;
    const time = parseFloat(row.value);
    if (unit === 'YD' && row.metric === FLY20_DRILL) {
      const mph = segmentMph(20, time, unit);
      if (mph !== null) out.push({ row, drill: { time, mph } });
      continue;
    }
    const runInYd = unit === 'YD' ? FLY10_RUN_IN_YD[row.metric] : row.metric === 'FLY10M_TIME' ? null : undefined;
    if (runInYd === undefined) continue;
    const mph = segmentMph(10, time, unit);
    if (mph === null) continue;
    const from = runInYd;
    const to = from === null ? null : from + 10;
    const column = from === null ? null : (COLUMN_BY_FROM[from] ?? 'other');
    out.push({ row, leg: { runInYd, time, mph, from, to, column } });
  }
  return out;
}

const fastest = <T extends { time: number }>(items: T[]): T => items.reduce((a, b) => (b.time < a.time ? b : a));

interface RepDraft {
  legs: FlyLeg[];
  drills: FlyDrill[];
  split: boolean;
  runId?: string;
}

function toRep(key: string, draft: RepDraft): FlyRep {
  // A re-imported duplicate under one run id repeats a run-in (or the drill): keep the fastest of each on its own,
  // so the drill and the legs may come from different imports of the same run
  const byRunIn = new Map<number | null, FlyLeg>();
  for (const l of draft.legs) {
    const cur = byRunIn.get(l.runInYd);
    if (!cur || l.time < cur.time) byRunIn.set(l.runInYd, l);
  }
  const legs = [...byRunIn.values()].sort((a, b) => (a.runInYd ?? 0) - (b.runInYd ?? 0));
  const drill = draft.drills.length ? fastest(draft.drills) : null;
  const columns: FlyRep['columns'] = {};
  for (const l of legs) if (l.column && l.column !== 'other') columns[l.column] = l;
  return {
    key,
    // Split legs without their drill (cut by the row cap) are still a Flying 20
    kind: drill || draft.split ? 'fly20' : 'fly10',
    legs,
    drill,
    topMph: legs.length ? Math.max(...legs.map(l => l.mph)) : null,
    columns,
    other: legs.filter(l => l.column === 'other'),
    ...(draft.runId ? { runId: draft.runId } : {}),
  };
}

/**
 * Group one athlete's fly drill rows into sessions, newest first. A rep is one run: device rows sharing a run id
 * (a Flying 20's drill and split legs); a row without one is its own rep. Legacy two-leg pairs have separate run
 * ids, so they are two single flies. A session is every device rep of one organization on one calendar date; a
 * manual or photo fly is always its own one-rep session.
 */
export function groupFlyDrills(rows: FlyRunMeasurement[], unit: SprintUnit): FlySession[] {
  const sessions = new Map<string, { date: string; source: FlySession['source']; organizationId: string | null; reps: Map<string, RepDraft> }>();
  let i = 0;
  for (const { row, leg, drill } of parseRows(rows, unit)) {
    i += 1;
    const device = row.source === 'device';
    const sessionKey = device ? `device|${row.organizationId ?? ''}|${row.date}` : `${row.source}|${i}`;
    const repKey = device && row.runId ? `run|${row.runId}` : `row|${i}`;
    let session = sessions.get(sessionKey);
    if (!session) {
      session = { date: row.date, source: row.source, organizationId: row.organizationId, reps: new Map() };
      sessions.set(sessionKey, session);
    }
    let rep = session.reps.get(repKey);
    if (!rep) {
      rep = { legs: [], drills: [], split: false, ...(device && row.runId ? { runId: row.runId } : {}) };
      session.reps.set(repKey, rep);
    }
    if (leg) rep.legs.push(leg);
    if (drill) rep.drills.push(drill);
    if (row.isSplit) rep.split = true;
  }

  const out: FlySession[] = [];
  for (const [key, s] of sessions) {
    const reps = [...s.reps].map(([k, draft]) => toRep(k, draft));
    const tops = reps.flatMap(r => (r.topMph === null ? [] : [r.topMph]));
    const best = tops.length ? Math.max(...tops) : null;
    const lowest = tops.length ? Math.min(...tops) : null;
    out.push({
      key,
      date: s.date,
      source: s.source,
      organizationId: s.organizationId,
      reps,
      repCount: reps.length,
      bestTopMph: best,
      lowestTopMph: lowest,
      // floor: 100 only when the lowest equals the best; 1e-9 keeps 96% from becoming 95.999... -> 95
      lowestPctOfBest: best === null || lowest === null ? null : Math.floor((lowest / best) * 100 + 1e-9),
      single: reps.length === 1,
    });
  }
  // Stable sort: sessions on one date keep their input order
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

type Timed = { time: number; mph: number; date: string };

function toTile(kind: FlyTile['kind'], runInYd: number | null, group: Timed[]): FlyTile {
  // Oldest first (stable), so a strict < keeps the earliest of tied bests
  const ordered = [...group].sort((a, b) => a.date.localeCompare(b.date));
  const best = fastest(ordered);
  // Rows within a date are in server order, not run order, so compare against the oldest date's fastest
  const oldest = ordered[0].date;
  const firstBest = fastest(ordered.filter(r => r.date === oldest));
  return {
    kind,
    runInYd,
    bestTime: best.time,
    bestMph: best.mph,
    prDate: best.date,
    trendMph: best.date === oldest ? null : best.mph - firstBest.mph,
    runCount: group.length,
  };
}

/**
 * Tiles (best per run-in, then the best Flying 20 drill; or the one 10 m fly) and the collapsed-card headline.
 * Split legs of a Flying 20 count toward the 20 and 30 yd run-in tiles like any fly. Uses every verified fly from
 * every source; pass all rows, not range-filtered ones. Null when the athlete has no fly drills in `unit`.
 */
export function summarizeFlyDrills(rows: FlyRunMeasurement[], unit: SprintUnit): FlySummary | null {
  // From the reps, so a duplicate row of one run id counts once, the same as in the history
  const sessions = groupFlyDrills(rows, unit);
  if (sessions.length === 0) return null;

  const byRunIn = new Map<number | null, Timed[]>();
  const drills: Timed[] = [];
  for (const s of sessions) {
    for (const rep of s.reps) {
      for (const leg of rep.legs) {
        const group = byRunIn.get(leg.runInYd) ?? [];
        group.push({ time: leg.time, mph: leg.mph, date: s.date });
        byRunIn.set(leg.runInYd, group);
      }
      if (rep.drill) drills.push({ ...rep.drill, date: s.date });
    }
  }
  const tiles = [...byRunIn]
    .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0))
    .map(([runInYd, group]) => toTile(runInYd === null ? 'fly10m' : 'runIn', runInYd, group));
  if (drills.length) tiles.push(toTile('fly20', null, drills));

  const tops = sessions.flatMap(s => (s.bestTopMph === null ? [] : [s.bestTopMph]));
  return {
    tiles,
    headline: {
      bestTopMph: tops.length ? Math.max(...tops) : null,
      repCount: sessions.reduce((n, s) => n + s.repCount, 0),
    },
  };
}

/**
 * True when the Flying runs card shows at least one yard run-in tile: only then does it replace the Sprint runs card's
 * dash-split best fly 10 (RI10/RI20/RI30) cards. A 10 m fly or a Flying 20 drill alone gives no run-in tile.
 */
export function hasFlyRunInTiles(rows: FlyRunMeasurement[] | undefined): boolean {
  return !!rows?.length && !!summarizeFlyDrills(rows, 'YD')?.tiles.some(t => t.kind === 'runIn');
}

/**
 * Cells (`${session.key}/${rep.key}|${column}`) holding the best time of the 10–20 / 20–30 / 30–40 columns, and
 * (`...|mph`) the best Top mph, across the sessions given. Every source counts: manual and photo flies are laser-timed and typed in.
 */
export function bestFlyColumnKeys(sessions: FlySession[]): Set<string> {
  const times = bestCellKeys(
    sessions.flatMap(s =>
      s.reps.flatMap(r =>
        (Object.entries(r.columns) as [string, FlyLeg][]).map(([column, leg]) => ({ key: `${s.key}/${r.key}|${column}`, column, time: leg.time })),
      ),
    ),
  );
  const speeds = bestMphCellKeys(sessions.flatMap(s => s.reps.map(r => ({ key: `${s.key}/${r.key}|mph`, mph: r.topMph }))));
  return new Set([...times, ...speeds]);
}

/** Sessions in range, with the Sprint runs card's rule (same day 6 or 12 months back, month-end clamped) */
export function filterSessionsByRange(sessions: FlySession[], range: SprintRange, today: string): FlySession[] {
  // Reused so the month maths has one home
  return filterRunsByRange(sessions, range, today);
}
