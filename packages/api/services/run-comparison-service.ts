/**
 * Compare runs across athletes (AM-FEAT-040). Every query is bound to one organization and its current athletes;
 * the route checks the caller's role in that organization.
 */
import { and, desc, eq, gte, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { measurements, teams, userOrganizations, users, userTeams, type Measurement } from '@shared/schema';
import { MetricType } from '@shared/schema/constants';
import { FLY10_CODE_BY_RUN_IN_YD, FLY10_RUN_IN_YD, type FlyRunInYd } from '@shared/fly-run-in';
import { SCATTER_MAX_DAYS_APART, type ComparisonRow, type FlyBoardResponse, type HeadToHeadResponse, type ScatterPoint, type ScatterResponse } from '@shared/run-comparison';
import { db } from '../db';
import { countsForTeams } from '../utils/current-roster';
import { toReportSprintRunRow } from './report-sprint-runs';

/** Most rows of one athlete in one response; per athlete, so one athlete's history never pushes out another's */
export const COMPARE_ROWS_PER_ATHLETE = 2000;

const FLY_CODES = [...Object.keys(FLY10_RUN_IN_YD), MetricType.FLY10M_TIME, MetricType.FLY20_TIME];
// classifyFlyRunSource calls any importSource a device; an AI agent's rows ('mcp') are not
const DEVICE_SOURCE = /^(dashr|ovr)/;

const oneYearAgo = () => {
  const date = new Date();
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  return date.toISOString().slice(0, 10);
};

const rowColumns = {
  metric: measurements.metric,
  value: measurements.value,
  date: measurements.date,
  isVerified: measurements.isVerified,
  organizationId: measurements.organizationId,
  importBatchId: measurements.importBatchId,
  importSource: measurements.importSource,
  notes: measurements.notes,
  calculationMetadata: measurements.calculationMetadata,
  age: measurements.age,
};

type StoredRow = Pick<Measurement, keyof typeof rowColumns>;

function toComparisonRow(row: StoredRow): ComparisonRow {
  const meta = row.calculationMetadata as { runIndex?: number; runAt?: string } | null;
  return {
    ...toReportSprintRunRow(row),
    source: row.importSource && DEVICE_SOURCE.test(row.importSource) ? 'device' : row.notes?.startsWith('OCR Import') ? 'photo' : 'manual',
    runIndex: meta?.runIndex ?? null,
    runAt: meta?.runAt ?? null,
    age: row.age,
  };
}

/** Measured flies only: those derived from dash gates are not runs */
const isMeasuredFly = and(
  inArray(measurements.metric, FLY_CODES),
  sql`(${measurements.calculationMetadata}->>'derivedFrom') IS NULL`,
);

/** The organization's verified dash rows and measured flies */
const runRowsOf = (organizationId: string, since: string) => and(
  eq(measurements.organizationId, organizationId),
  eq(measurements.isVerified, true),
  gte(measurements.date, since),
  or(
    like(measurements.metric, 'DASH\\_%'),
    isMeasuredFly,
  ),
);

/** Current athlete members: someone who left, was deleted or is only staff is not compared */
async function currentAthletes(organizationId: string, ids?: string[]) {
  return db
    .select({ id: users.id, name: users.fullName, gender: users.gender })
    .from(userOrganizations)
    .innerJoin(users, eq(userOrganizations.userId, users.id))
    .where(and(
      eq(userOrganizations.organizationId, organizationId),
      eq(userOrganizations.role, 'athlete'),
      isNull(users.deletedAt),
      ids ? inArray(users.id, ids) : undefined,
    ));
}

export async function headToHead(organizationId: string, athleteIds: string[]): Promise<HeadToHeadResponse> {
  const since = oneYearAgo();
  const found = await currentAthletes(organizationId, athleteIds);
  const byId = new Map(found.map((a) => [a.id, a]));

  const athletes = await Promise.all(
    athleteIds.filter((id) => byId.has(id)).map(async (id) => {
      const rows = await db
        .select(rowColumns)
        .from(measurements)
        .where(and(eq(measurements.userId, id), runRowsOf(organizationId, since)))
        .orderBy(desc(measurements.date), sql`${measurements.calculationMetadata}->>'runId'`, measurements.id)
        .limit(COMPARE_ROWS_PER_ATHLETE + 1);
      // Over the cap: drop the oldest date reached whole, so no run is shown with gates missing
      const cut = rows.length > COMPARE_ROWS_PER_ATHLETE ? rows[rows.length - 1].date : null;
      let kept = cut ? rows.filter((r) => r.date !== cut) : rows;
      // One date alone is over the cap: drop the cut run instead, so the athlete still has runs
      if (cut && !kept.length) {
        const runOf = (r: StoredRow) => (r.calculationMetadata as { runId?: string } | null)?.runId;
        const cutRun = runOf(rows[rows.length - 1]);
        kept = rows.slice(0, COMPARE_ROWS_PER_ATHLETE).filter((r) => !cutRun || runOf(r) !== cutRun);
      }
      return {
        ...byId.get(id)!,
        rows: kept.map(toComparisonRow),
        ...(cut ? { cappedFrom: kept[kept.length - 1]?.date } : {}),
      };
    }),
  );
  return { athletes };
}

/** A team's verified rows: its own, and team-less ones of its current players */
const teamScope = (organizationId: string, teamId: string | undefined) =>
  teamId ? countsForTeams(organizationId, [teamId]) : undefined;

/** One pass over the rows, so a large organization is not rescanned per athlete */
function rowsByAthlete<T extends { userId: string }>(rows: T[]) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const own = grouped.get(row.userId);
    if (own) own.push(row);
    else grouped.set(row.userId, [row]);
  }
  return grouped;
}

