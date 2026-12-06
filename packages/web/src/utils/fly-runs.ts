import type { FlyRunMeasurement } from '@shared/report-sprint-runs-types';
import { FLY10_RUN_IN_YD } from '@shared/fly-run-in';
import { filterRunsByRange, type SprintInterval, type SprintRange, type SprintRun, type SprintUnit } from './sprint-runs';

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

export interface FlyRep {
  key: string;
  /** Legs ordered by run-in */
  legs: FlyLeg[];
  /** Fastest leg */
  topMph: number;
  kind: 'fly10' | 'zone20';
  /** First leg's run-in; null for a 10 m fly */
  startsAt: number | null;
  /** Legs in the 10–20 / 20–30 / 30–40 columns */
  columns: Partial<Record<Exclude<FlyColumn, 'other'>, FlyLeg>>;
  /** Legs under "Other run-in", in run-in order */
  other: FlyLeg[];
}

export interface FlySession {
  key: string;
  date: string;
  source: FlyRunMeasurement['source'];
  /**
   * Input order, which within a date is server order (run id, then row id), NOT run order: the payload has no
   * time of day. That holds for reps without a run id too. Callers must not number reps by position.
   */
  reps: FlyRep[];
  repCount: number;
  bestTopMph: number;
  lowestTopMph: number;
  /** Lowest rep's Top mph as a whole % of the best */
  lowestPctOfBest: number;
  /** One rep: rendered as one row, no summary line */
  single: boolean;
}

export interface FlyTile {
  /** null for the 10 m fly */
  runInYd: number | null;
  bestTime: number;
  bestMph: number;
  /** Date of the best leg; the earliest on a tie */
  prDate: string;
  /** Best mph minus the fastest mph on the oldest date; null when the best is on the oldest date */
  trendMph: number | null;
  runCount: number;
}

