/**
 * Manual run entry: one sprint typed in by hand, stored the way a device import stores it, so the sprint charts,
 * same-run derived metrics and fly reports treat it alike: a drill row and its gate split rows share
 * calculationMetadata.runId, and each 10 yd / 10 m fly worked out from the gates is a row of its own marked derivedFrom.
 */

import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { measurements, siteMetrics, type Measurement } from '@shared/schema';
import { DIRECT_IMPORT_SPLIT_FORMULA } from '@shared/device-import-formulas';
import { FLY10_RUN_IN_YD } from '@shared/fly-run-in';
import { splitMetricCode, type RunEntryInput } from '@shared/run-entry';
import { HOP_GCT_CODE, HOP_HEIGHT_CODE, HOP_RSI_CODE, type HopSetInput } from '@shared/hop-set';
import { MeasurementValueValidationError, validateMeasurementValue } from '@shared/measurement-value-validation';
import { db as defaultDb } from '../db';
import {
  MeasurementService,
  type MeasurementEventContext,
} from './measurement-service';
import { DerivedMetricCalculator } from './derived-metric-calculator';
import { deriveFly10MForAthlete, deriveYardFly10sForAthlete } from './parsers/dashr-csv-parser';
import { staleWarning, warningsFromCalculator, type DerivedTotalWarning } from './derived-total-warnings';

type Db = typeof defaultDb;
export type RunTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

export class DuplicateRunError extends Error {
  constructor() {
    super('This entry is already saved');
    this.name = 'DuplicateRunError';
  }
}

export interface RunWriteContext {
  submittedBy: string;
  /** The writer's role in the row's organization; decides auto-verification */
  submitterRole: string;
  /** See MeasurementWriteOptions.expectedOrganizationId */
  expectedOrganizationId?: string | null;
  /** See MeasurementWriteOptions.authorizedOrganizationId */
  authorizedOrganizationId?: string;
  event?: MeasurementEventContext;
  /** Athlete notification and achievements wait (event results not yet published) */
  suppressSideEffects?: boolean;
  /**
   * Runs inside the write transaction before each batch of inserts, with that batch's metric codes: once for the
   * entered rows and, when a worked-out fly is kept, once more for those. Must be safe to call twice.
   */
  beforeWrite?: (tx: RunTransaction, metricCodes: string[]) => Promise<void>;
}

export interface RunResult {
  runId: string;
  measurements: Measurement[];
  warnings?: DerivedTotalWarning[];
}

interface RunRow {
  metric: string;
  value: number;
  runId: string;
  formula: string;
  parentMetric?: string;
  derivedFrom?: string;
}

export class RunEntryService {
  constructor(
    private measurementService: MeasurementService = new MeasurementService(),
    private database: Db = defaultDb
  ) {}

  async createRun(run: RunEntryInput, ctx: RunWriteContext): Promise<RunResult> {
    const splits = [...run.splits].sort((a, b) => a.distance - b.distance);
    const entered: RunRow[] = [
      { metric: run.drillMetric, value: run.finalTime, runId: run.runId, formula: 'manual_run' },
      ...splits.map((s) => ({
        metric: splitMetricCode(run.drillMetric, s.distance),
        value: s.time,
        runId: run.runId,
        formula: DIRECT_IMPORT_SPLIT_FORMULA,
        parentMetric: run.drillMetric,
      })),
    ];

    const created: Measurement[] = await this.database.transaction(async (tx) => {
      // Also keeps two runs from both adding the day's worked-out fly
      await this.claimRunId(tx, run.athleteId, run.runId);

      const derived = this.deriveFlies(entered);
      const configs = await this.metricConfigs(tx, [...entered, ...derived].map((r) => r.metric));
      for (const row of entered) {
        // createMeasurement would store an unknown code with the unit 'in'
        if (!configs.has(row.metric)) {
          throw new MeasurementValueValidationError(`${row.metric} is not a configured metric`,
            row.parentMetric ? 'splits' : 'drillMetric');
        }
      }

      const save = async (rows: RunRow[]) => {
        await ctx.beforeWrite?.(tx, rows.map((r) => r.metric));
        const saved: Measurement[] = [];
        for (const row of rows) saved.push(await this.insertRow(tx, run, row, ctx));
        return saved;
      };
      const saved = await save(entered);
      // A worked-out fly is extra: one the metric catalog cannot take is left out, not a reason to refuse the run
      const usable = derived.filter((r) => {
        const config = configs.get(r.metric);
        return !!config && !validateMeasurementValue(r.value, config, r.metric);
      });
      const best = await this.keepBestOfDay(tx, run, usable, saved[0]);
      return best.length ? [...saved, ...await save(best)] : saved;
    });

    const warnings = await this.recalculate(created, ctx);
    if (!ctx.suppressSideEffects) {
      await this.measurementService.runRunSideEffects(created, ctx.submittedBy);
    }
    return { runId: run.runId, measurements: created, ...(warnings.length ? { warnings } : {}) };
  }