/** One day of flies for the whole organization or one team */
export async function flyBoard(organizationId: string, unit: 'YD' | 'M', teamId?: string, date?: string): Promise<FlyBoardResponse> {
  // Only the 10 yd / 10 m flies of this unit, so every listed day has something to show
  const codes = unit === 'M' ? [MetricType.FLY10M_TIME] : Object.keys(FLY10_RUN_IN_YD);
  const athletes = await currentAthletes(organizationId);
  if (athletes.length === 0) return { dates: [], date: null, athletes: [] };
  const flies = and(
    eq(measurements.organizationId, organizationId),
    eq(measurements.isVerified, true),
    gte(measurements.date, oneYearAgo()),
    inArray(measurements.userId, athletes.map((a) => a.id)),
    isMeasuredFly,
    inArray(measurements.metric, codes),
    teamScope(organizationId, teamId),
  );
  const dates = (await db.selectDistinct({ date: measurements.date }).from(measurements).where(flies).orderBy(desc(measurements.date)))
    .map((r) => r.date);
  const day = date && dates.includes(date) ? date : dates[0] ?? null;
  if (!day) return { dates, date: null, athletes: [] };

  const rows = await db
    .select({ userId: measurements.userId, ...rowColumns })
    .from(measurements)
    .where(and(flies, eq(measurements.date, day)))
    .orderBy(measurements.id);
  const byAthlete = rowsByAthlete(rows);
  return {
    dates,
    date: day,
    athletes: athletes
      .map((a) => ({ ...a, rows: (byAthlete.get(a.id) ?? []).map(toComparisonRow) }))
      .filter((a) => a.rows.length > 0),
  };
}

type Timed = { time: number; date: string; age: number; device: boolean };

const timedRows = (rows: StoredRow[], metric: string): Timed[] =>
  rows
    .filter((r) => r.metric === metric)
    .map((r) => ({ time: Number(r.value), date: r.date, age: r.age, device: toComparisonRow(r).source === 'device' }))
    .filter((r) => r.time > 0);

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

/** The fastest pair (both times summed) tested close enough together */
function bestPair(tens: Timed[], flies: Timed[]) {
  let best: { ten: Timed; fly: Timed } | null = null;
  for (const ten of tens) {
    for (const fly of flies) {
      if (daysApart(ten.date, fly.date) > SCATTER_MAX_DAYS_APART) continue;
      if (!best || ten.time + fly.time < best.ten.time + best.fly.time) best = { ten, fly };
    }
  }
  return best;
}

/**
 * 0–10 yd against a 10 yd fly, one point per athlete: the fastest pair (both times summed) tested close enough
 * together. Reduced here so a team-year is never cut off by a row cap.
 */
export async function scatter(organizationId: string, runIn: number, teamId?: string): Promise<ScatterResponse> {
  const flyMetric = FLY10_CODE_BY_RUN_IN_YD[runIn as FlyRunInYd];
  const athletes = await currentAthletes(organizationId);
  if (athletes.length === 0) return { points: [], missing: [] };
  const inScope = and(
    eq(measurements.organizationId, organizationId),
    inArray(measurements.userId, athletes.map((a) => a.id)),
    teamScope(organizationId, teamId),
  );
  const rows = await db
    .select({ userId: measurements.userId, ...rowColumns })
    .from(measurements)
    .where(and(
      inScope,
      eq(measurements.isVerified, true),
      gte(measurements.date, oneYearAgo()),
      or(eq(measurements.metric, 'DASH_10YD'), and(eq(measurements.metric, flyMetric), isMeasuredFly)),
    ));
  // A team view names only the team's athletes: those on it now, or with a result recorded for it
  const onTeam = teamId
    ? new Set((await db.select({ userId: userTeams.userId }).from(userTeams)
      .innerJoin(teams, eq(userTeams.teamId, teams.id))
      .where(and(eq(userTeams.teamId, teamId), eq(teams.organizationId, organizationId), eq(userTeams.isActive, true),
        or(isNull(userTeams.leftAt), gte(userTeams.leftAt, new Date())))))
      .map((r) => r.userId).concat(rows.map((r) => r.userId)))
    : null;

  const points: ScatterPoint[] = [];
  const missing: ScatterResponse['missing'] = [];
  const byAthlete = rowsByAthlete(rows);
  for (const athlete of athletes) {
    if (onTeam && !onTeam.has(athlete.id)) continue;
    const tens = timedRows(byAthlete.get(athlete.id) ?? [], 'DASH_10YD');
    const flies = timedRows(byAthlete.get(athlete.id) ?? [], flyMetric);
    // Typed-in times only when no two timed ones are close enough together
    const best = bestPair(tens.filter((r) => r.device), flies.filter((r) => r.device)) ?? bestPair(tens, flies);
    if (!best) {
      const reason = !tens.length && !flies.length ? 'no 0–10 or fly' : !tens.length ? 'no 0–10' : !flies.length ? 'no fly' : 'tests more than 30 days apart';
      missing.push({ name: athlete.name, reason });
      continue;
    }
    points.push({
      id: athlete.id, name: athlete.name, gender: athlete.gender, age: best.ten.age,
      ten: best.ten.time, tenDate: best.ten.date, fly: best.fly.time, flyDate: best.fly.date,
      typed: !best.ten.device || !best.fly.device,
    });
  }
  return { points, missing };
}