export interface FlySummary {
  tiles: FlyTile[];
  headline: { bestTopMph: number; repCount: number };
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

/** Top mph of a dash run: its fastest segment, never the 0–10 start; null when only that one exists */
export function dashTopMph(intervals: SprintInterval[], unit: SprintUnit): number | null {
  let top: number | null = null;
  for (const i of intervals) {
    if (i.from === 0) continue;
    const mph = segmentMph(i.to - i.from, i.time, unit);
    if (mph !== null && (top === null || mph > top)) top = mph;
  }
  return top;
}

interface ParsedLeg {
  row: FlyRunMeasurement;
  leg: FlyLeg;
}

/** Verified fly rows of one unit as legs; FLY10M_TIME is meters, the FLY10_TIME* codes yards */
function parseLegs(rows: FlyRunMeasurement[], unit: SprintUnit): ParsedLeg[] {
  const out: ParsedLeg[] = [];
  for (const row of rows) {
    if (!row.isVerified) continue;
    const runInYd = unit === 'YD' ? FLY10_RUN_IN_YD[row.metric] : row.metric === 'FLY10M_TIME' ? null : undefined;
    if (runInYd === undefined) continue;
    const time = parseFloat(row.value);
    const mph = segmentMph(10, time, unit);
    if (mph === null) continue;
    const from = runInYd;
    const to = from === null ? null : from + 10;
    const column = from === null ? null : (COLUMN_BY_FROM[from] ?? 'other');
    out.push({ row, leg: { runInYd, time, mph, from, to, column } });
  }
  return out;
}

function toRep(key: string, rowLegs: FlyLeg[]): FlyRep {
  // A re-imported duplicate under one run id repeats a run-in: keep its fastest leg
  const byRunIn = new Map<number | null, FlyLeg>();
  for (const l of rowLegs) {
    const cur = byRunIn.get(l.runInYd);
    if (!cur || l.time < cur.time) byRunIn.set(l.runInYd, l);
  }
  const legs = [...byRunIn.values()].sort((a, b) => (a.runInYd ?? 0) - (b.runInYd ?? 0));
  const isZone = legs.length === 2 && legs[0].runInYd !== null && legs[1].runInYd === legs[0].runInYd + 10;
  const columns: FlyRep['columns'] = {};
  for (const l of legs) if (l.column && l.column !== 'other') columns[l.column] = l;
  return {
    key,
    legs,
    topMph: Math.max(...legs.map(l => l.mph)),
    kind: isZone ? 'zone20' : 'fly10',
    startsAt: legs[0].runInYd,
    columns,
    other: legs.filter(l => l.column === 'other'),
  };
}

/**
 * Group one athlete's fly drill rows into sessions, newest first. A rep is one run: rows sharing a run id are
 * the legs of one 20 yd zone; a row without one is its own rep. A session is every device rep on one calendar
 * date; a manual or photo fly is always its own one-rep session.
 */
export function groupFlyDrills(rows: FlyRunMeasurement[], unit: SprintUnit): FlySession[] {
  const sessions = new Map<string, { date: string; source: FlySession['source']; reps: Map<string, FlyLeg[]> }>();
  let i = 0;
  for (const { row, leg } of parseLegs(rows, unit)) {
    i += 1;
    const device = row.source === 'device';
    const sessionKey = device ? `device|${row.date}` : `${row.source}|${i}`;
    const repKey = device && row.runId ? `run|${row.runId}` : `row|${i}`;
    let session = sessions.get(sessionKey);
    if (!session) {
      session = { date: row.date, source: row.source, reps: new Map() };
      sessions.set(sessionKey, session);
    }
    session.reps.set(repKey, [...(session.reps.get(repKey) ?? []), leg]);
  }

  const out: FlySession[] = [];
  for (const [key, s] of sessions) {
    const reps = [...s.reps].map(([k, legs]) => toRep(k, legs));
    const tops = reps.map(r => r.topMph);
    const best = Math.max(...tops);
    const lowest = Math.min(...tops);
    out.push({
      key,
      date: s.date,
      source: s.source,
      reps,
      repCount: reps.length,
      bestTopMph: best,
      lowestTopMph: lowest,
      // floor: 100 only when the lowest equals the best
      lowestPctOfBest: Math.floor((lowest / best) * 100),
      single: reps.length === 1,
    });
  }
  // Stable sort: sessions on one date keep their input order
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Tiles (best per run-in, or the one 10 m fly) and the collapsed-card headline. Uses every verified fly leg
 * from every source; pass all rows, not range-filtered ones. Null when the athlete has no fly drills in `unit`.
 */
export function summarizeFlyDrills(rows: FlyRunMeasurement[], unit: SprintUnit): FlySummary | null {
  // Legs from the reps, so a duplicate leg of one run id counts once, the same as in the history
  const sessions = groupFlyDrills(rows, unit);
  if (sessions.length === 0) return null;

  const byRunIn = new Map<number | null, { time: number; mph: number; date: string }[]>();
  for (const s of sessions) {
    for (const leg of s.reps.flatMap(r => r.legs)) {
      byRunIn.set(leg.runInYd, [...(byRunIn.get(leg.runInYd) ?? []), { time: leg.time, mph: leg.mph, date: s.date }]);
    }
  }
  const tiles = [...byRunIn]
    .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0))
    .map(([runInYd, group]): FlyTile => {
      // Oldest first (stable), so a strict < keeps the earliest of tied bests
      const ordered = [...group].sort((a, b) => a.date.localeCompare(b.date));
      const best = ordered.reduce((a, b) => (b.time < a.time ? b : a));
      // Rows within a date are in server order, not run order, so compare against the oldest date's fastest
      const oldest = ordered[0].date;
      const firstBest = ordered.filter(r => r.date === oldest).reduce((a, b) => (b.time < a.time ? b : a));
      return {
        runInYd,
        bestTime: best.time,
        bestMph: best.mph,
        prDate: best.date,
        trendMph: best.date === oldest ? null : best.mph - firstBest.mph,
        runCount: group.length,
      };
    });

  return {
    tiles,
    headline: {
      bestTopMph: Math.max(...sessions.map(s => s.bestTopMph)),
      repCount: sessions.reduce((n, s) => n + s.repCount, 0),
    },
  };
}

/** Sessions in range, with the Sprint runs card's rule (same day 6 or 12 months back, month-end clamped) */
export function filterSessionsByRange(sessions: FlySession[], range: SprintRange, today: string): FlySession[] {
  // filterRunsByRange reads only `date` and returns the same objects; reused so the month maths has one home
  return filterRunsByRange(sessions as unknown as SprintRun[], range, today) as unknown as FlySession[];
}