  /** One 10/5 repeat hop attempt: the rows share one runId so the three can be shown together */
  async createHopSet(set: HopSetInput, ctx: RunWriteContext): Promise<RunResult> {
    const entered = [
      { metric: HOP_RSI_CODE, value: set.rsi, field: 'rsi', notes: set.notes },
      { metric: HOP_HEIGHT_CODE, value: set.height, field: 'height' },
      { metric: HOP_GCT_CODE, value: set.contactTime, field: 'contactTime' },
    ].flatMap((r) => (r.value === undefined ? [] : [{ ...r, value: r.value }]));

    const created: Measurement[] = await this.database.transaction(async (tx) => {
      await this.claimRunId(tx, set.athleteId, set.setId);
      const configs = await this.metricConfigs(tx, entered.map((r) => r.metric));
      const saved: Measurement[] = [];
      for (const row of entered) {
        if (!configs.has(row.metric)) {
          throw new MeasurementValueValidationError(`${row.metric} is not a configured metric`, row.field);
        }
        saved.push(await this.measurementService.createMeasurement(
          {
            userId: set.athleteId,
            metric: row.metric,
            value: row.value,
            date: set.date,
            teamId: set.teamId,
            season: set.season,
            notes: row.notes,
          },
          ctx.submittedBy,
          ctx.submitterRole,
          undefined,
          {
            tx,
            expectedOrganizationId: ctx.expectedOrganizationId,
            authorizedOrganizationId: ctx.authorizedOrganizationId,
            calculationMetadata: {
              formula: 'manual_hop',
              runId: set.setId,
              sourceValues: {},
              calculatedAt: new Date().toISOString(),
            },
          }
        ));
      }
      return saved;
    });

    const warnings = await this.recalculate(created, ctx);
    await this.measurementService.runRunSideEffects(created, ctx.submittedBy);
    return { runId: set.setId, measurements: created, ...(warnings.length ? { warnings } : {}) };
  }

