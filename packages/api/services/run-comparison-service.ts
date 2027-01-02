/**
 * Compare runs across athletes (AM-FEAT-040). Every query is bound to one organization and its current athletes;
 * the route checks the caller's role in that organization.
 */
import { and, desc, eq, gte, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { measurements, userOrganizations, users, type Measurement } from '@shared/schema';
import { MetricType } from '@shared/schema/constants';
import { FLY10_RUN_IN_YD } from '@shared/fly-run-in';
import { type ComparisonRow, type HeadToHeadResponse } from '@shared/run-comparison';
import { db } from '../db';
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
async function currentAthletes(organizationId: string, ids: string[]) {
  return db
    .select({ id: users.id, name: users.fullName, gender: users.gender })
    .from(userOrganizations)
    .innerJoin(users, eq(userOrganizations.userId, users.id))
    .where(and(
      eq(userOrganizations.organizationId, organizationId),
      eq(userOrganizations.role, 'athlete'),
      isNull(users.deletedAt),
      inArray(users.id, ids),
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