  /**
   * One save per athlete at a time, so two quick submits cannot both pass the run id check. Runs and hop sets share
   * the lock key: a run also relies on it to keep two runs from both adding the day's worked-out fly.
   */
  private async claimRunId(tx: RunTransaction, athleteId: string, runId: string) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`run-entry:${athleteId}`}, 0))`);
    const [existing] = await tx
      .select({ id: measurements.id })
      .from(measurements)
      .where(and(eq(measurements.userId, athleteId), sql`${measurements.calculationMetadata}->>'runId' = ${runId}`))
      .limit(1);
    if (existing) throw new DuplicateRunError();
  }

  private insertRow(tx: RunTransaction, run: RunEntryInput, row: RunRow, ctx: RunWriteContext) {
    return this.measurementService.createMeasurement(
      {
        userId: run.athleteId,
        metric: row.metric,
        value: row.value,
        date: run.date,
        teamId: run.teamId,
        flyInDistance: FLY10_RUN_IN_YD[row.metric],
      },
      ctx.submittedBy,
      ctx.submitterRole,
      ctx.event,
      {
        tx,
        expectedOrganizationId: ctx.expectedOrganizationId,
        authorizedOrganizationId: ctx.authorizedOrganizationId,
        calculationMetadata: {
          formula: row.formula,
          runId: row.runId,
          ...(row.parentMetric ? { parentMetric: row.parentMetric } : {}),
          ...(row.derivedFrom ? { derivedFrom: row.derivedFrom } : {}),
          sourceValues: {},
          calculatedAt: new Date().toISOString(),
          triggeredBy: { event: 'manual_run', userId: ctx.submittedBy },
        },
      }
    );
  }

  /**
   * Which worked-out flies to save. Only rows of the same organization and event count. As in the import, a fly the
   * athlete timed that day wins. Otherwise a worked-out fly is one per day: a new one is saved only when it is faster,
   * and replaces the slower hand-entered one. Imported rows are never removed, and an unverified row neither blocks a
   * verified run nor loses a verified fly to it.
   */
  private async keepBestOfDay(
    tx: RunTransaction, run: RunEntryInput, flies: RunRow[], drill: Measurement
  ): Promise<RunRow[]> {
    if (flies.length === 0) return [];
    const existing = (await tx
      .select()
      .from(measurements)
      .where(and(
        eq(measurements.userId, run.athleteId),
        eq(measurements.date, run.date),
        inArray(measurements.metric, flies.map((f) => f.metric)),
      )))
      .filter((r) => r.organizationId === drill.organizationId && r.eventId === drill.eventId);
    const derived = existing.filter((r) => r.calculationMetadata?.derivedFrom);
    const trusted = existing.filter((r) => r.isVerified || !drill.isVerified);

    const kept = flies.filter((fly) => !trusted.some(
      (r) => r.metric === fly.metric && (!r.calculationMetadata?.derivedFrom || Number(r.value) <= fly.value)
    ));
    const beaten = derived.filter((r) => !r.importSource
      && (drill.isVerified || !r.isVerified)
      && kept.some((fly) => fly.metric === r.metric && Number(r.value) > fly.value));
    if (beaten.length) {
      await tx.delete(measurements).where(inArray(measurements.id, beaten.map((r) => r.id)));
    }
    return kept;
  }

  /** The import's gate arithmetic, over this one run */
  private deriveFlies(entered: RunRow[]): RunRow[] {
    const [drill, ...splits] = entered;
    const drills = [{
      metric: drill.metric,
      value: drill.value,
      units: 's',
      runIndex: 0,
      splits: splits.map((s) => ({ metric: s.metric, value: s.value, units: 's' })),
    }];
    const metres = deriveFly10MForAthlete(drills);
    return [...deriveYardFly10sForAthlete(drills), ...(metres ? [metres] : [])].map((f) => ({
      metric: f.metric,
      value: f.value,
      runId: randomUUID(),
      formula: 'manual_run',
      derivedFrom: f.derivedFrom,
    }));
  }

  private async metricConfigs(tx: RunTransaction, codes: string[]) {
    const rows = await tx
      .select({
        code: siteMetrics.code,
        unit: siteMetrics.unit,
        validationMin: siteMetrics.validationMin,
        validationMax: siteMetrics.validationMax,
        decimalPrecision: siteMetrics.decimalPrecision,
        isDerived: siteMetrics.isDerived,
      })
      .from(siteMetrics)
      .where(inArray(siteMetrics.code, codes));
    return new Map(rows.map((r) => [r.code, r]));
  }

  /** Top speed and the other derived metrics, after the commit. A failure is reported, never undoes the run. */
  private async recalculate(created: Measurement[], ctx: RunWriteContext): Promise<DerivedTotalWarning[]> {
    const { userId, date } = created[0];
    const metrics = [...new Set(created.map((m) => m.metric))];
    const calculator = new DerivedMetricCalculator(this.database);
    const warnings: DerivedTotalWarning[] = [];
    try {
      await calculator.recalculateForAthlete(userId, metrics, date, {
        triggerContext: { event: 'measurement_insert', userId: ctx.submittedBy },
        organizationId: created[0].organizationId,
      });
    } catch (error) {
      console.error('Derived metric recalculation failed after run entry:', { userId, metrics, date, error });
      warnings.push(...metrics.map((metric) => staleWarning(metric, date, userId)));
    }
    return [...warnings, ...warningsFromCalculator(calculator)];
  }
}
