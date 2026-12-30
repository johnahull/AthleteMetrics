/**
 * ReportService - Handles report generation, calculations, and snapshots
 * Supports coach reports (team-level aggregations) and individual reports (athlete-level)
 */

import { currentAge } from '@shared/age';
import { db } from '../db';
import { countsForTeams } from '../utils/current-roster';
import {
  reports,
  reportSnapshots,
  reportBenchmarks,
  measurements,
  users,
  teams,
  userTeams,
  siteBenchmarks,
  customBenchmarks,
  organizationBenchmarks,
  siteMetrics,
  customOrgMetrics,
  events,
  organizations,
  type Report,
  type ReportSnapshot,
  type ReportBenchmark,
  type MetricType,
} from '@shared/schema';
import { buildIndividualResultNotes, applyResultNoteOverrides, resolveResultNotes, isUnder16, type MetricResultNote, type UnratedNote } from './result-note';
import { isUnder13OrUnknownDob } from '@shared/coppa-utils';
import { eq, and, or, isNull, gte, lte, inArray, desc, sql, like } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { quantileRank, median, mean, min, max, standardDeviation } from 'simple-statistics';
import { BaseService } from './base-service';
import { evaluateTierBenchmark as evaluateTierBenchmarkPure } from './benchmark-tiers';
import { getMetricType, getMetricTypes } from '../utils/metric-type';
import { type MetricExplanation } from '@shared/metric-explanations';
import { isPeerComparisonExcludedMetric, isRankableMetric } from '@shared/peer-comparison-exclusions';
import { orderReportData, collectMetricCodes, isGenericReport } from '@shared/metric-order';
import { getMetricExplanationsMap } from './metric-explanation-service';
import { assembleTrends } from './report-trends';
import { computeDistribution } from './report-distributions';
import { assembleTeamTrends, computeTeamDistribution } from './report-team-charts';
import { buildCohortLabel } from './cohort-label';
import { pickLatestInWindow, toReportFvProfile } from './report-fv';
import { toReportSprintRunRow, REPORT_SPRINT_RUN_ROW_CAP, toReportFlyRunRow, REPORT_FLY_RUN_ROW_CAP } from './report-sprint-runs';
import { loadReportRunMedia } from './report-run-media';
import type { ReportRunMedia } from '@shared/report-run-media-types';
import { FLY10_RUN_IN_YD } from '@shared/fly-run-in';
import { MetricType as MetricCodes } from '@shared/schema/constants';
import { SprintFvService } from './sprint-fv-service';
import { checkSprintFvEnabled } from '../middleware/require-sprint-fv-enabled';
import { stripMediaUrlDeep } from '../utils/measurement-redaction';
import { isGroupComparisonOn, resolveChartSelection, resolveTeamChartSelection, type ChartSelection } from '@shared/report-charts';
import type { ReportTrends, ReportDistributions, TeamReportTrends, TeamReportDistributions } from '@shared/report-trends-types';
import type { ReportFvProfile } from '@shared/report-fv-types';
import type { FlyRunMeasurement, SprintRunMeasurement } from '@shared/report-sprint-runs-types';
import type { BenchmarkComparison } from '@shared/benchmark-types';
import { wasUnder13At } from '@shared/coppa-utils';
import type { MeasurementFormat } from '@shared/duration-format';

interface TimeframeConfig {
  type: 'preset' | 'custom';
  preset?: 'season' | 'year' | 'all_time';
  customStart?: string;
  customEnd?: string;
}

interface CompositeIndexConfig {
  enabled: boolean;
  weights: Record<string, number>;
}

interface ReportFilters {
  teamIds?: string[];
  gender?: 'Male' | 'Female' | 'Not Specified';
  positions?: string[];
}

interface ReportConfig {
  eventId?: string; // Filter measurements to specific event
  includeEventPercentiles?: boolean; // Compare against event participants
  groupComparison?: boolean; // false = no peer comparison; missing = compare
  timeframe: TimeframeConfig;
  metrics: string[];
  benchmarks?: {
    site?: string[];
    custom?: string[];
    userDefined?: Array<{
      metricCode: string;
      value: number;
      label: string;
    }>;
  };
  compositeIndex?: CompositeIndexConfig;
  filters?: ReportFilters;
  showTrends?: boolean; // when true, individual reports include time-series trends
  charts?: Partial<ChartSelection>;
}

interface AthletePerformance {
  userId: string;
  userName: string;
  gender?: 'Male' | 'Female' | 'Not Specified';
  positions?: string[];
  age?: number;
  shareBlockedUnder13?: boolean; // derived from the date of birth; the DOB itself is never sent
  sports?: string[];
  teams?: string[];
  measurements: Record<string, number>;
  percentiles: Record<string, number>;
  eventPercentiles?: Record<string, number>; // Percentile within event participants
  teamAverages: Record<string, number>;
  compositeIndex?: number;
  benchmarkComparisons: Record<string, BenchmarkComparison[]>;
  /** Individual reports only: status chip band and note per metric (AM-FEAT-033); absent on older reports and snapshots */
  resultNotes?: Record<string, MetricResultNote>;
  /** Individual reports only: coach notes on metrics that have a result but no status; never in a stored snapshot */
  unratedNotes?: Record<string, UnratedNote>;
  /** True when the growth-timing line is shown once under the results (athlete under 16 on the report date) */
  resultNotesGrowthLine?: boolean;
}

interface TeamStatistics {
  metric: string;
  average: number;
  median: number;
  min: number;
  max: number;
  standardDeviation: number;
  units: string;
  topPerformer?: {
    userId: string;
    userName: string;
    value: number;
  };
  benchmarks?: Array<{
    name: string;
    value: number;
  }>;
}

interface EventContext {
  eventId: string;
  eventName: string;
  eventDate: Date;
  participantCount: number;
}

interface OrgBranding {
  tagline?: string | null;
  orgName?: string | null;
}

interface TeamReportData {
  reportType: 'team';
  reportConfig: ReportConfig;
  teamStatistics: TeamStatistics[];
  athleteRankings: AthletePerformance[];
  generatedAt: string;
  teamIds: string[];
  athleteCount: number;
  metricLabels: Record<string, string>;
  metricUnits: Record<string, string>;
  /** Duration (mm:ss) metrics only; absent on data generated before it existed */
  metricFormats?: Record<string, MeasurementFormat>;
  metricExplanations: Record<string, MetricExplanation>;
  /** Configured metrics without a verified result; absent on data generated before it existed */
  metricsWithoutResults?: string[];
  eventContext?: EventContext; // Present when eventId filter is used
  orgBranding?: OrgBranding;
  teamTrends?: TeamReportTrends; // present only when chartSelection.trends is true
  teamDistributions?: TeamReportDistributions; // present only when chartSelection.boxSwarm is true
  comparisonLabel?: string; // cohort name when filters narrow the roster (undefined = whole org/report scope)
}

interface IndividualReportData {
  reportType: 'individual';
  reportConfig: ReportConfig;
  athlete: AthletePerformance;
  generatedAt: string;
  metricLabels: Record<string, string>;
  metricUnits: Record<string, string>;
  /** Duration (mm:ss) metrics only; absent on data generated before it existed */
  metricFormats?: Record<string, MeasurementFormat>;
  metricExplanations: Record<string, MetricExplanation>;
  /** Configured metrics without a verified result; absent on data generated before it existed */
  metricsWithoutResults?: string[];
  /** F-V was selected and every profile in the window rests on unverified or deleted results */
  fvProfileUnverified?: boolean;
  eventContext?: EventContext; // Present when eventId filter is used
  orgBranding?: OrgBranding;
  trends?: ReportTrends; // present only when reportConfig.showTrends is true
  distributions?: ReportDistributions;
  fvProfile?: ReportFvProfile; // present only when charts.fvProfile is selected and the sprint-FV flag is on
  /** Verified dash rows in the report window; present only when charts.sprintRuns is selected and the athlete has some */
  sprintRunMeasurements?: SprintRunMeasurement[];
  /** Verified fly rows (FLY10_TIME*, FLY10M_TIME, FLY20_TIME drills and Flying 20 split legs), not derived from dash gates, in the report window; present only when charts.flyRuns is selected and there are some */
  flyRunMeasurements?: FlyRunMeasurement[];
  /** Set with sprintRunMeasurements: true when the row cap dropped older rows */
  sprintRunsCapped?: boolean;
  /** Oldest date kept, only when sprintRunsCapped */
  sprintRunsFrom?: string;
  /** Set with flyRunMeasurements: true when the row cap dropped older rows */
  flyRunsCapped?: boolean;
  /** Oldest date kept, only when flyRunsCapped */
  flyRunsFrom?: string;
  /** Form reviews the coach opted into reports (AM-FEAT-035), in the window; present only when sprint or flying runs is selected and there are some. Public snapshots keep the video items only. */
  runMedia?: ReportRunMedia[];
  comparisonLabel?: string; // cohort name for the "Where You Stand" caption (undefined = org-wide)
}

/** Metric codes a served report carries: the codes in its data plus the configured metrics. */
function reportMetricCodes(data: Record<string, any>): string[] {
  const configured = Array.isArray(data?.reportConfig?.metrics) ? data.reportConfig.metrics : [];
  return [...new Set([...collectMetricCodes(data), ...configured.filter((c: unknown): c is string => typeof c === 'string')])];
}

/** Trend direction of a metric: 'none' for a tracking metric, which has no better side (#805). */
function trendDirection(info: { lowerIsBetter: boolean; metricType: MetricType }): 'higher' | 'lower' | 'none' {
  if (info.metricType === 'tracking') return 'none'; // not isRankableMetric: that also excludes MQ/MQI, which keep a direction
  return info.lowerIsBetter ? 'lower' : 'higher';
}

/** Copy of a report with `unrankedMetrics` set and no percentile, top performer or distribution for those codes. */
function withoutRanking<T extends Record<string, any>>(data: T, unranked: string[]): T & { unrankedMetrics: string[] } {
  const skip = new Set(unranked);
  const omit = (map: unknown) =>
    map && typeof map === 'object' && !Array.isArray(map)
      ? Object.fromEntries(Object.entries(map).filter(([code]) => !skip.has(code)))
      : map;
  const athlete = (a: any) => {
    if (!a || typeof a !== 'object') return a;
    const out = { ...a };
    if ('percentiles' in a) out.percentiles = omit(a.percentiles);
    if ('eventPercentiles' in a) out.eventPercentiles = omit(a.eventPercentiles);
    return out;
  };
  const out: Record<string, any> = { ...data, unrankedMetrics: unranked };
  if (skip.size === 0) return out as T & { unrankedMetrics: string[] };
  if ('athlete' in data) out.athlete = athlete(data.athlete);
  if (Array.isArray(data.athleteRankings)) out.athleteRankings = data.athleteRankings.map(athlete);
  if (Array.isArray(data.teamStatistics)) {
    out.teamStatistics = data.teamStatistics.map((s: any) => {
      if (!skip.has(s?.metric)) return s;
      const { topPerformer: _topPerformer, ...rest } = s;
      return rest;
    });
  }
  if ('distributions' in data) out.distributions = omit(data.distributions);
  if ('teamDistributions' in data) out.teamDistributions = omit(data.teamDistributions);
  // Snapshots stored before the fix carry direction 'higher' for a tracking metric: serve it as 'none' (#805)
  const noDirection = (map: unknown) =>
    map && typeof map === 'object' && !Array.isArray(map)
      ? Object.fromEntries(Object.entries(map).map(([code, t]) => [code, skip.has(code) && t && typeof t === 'object' ? { ...t, direction: 'none' } : t]))
      : map;
  if ('trends' in data) out.trends = noDirection(data.trends);
  if ('teamTrends' in data) out.teamTrends = noDirection(data.teamTrends);
  return out as T & { unrankedMetrics: string[] };
}

// Read-only lookups of stored F-V profiles (same pattern as sprint-fv-routes.ts).
const sprintFvService = new SprintFvService();

/**
 * AM-FEAT-019: an eval snapshot is restricted unless the athlete is a known adult-or-teen (not isMinor, has a
 * parseable birth date, and was 13+ at the EVENT date). Fails closed on any error.
 * TODO: dedupe with P4's isUnder13OrUnknownDob once that branch lands (this one uses the event date).
 */
export async function isEvalSnapshotRestricted(athleteId: unknown, eventDate: unknown): Promise<boolean> {
  try {
    if (typeof athleteId !== 'string' || typeof eventDate !== 'string') return true;
    const [athlete] = await db
      .select({ isMinor: users.isMinor, birthDate: users.birthDate })
      .from(users)
      .where(eq(users.id, athleteId))
      .limit(1);
    if (!athlete || athlete.isMinor === true || !athlete.birthDate) return true;
    // Deliberately a LOCAL calendar date: wasUnder13At parses the birth date as a LOCAL calendar date too
    // (coppa-utils.ts), so both sides share the same calendar semantics. Do not switch only one of them to UTC.
    const [y, m, d] = eventDate.split('-').map(Number);
    const eventAt = new Date(y, m - 1, d);
    if (Number.isNaN(eventAt.getTime())) return true;
    return wasUnder13At(athlete.birthDate, eventAt);
  } catch (err) {
    console.error('[COPPA] Failed to check eval snapshot minor status:', err);
    return true;
  }
}

export class ReportService extends BaseService {
  // Cache for metric info to prevent N+1 queries. Keyed by organization + code (custom codes are unique per org
  // only) and cleared at the start of each report build, so an admin edit applies on the next build.
  private metricInfoCache = new Map<string, { lowerIsBetter: boolean; metricType: MetricType }>();

  /**
   * Get display labels and units for a list of metric codes
   */
  async getMetricLabelsAndUnits(metricCodes: string[], organizationId?: string): Promise<{
    labels: Record<string, string>;
    units: Record<string, string>;
    formats: Record<string, MeasurementFormat>;
    categories: Record<string, string>;
  }> {
    const labels: Record<string, string> = {};
    const units: Record<string, string> = {};
    const formats: Record<string, MeasurementFormat> = {};
    const categories: Record<string, string> = {};

    // Fetch all metrics in one query
    const metrics = await db
      .select({
        code: siteMetrics.code,
        label: siteMetrics.label,
        category: siteMetrics.category,
        unit: siteMetrics.unit,
        displayFormat: siteMetrics.displayFormat,
        decimalPrecision: siteMetrics.decimalPrecision,
      })
      .from(siteMetrics)
      .where(inArray(siteMetrics.code, metricCodes));

    // A site metric wins; a code with no site row may be this organization's custom metric
    const missing = metricCodes.filter(code => !metrics.some(m => m.code === code));
    if (organizationId && missing.length > 0) {
      metrics.push(...await db
        .select({
          code: customOrgMetrics.code,
          label: customOrgMetrics.label,
          category: customOrgMetrics.category,
          unit: customOrgMetrics.unit,
          displayFormat: customOrgMetrics.displayFormat,
          decimalPrecision: customOrgMetrics.decimalPrecision,
        })
        .from(customOrgMetrics)
        .where(and(eq(customOrgMetrics.organizationId, organizationId), inArray(customOrgMetrics.code, missing))));
    }

    for (const metric of metrics) {
      labels[metric.code] = metric.label;
      units[metric.code] = metric.unit || '';
      if (metric.category) categories[metric.code] = metric.category;
      if (metric.displayFormat === 'duration') {
        formats[metric.code] = { unit: metric.unit, displayFormat: 'duration', decimalPrecision: metric.decimalPrecision };
      }
    }

    // Fallback to code for any missing labels
    for (const code of metricCodes) {
      if (!labels[code]) {
        labels[code] = code;
      }
      if (!units[code]) {
        units[code] = '';
      }
    }

    return { labels, units, formats, categories };
  }

  /**
   * Re-orders a served individual/team report into metric groups (see shared/metric-order). Categories are
   * looked up now, never stored, so old snapshots and later category edits both apply.
   */
  async orderForResponse<T>(data: T, organizationId?: string): Promise<T> {
    return (await this.orderManyForResponse([data], organizationId))[0];
  }

  /**
   * orderForResponse for several reports of one organization, with a single category and type lookup.
   * Also the read-time ranking rule (#805): each report gets `unrankedMetrics` (its tracking metric codes) and
   * loses their percentiles, event percentiles, top performer and distributions, so snapshots stored before
   * the rule are served without them too.
   */
  async orderManyForResponse<T>(items: T[], organizationId?: string): Promise<T[]> {
    const reportCodes = items.map(d => (isGenericReport(d) ? reportMetricCodes(d as any) : []));
    const codes = [...new Set(reportCodes.flat())];
    const [{ categories }, types] = codes.length > 0
      ? await Promise.all([this.getMetricLabelsAndUnits(codes, organizationId), getMetricTypes(codes, organizationId)])
      : [{ categories: {} }, {} as Record<string, MetricType>];
    return items.map((d, i) => {
      if (!isGenericReport(d)) return d;
      const unranked = reportCodes[i].filter(code => types[code] === 'tracking');
      return orderReportData(withoutRanking(d as any, unranked), categories) as T;
    });
  }

  /**
   * Athletes a team report covers: those with a measurement matching its filters, timeframe and event.
   * Same selection generateTeamReport uses, so consent gates see exactly who the AI would be shown.
   * Runs the measurement query on its own: call it only for a gate, not right before generateTeamReport.
   */
  async getTeamReportAthleteIds(report: Pick<Report, 'organizationId' | 'config'>): Promise<string[]> {
    const config = report.config as ReportConfig;
    const { startDate, endDate } = this.calculateDateRange(config.timeframe);
    const rows = await this.getFilteredMeasurements(
      report.organizationId,
      config.metrics,
      config.filters,
      startDate,
      endDate,
      config.eventId
    );
    return [...new Set(rows.map((r) => r.measurement.userId))];
  }

  /**
   * Generate a team report with team-level aggregations and athlete rankings
   */
  async generateTeamReport(
    reportId: string,
    userId: string,
    /** The route already authorized this caller (resolveReportAccess): skip the organization-membership check */
    accessResolved = false
  ): Promise<TeamReportData> {
    this.metricInfoCache.clear();
    // Get report configuration
    const report = await db
      .select()
      .from(reports)
      .where(eq(reports.id, reportId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!report) {
      throw new Error('Report not found');
    }

    // Validate organization access
    const hasAccess = accessResolved || await this.validateOrganizationAccess(
      userId,
      report.organizationId
    );
    if (!hasAccess) {
      throw new Error('Access denied to this report');
    }

    const config = report.config as ReportConfig;

    // Calculate date range from timeframe
    const { startDate, endDate } = this.calculateDateRange(config.timeframe);

    // Get measurements based on filters (including eventId if specified)
    const measurementData = await this.getFilteredMeasurements(
      report.organizationId,
      config.metrics,
      config.filters,
      startDate,
      endDate,
      config.eventId
    );

    // Get benchmarks for the report
    const benchmarksByMetric = await this.getBenchmarksForReport(
      config.benchmarks,
      report.organizationId,
      reportId
    );

    // Calculate team statistics
    const teamStatistics = await this.calculateTeamStatistics(
      measurementData,
      config.metrics,
      config.benchmarks,
      report.organizationId,
      reportId
    );

    // Get athlete rankings with percentiles and benchmark comparisons
    const athleteRankings = await this.calculateAthleteRankings(
      measurementData,
      config.metrics,
      config.compositeIndex,
      reportId,
      benchmarksByMetric,
      config.includeEventPercentiles,
      report.organizationId
    );

    // Get metric display labels and units
    const { labels: metricLabels, units: metricUnits, formats: metricFormats } = await this.getMetricLabelsAndUnits(config.metrics, report.organizationId);
    const metricExplanations = await getMetricExplanationsMap(
      config.metrics,
      report.organizationId,
    );

    const chartSelection = resolveTeamChartSelection(config);

    // Per-metric direction, computed unconditionally (getMetricInfo memoizes,
    // so this is cheap) so client components — including the public/anonymous
    // report view, which has no authenticated org context to derive this
    // itself — can evaluate tier standing correctly without a client hook.
    const directionInfos = await Promise.all(config.metrics.map(m => this.getMetricInfo(m, report.organizationId)));
    const metricDirections: Record<string, 'higher' | 'lower'> = {};
    // Trends only: unlike metricDirections (sent to the client for tier standing) this may be 'none' (#805)
    const trendDirections: Record<string, 'higher' | 'lower' | 'none'> = {};
    config.metrics.forEach((metric, i) => {
      metricDirections[metric] = directionInfos[i].lowerIsBetter ? 'lower' : 'higher';
      trendDirections[metric] = trendDirection(directionInfos[i]);
    });

    // Build team-average time-series trends when the report opts in (additive; off by default)
    let teamTrends: TeamReportTrends | undefined;
    if (chartSelection.trends) {
      // Reuse the per-athlete benchmark comparisons already computed by
      // calculateAthleteRankings above — tier boundaries don't depend on which
      // athlete's value triggered the evaluation, so any athlete with a
      // comparison for the metric supplies the overlay for the whole team.
      const comparisonsByMetric: Record<string, BenchmarkComparison[]> = {};
      for (const metric of config.metrics) {
        const withComparison = athleteRankings.find(a => a.benchmarkComparisons[metric]?.length);
        comparisonsByMetric[metric] = withComparison?.benchmarkComparisons[metric] ?? [];
      }

      teamTrends = assembleTeamTrends(
        // Reuse measurementData already fetched for teamStatistics — do not re-query.
        measurementData.map(m => ({
          athleteId: m.measurement.userId,
          athleteName: m.user?.fullName || 'Unknown',
          metric: m.measurement.metric,
          date: typeof m.measurement.date === 'string'
            ? m.measurement.date
            : new Date(m.measurement.date).toISOString().split('T')[0],
          value: m.measurement.value,
        })),
        config.metrics,
        trendDirections,
        comparisonsByMetric,
      );
    }

    // Build the team-wide five-number-summary + per-athlete dots for box+swarm
    let teamDistributions: TeamReportDistributions | undefined;
    if (chartSelection.boxSwarm) {
      teamDistributions = {};
      for (const metric of config.metrics) {
        const athletesForMetric = athleteRankings
          .filter(a => a.measurements[metric] !== undefined)
          .map(a => ({ athleteId: a.userId, athleteName: a.userName, value: a.measurements[metric] }));
        const dist = computeTeamDistribution(athletesForMetric);
        // A tracking metric has no better direction, so no distribution (#805)
        if (dist && isRankableMetric(metric, (await this.getMetricInfo(metric, report.organizationId)).metricType)) {
          teamDistributions[metric] = { ...dist, direction: metricDirections[metric] };
        }
      }
      if (Object.keys(teamDistributions).length === 0) teamDistributions = undefined;
    }

    // Human label for the roster cohort (names the group when filters narrow it),
    // matching the individual report's "Where You Stand" caption convention.
    const comparisonLabel = await this.resolveComparisonLabel(report.organizationId, config.filters);

    // Get event context if eventId is specified
    let eventContext: EventContext | undefined;
    if (config.eventId) {
      const event = await db
        .select()
        .from(events)
        .where(eq(events.id, config.eventId))
        .limit(1)
        .then((rows) => rows[0]);

      if (event) {
        eventContext = {
          eventId: event.id,
          eventName: event.name,
          eventDate: event.startDate,
          participantCount: athleteRankings.length,
        };
      }
    }

    const result = {
      reportType: 'team' as const,
      reportConfig: config,
      teamStatistics,
      athleteRankings,
      generatedAt: new Date().toISOString(),
      teamIds: config.filters?.teamIds || [],
      athleteCount: athleteRankings.length,
      metricLabels,
      metricUnits,
      metricFormats,
      metricExplanations,
      metricDirections,
      metricsWithoutResults: config.metrics.filter(m => !teamStatistics.some(s => s.metric === m)),
      eventContext,
      teamTrends,
      teamDistributions,
      comparisonLabel,
    };

    return result;
  }

  /**
   * The automatic result notes (band and note per metric) that generateIndividualReport would show, and the codes of
   * all metrics with a result (banded or not), without the percentiles, trends and charts. For a note save, which only
   * needs to know the metrics and their current band.
   */
  async getCurrentResultNotes(reportId: string, userId: string, athleteId: string): Promise<{ notes: Record<string, MetricResultNote>; resultCodes: string[] }> {
    this.metricInfoCache.clear();
    const [report] = await db.select().from(reports).where(eq(reports.id, reportId)).limit(1);
    if (!report) throw new Error('Report not found');
    if (!(await this.validateOrganizationAccess(userId, report.organizationId))) throw new Error('Access denied to this report');
    const config = report.config as ReportConfig;
    const { startDate, endDate } = this.calculateDateRange(config.timeframe);
    const conditions = [
      eq(measurements.userId, athleteId),
      eq(measurements.organizationId, report.organizationId),
      eq(measurements.isVerified, true),
      gte(measurements.date, startDate),
      lte(measurements.date, endDate),
      inArray(measurements.metric, config.metrics),
      ...(config.eventId ? [eq(measurements.eventId, config.eventId)] : []),
    ];
    const rows = await db.select().from(measurements).where(and(...conditions));
    const bestPerformances: Record<string, number> = {};
    for (const metric of config.metrics) {
      const values = rows.filter((m) => m.metric === metric).map((m) => parseFloat(m.value));
      if (values.length === 0) continue;
      const info = await this.getMetricInfo(metric, report.organizationId);
      bestPerformances[metric] = info.lowerIsBetter ? Math.min(...values) : Math.max(...values);
    }
    const comparisons = await this.getBenchmarkComparisons(athleteId, report.organizationId, reportId, bestPerformances, config);
    return { notes: buildIndividualResultNotes(comparisons), resultCodes: Object.keys(bestPerformances) };
  }

  /**
   * Generate an individual athlete report with percentiles and benchmarks
   */
  async generateIndividualReport(
    reportId: string,
    userId: string,
    athleteId: string,
    /** The route already authorized this caller and pinned athleteId (resolveReportAccess): skip the membership check */
    accessResolved = false
  ): Promise<IndividualReportData> {
    this.metricInfoCache.clear();
    // Get report configuration
    const report = await db
      .select()
      .from(reports)
      .where(eq(reports.id, reportId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!report) {
      throw new Error('Report not found');
    }

    // Validate organization access
    const hasAccess = accessResolved || await this.validateOrganizationAccess(
      userId,
      report.organizationId
    );
    if (!hasAccess) {
      throw new Error('Access denied to this report');
    }

    const config = report.config as ReportConfig;

    // Calculate date range
    const { startDate, endDate } = this.calculateDateRange(config.timeframe);

    const todayYmd = new Date().toISOString().slice(0, 10);

    // Get athlete data
    const athlete = await db
      .select()
      .from(users)
      .where(eq(users.id, athleteId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!athlete) {
      throw new Error('Athlete not found');
    }

    // Get athlete's active teams
    const athleteTeams = await db
      .select({
        teamName: teams.name,
      })
      .from(userTeams)
      .innerJoin(teams, eq(teams.id, userTeams.teamId))
      .where(
        and(
          eq(userTeams.userId, athleteId),
          eq(userTeams.isActive, true)
        )
      );

    const teamNames = athleteTeams.map(t => t.teamName);

    // Get athlete measurements (filter by eventId if specified)
    const measurementConditions = [
      eq(measurements.userId, athleteId),
      eq(measurements.organizationId, report.organizationId),
      eq(measurements.isVerified, true),
      gte(measurements.date, startDate),
      lte(measurements.date, endDate),
      inArray(measurements.metric, config.metrics),
    ];

    if (config.eventId) {
      measurementConditions.push(eq(measurements.eventId, config.eventId));
    }

    const athleteMeasurements = await db
      .select()
      .from(measurements)
      .where(and(...measurementConditions))
      .orderBy(desc(measurements.date));

    // Get best performance for each metric
    const bestPerformances: Record<string, number> = {};
    for (const metric of config.metrics) {
      const metricMeasurements = athleteMeasurements.filter(
        (m) => m.metric === metric
      );
      if (metricMeasurements.length > 0) {
        const metricInfo = await this.getMetricInfo(metric, report.organizationId);
        const values = metricMeasurements.map((m) => parseFloat(m.value));
        bestPerformances[metric] = metricInfo.lowerIsBetter
          ? Math.min(...values)
          : Math.max(...values);
      }
    }

    // Calculate percentiles and team averages against the report's peer cohort
    // (narrowed by config.filters — team/gender/positions — or the whole org when
    // no filters are set). eventId is intentionally NOT passed: the cohort spans
    // all events so the athlete is ranked against every comparable performance.
    const groupComparison = isGroupComparisonOn(config);
    const { percentiles, teamAverages, peerValues } = groupComparison
      ? await this.calculatePercentilesAndAverages(
        athleteId,
        report.organizationId,
        config.metrics,
        bestPerformances,
        startDate,
        endDate,
        undefined, // eventId intentionally not passed - cohort spans all events
        config.filters
      )
      : { percentiles: {}, teamAverages: {}, peerValues: {} };

    // Calculate event percentiles if requested (also a group comparison)
    let eventPercentiles: Record<string, number> | undefined;
    if (groupComparison && config.includeEventPercentiles && config.eventId) {
      const { percentiles: evtPercentiles } = await this.calculateEventPercentiles(
        athleteId,
        config.eventId,
        config.metrics,
        bestPerformances,
        report.organizationId
      );
      eventPercentiles = evtPercentiles;
    }

    // Get benchmark comparisons
    const benchmarkComparisons = await this.getBenchmarkComparisons(
      athleteId,
      report.organizationId,
      reportId,
      bestPerformances,
      config
    );

    const chartSelection = resolveChartSelection(config);

    // Build time-series trends when the report opts in (additive; off by default)
    let trends: ReportTrends | undefined;
    if (chartSelection.trends) {
      const directions: Record<string, 'higher' | 'lower' | 'none'> = {};
      // getMetricInfo memoizes, but a selected metric with no measurements in
      // range was not pre-warmed by the bestPerformances loop above — resolve
      // any remaining cold lookups concurrently instead of serially.
      const infos = await Promise.all(config.metrics.map(m => this.getMetricInfo(m, report.organizationId)));
      config.metrics.forEach((metric, i) => {
        // A tracking metric has no better direction (#805): no cue, no personal best, a neutral change
        directions[metric] = trendDirection(infos[i]);
      });
      trends = assembleTrends(
        athleteMeasurements.map(m => ({
          metric: m.metric,
          date: typeof m.date === 'string' ? m.date : new Date(m.date).toISOString().split('T')[0],
          value: m.value,
        })),
        config.metrics,
        directions,
        benchmarkComparisons,
      );
    }

    let distributions: ReportDistributions | undefined;
    if (chartSelection.distribution) {
      distributions = {};
      for (const metric of config.metrics) {
        const athleteValue = bestPerformances[metric];
        if (athleteValue === undefined) continue;
        const dist = computeDistribution(peerValues[metric] ?? [], athleteValue);
        if (dist) {
          // getMetricInfo memoizes (warmed by the bestPerformances loop), so this
          // is a cache hit; direction lets the histogram annotate the "better" side.
          const info = await this.getMetricInfo(metric, report.organizationId);
          if (!isRankableMetric(metric, info.metricType)) continue;
          distributions[metric] = { ...dist, direction: info.lowerIsBetter ? 'lower' : 'higher' };
        }
      }
      if (Object.keys(distributions).length === 0) distributions = undefined;
    }

    // Latest in-window sprint F-V profile, when selected. Gated on the
    // sprint-FV feature flag (site + org, fails closed) so a report can't
    // surface F-V data for an org that has the module off.
    let fvProfile: ReportFvProfile | undefined;
    let fvProfileUnverified: boolean | undefined;
    if (chartSelection.fvProfile) {
      const flag = await checkSprintFvEnabled(report.organizationId);
      if (flag.enabled) {
        const { profiles } = await sprintFvService.listByOrganization(report.organizationId, {
          userId: athleteId,
          dateFrom: startDate,
          dateTo: endDate,
          // shortcut: not the default page of 50, so unverified profiles cannot hide an older verified one;
          // filter in SQL if one athlete ever nears this many
          limit: 10_000,
        });
        // A profile is fitted from splits and a body weight: every source must still exist and be verified
        const sourceIds = profiles.flatMap(p => [...p.sourceMeasurementIds, ...(p.weightMeasurementId ? [p.weightMeasurementId] : [])]);
        const verified = new Set(sourceIds.length === 0 ? [] : (await db
          .select({ id: measurements.id })
          .from(measurements)
          .where(and(inArray(measurements.id, sourceIds), eq(measurements.isVerified, true)))).map(m => m.id));
        const verifiedProfiles = profiles.filter(p =>
          p.sourceMeasurementIds.every(id => verified.has(id)) && (!p.weightMeasurementId || verified.has(p.weightMeasurementId)));
        const latest = pickLatestInWindow(verifiedProfiles, startDate, endDate);
        if (latest) fvProfile = toReportFvProfile(latest);
        if (profiles.length > 0 && verifiedProfiles.length === 0) fvProfileUnverified = true;
      }
    }

    // Device-imported dash runs in the report window, when selected. Not limited to config.metrics: a run's
    // gates span several DASH_* codes. Slimmed because the payload is frozen into public snapshots.
    let sprintRunMeasurements: SprintRunMeasurement[] | undefined;
    let sprintRunsCapped: boolean | undefined;
    let sprintRunsFrom: string | undefined;
    if (chartSelection.sprintRuns) {
      const runConditions = [
        eq(measurements.userId, athleteId),
        eq(measurements.organizationId, report.organizationId),
        eq(measurements.isVerified, true),
        gte(measurements.date, startDate),
        lte(measurements.date, endDate),
        like(measurements.metric, 'DASH\\_%'),
      ];
      if (config.eventId) runConditions.push(eq(measurements.eventId, config.eventId));
      const runRows = await db
        .select({
          metric: measurements.metric,
          value: measurements.value,
          date: measurements.date,
          isVerified: measurements.isVerified,
          organizationId: measurements.organizationId,
          importBatchId: measurements.importBatchId,
          notes: measurements.notes,
          calculationMetadata: measurements.calculationMetadata,
        })
        .from(measurements)
        .where(and(...runConditions))
        // Deterministic, as for the fly rows: newest date first, a run's rows together, so the cap always cuts at the
        // same row and only the last run kept can lose rows
        .orderBy(desc(measurements.date), sql`${measurements.calculationMetadata}->>'runId'`, measurements.id)
        // One row over the cap tells a full window from a capped one
        .limit(REPORT_SPRINT_RUN_ROW_CAP + 1);
      if (runRows.length > 0) {
        sprintRunsCapped = runRows.length > REPORT_SPRINT_RUN_ROW_CAP;
        const kept = runRows.slice(0, REPORT_SPRINT_RUN_ROW_CAP);
        if (sprintRunsCapped) sprintRunsFrom = kept[kept.length - 1].date;
        sprintRunMeasurements = kept.map(toReportSprintRunRow);
      }
    }

    // Fly drills in the report window, when selected: own query and cap, separate from the dash rows. A Flying 20
    // comes as its FLY20_TIME drill plus its two split legs (isSplit), one runId. Flies derived from dash gates
    // (FLY10s and FLY20_TIME) are dropped here, since the slim rows do not carry calculationMetadata.
    // Known limit (accepted, no backfill): derivedFrom only marks imports since #791; dash-derived flies imported
    // before it carry no marker and are served as standalone device flies, so those days can count a fly twice.
    let flyRunMeasurements: FlyRunMeasurement[] | undefined;
    let flyRunsCapped: boolean | undefined;
    let flyRunsFrom: string | undefined;
    if (chartSelection.flyRuns) {
      const flyConditions = [
        eq(measurements.userId, athleteId),
        eq(measurements.organizationId, report.organizationId),
        eq(measurements.isVerified, true),
        gte(measurements.date, startDate),
        lte(measurements.date, endDate),
        inArray(measurements.metric, [...Object.keys(FLY10_RUN_IN_YD), MetricCodes.FLY10M_TIME, MetricCodes.FLY20_TIME]),
        sql`(${measurements.calculationMetadata}->>'derivedFrom') IS NULL`,
      ];
      if (config.eventId) flyConditions.push(eq(measurements.eventId, config.eventId));
      const flyRows = await db
        .select({
          metric: measurements.metric,
          value: measurements.value,
          date: measurements.date,
          isVerified: measurements.isVerified,
          organizationId: measurements.organizationId,
          importBatchId: measurements.importBatchId,
          importSource: measurements.importSource,
          notes: measurements.notes,
          calculationMetadata: measurements.calculationMetadata,
        })
        .from(measurements)
        .where(and(...flyConditions))
        // Deterministic, so the cap always cuts at the same row: newest date first, a run's rows together. The cap
        // can still cut inside a Flying 20 run (by design: no run-aware cap), so readers must tolerate a run with
        // a row missing.
        .orderBy(desc(measurements.date), sql`${measurements.calculationMetadata}->>'runId'`, measurements.id)
        .limit(REPORT_FLY_RUN_ROW_CAP + 1);
      if (flyRows.length > 0) {
        flyRunsCapped = flyRows.length > REPORT_FLY_RUN_ROW_CAP;
        const kept = flyRows.slice(0, REPORT_FLY_RUN_ROW_CAP);
        if (flyRunsCapped) flyRunsFrom = kept[kept.length - 1].date;
        flyRunMeasurements = kept.map(toReportFlyRunRow);
      }
    }

    // Form reviews the coach opted into the report (AM-FEAT-035): shown under the runs sections, so only when one is selected
    let runMedia: ReportRunMedia[] | undefined;
    if (chartSelection.sprintRuns || chartSelection.flyRuns) {
      const [viewer] = await db.select({ id: users.id, isSiteAdmin: users.isSiteAdmin }).from(users).where(eq(users.id, userId)).limit(1);
      const media = viewer ? await loadReportRunMedia(viewer, athleteId, report.organizationId, startDate, endDate) : [];
      if (media.length > 0) runMedia = media;
    }

    // Human label for the peer cohort (names the group in the "Where You Stand"
    // caption). Undefined when no filter narrows the cohort → frontend says "your group".
    const comparisonLabel = groupComparison
      ? await this.resolveComparisonLabel(report.organizationId, config.filters)
      : undefined;

    const athletePerformance: AthletePerformance = {
      userId: athlete.id,
      userName: athlete.fullName,
      gender: athlete.gender || undefined,
      positions: athlete.positions || undefined,
      age: currentAge(athlete.birthDate, athlete.birthYear) ?? undefined,
      shareBlockedUnder13: isUnder13OrUnknownDob(athlete.birthDate),
      sports: athlete.sports || undefined,
      teams: teamNames.length > 0 ? teamNames : undefined,
      measurements: bestPerformances,
      percentiles,
      eventPercentiles,
      teamAverages,
      benchmarkComparisons,
      // The stored notes are about the configured athlete: a report shared with (or generated for) another must not carry them
      ...resolveResultNotes(
        buildIndividualResultNotes(benchmarkComparisons),
        (config as { athleteId?: string }).athleteId === athleteId ? report.resultNotes : null,
        Object.keys(bestPerformances),
      ),
      // Age when the results were taken: the end of the report window, not today (an athlete who was 15 then is still shown the line)
      resultNotesGrowthLine: isUnder16(athlete.birthDate, endDate < todayYmd ? endDate : todayYmd),
    };

    // Get metric display labels and units
    const { labels: metricLabels, units: metricUnits, formats: metricFormats } = await this.getMetricLabelsAndUnits(config.metrics, report.organizationId);
    const metricExplanations = await getMetricExplanationsMap(
      config.metrics,
      report.organizationId,
    );

    // Get event context if eventId is specified
    let eventContext: EventContext | undefined;
    if (config.eventId) {
      const event = await db
        .select()
        .from(events)
        .where(eq(events.id, config.eventId))
        .limit(1)
        .then((rows) => rows[0]);

      if (event) {
        // Count total participants in the event
        const participantCount = await db
          .select({ count: sql<number>`count(distinct ${measurements.userId})` })
          .from(measurements)
          .where(and(eq(measurements.eventId, config.eventId), eq(measurements.isVerified, true)))
          .then((rows) => rows[0]?.count || 0);

        eventContext = {
          eventId: event.id,
          eventName: event.name,
          eventDate: event.startDate,
          participantCount,
        };
      }
    }

    return {
      reportType: 'individual',
      reportConfig: config,
      athlete: athletePerformance,
      generatedAt: new Date().toISOString(),
      metricLabels,
      metricUnits,
      metricFormats,
      metricExplanations,
      metricsWithoutResults: config.metrics.filter(m => bestPerformances[m] === undefined),
      eventContext,
      trends,
      distributions,
      fvProfile,
      fvProfileUnverified,
      sprintRunMeasurements,
      flyRunMeasurements,
      sprintRunsCapped,
      sprintRunsFrom,
      flyRunsCapped,
      flyRunsFrom,
      runMedia,
      comparisonLabel,
    };
  }

  /**
   * Calculate composite index from weighted metrics
   */
  calculateCompositeIndex(
    athletePerformances: Record<string, number>,
    weights: Record<string, number>,
    percentiles: Record<string, number>
  ): number {
    let totalWeight = 0;
    let weightedSum = 0;

    for (const [metric, weight] of Object.entries(weights)) {
      // MQ ordinal scores never feed peer-based composites (AM-FEAT-015 D7)
      if (isPeerComparisonExcludedMetric(metric)) continue;
      if (percentiles[metric] !== undefined) {
        totalWeight += weight;
        weightedSum += percentiles[metric] * weight;
      }
    }

    return totalWeight > 0 ? weightedSum / totalWeight : 0;
  }

  /**
   * Calculate percentiles and team averages for an athlete's performances
   */
  async calculatePercentilesAndAverages(
    athleteId: string,
    organizationId: string,
    metrics: string[],
    athletePerformances: Record<string, number>,
    startDate: string,
    endDate: string,
    eventId?: string,
    filters?: ReportFilters
  ): Promise<{ percentiles: Record<string, number>; teamAverages: Record<string, number>; peerValues: Record<string, number[]> }> {
    const percentiles: Record<string, number> = {};
    const teamAverages: Record<string, number> = {};
    const peerValues: Record<string, number[]> = {};

    // Peer cohort = org athletes narrowed by the report's filters (team / gender /
    // positions). With no filters this is the whole org (unchanged behavior). One
    // query for all metrics; grouped per metric below. This peer set feeds the
    // percentile, team average, AND the distribution, so they stay consistent.
    const cohortMeasurements = await this.getFilteredMeasurements(
      organizationId,
      metrics,
      filters,
      startDate,
      endDate,
      eventId
    );

    for (const metric of metrics) {
      // MQ ordinal scores are excluded from peer percentiles/averages (AM-FEAT-015 D7)
      if (athletePerformances[metric] === undefined || isPeerComparisonExcludedMetric(metric)) {
        continue;
      }

      // Get best performance per athlete within the cohort
      const athleteBestMap = new Map<string, number>();
      const metricInfo = await this.getMetricInfo(metric, organizationId);

      for (const r of cohortMeasurements) {
        if (r.measurement.metric !== metric) continue;
        const value = parseFloat(r.measurement.value);
        const userId = r.measurement.userId;
        const current = athleteBestMap.get(userId);

        if (current === undefined) {
          athleteBestMap.set(userId, value);
        } else {
          if (metricInfo.lowerIsBetter) {
            if (value < current) athleteBestMap.set(userId, value);
          } else {
            if (value > current) athleteBestMap.set(userId, value);
          }
        }
      }

      const allValues = Array.from(athleteBestMap.values());

      if (allValues.length > 0) {
        const athleteValue = athletePerformances[metric];

        // Calculate team average (using best performance per athlete, same as team reports)
        teamAverages[metric] = mean(allValues);

        // A tracking metric has no better direction: an average, but no rank or peer distribution (#805)
        if (!isRankableMetric(metric, metricInfo.metricType)) continue;

        // Calculate percentile rank (returns 0-1, so multiply by 100)
        // For "lower is better" metrics, invert the percentile
        const rank = quantileRank(allValues, athleteValue) * 100;
        percentiles[metric] = metricInfo.lowerIsBetter ? 100 - rank : rank;

        // Expose the per-metric peer best-values (EXCLUDING the focal athlete by
        // id) so callers (e.g. distributions) reuse this peer set without a second
        // query, and the athlete is never counted among their own peers — correct
        // even when an event filter makes the athlete's shown value differ from
        // their org-wide best.
        peerValues[metric] = Array.from(athleteBestMap.entries())
          .filter(([userId]) => userId !== athleteId)
          .map(([, value]) => value);
      }
    }

    return { percentiles, teamAverages, peerValues };
  }

  /**
   * Calculate event-specific percentiles (compare athlete to event participants only)
   */
  async calculateEventPercentiles(
    athleteId: string,
    eventId: string,
    metrics: string[],
    athletePerformances: Record<string, number>,
    organizationId?: string
  ): Promise<{ percentiles: Record<string, number> }> {
    const percentiles: Record<string, number> = {};

    for (const metric of metrics) {
      // MQ ordinal scores are excluded from peer percentiles (AM-FEAT-015 D7)
      if (athletePerformances[metric] === undefined || isPeerComparisonExcludedMetric(metric)) {
        continue;
      }
      const metricInfo = await this.getMetricInfo(metric, organizationId);
      // A tracking metric has no better direction, so no rank (#805)
      if (!isRankableMetric(metric, metricInfo.metricType)) continue;

      // Get all measurements for this metric in the event
      const eventMeasurements = await db
        .select({
          value: measurements.value,
          userId: measurements.userId,
        })
        .from(measurements)
        .where(
          and(
            eq(measurements.eventId, eventId),
            eq(measurements.metric, metric),
            eq(measurements.isVerified, true)
          )
        );

      // Get best performance per athlete in the event
      const athleteBestMap = new Map<string, number>();

      for (const m of eventMeasurements) {
        const value = parseFloat(m.value);
        const current = athleteBestMap.get(m.userId);

        if (current === undefined) {
          athleteBestMap.set(m.userId, value);
        } else {
          if (metricInfo.lowerIsBetter) {
            if (value < current) athleteBestMap.set(m.userId, value);
          } else {
            if (value > current) athleteBestMap.set(m.userId, value);
          }
        }
      }

      const allValues = Array.from(athleteBestMap.values());

      if (allValues.length > 0) {
        const athleteValue = athletePerformances[metric];

        // Calculate percentile rank within event participants
        const rank = quantileRank(allValues, athleteValue) * 100;
        percentiles[metric] = metricInfo.lowerIsBetter ? 100 - rank : rank;
      }
    }

    return { percentiles };
  }

  /**
   * Get benchmark comparisons for an athlete.
   * Called once per individual report (not per athlete in team reports —
   * team reports use calculateAthleteRankings with pre-fetched benchmarksByMetric).
   */
  async getBenchmarkComparisons(
    athleteId: string,
    organizationId: string,
    reportId: string,
    athletePerformances: Record<string, number>,
    reportConfig: ReportConfig
  ): Promise<Record<string, BenchmarkComparison[]>> {
    const comparisons: Record<string, BenchmarkComparison[]> = {};

    // Get athlete details for filtering
    const athlete = await db
      .select()
      .from(users)
      .where(eq(users.id, athleteId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!athlete) {
      return comparisons;
    }

    // Get report-specific user-defined benchmarks
    const userDefinedBenchmarks = await db
      .select()
      .from(reportBenchmarks)
      .where(eq(reportBenchmarks.reportId, reportId));

    // Get selected site benchmark IDs from report config
    const selectedSiteBenchmarkIds = reportConfig.benchmarks?.site || [];

    // Site benchmarks are global data, so no per-organization enablement row is required: the wizard's
    // benchmark-set mode selects ids that have none (sets use opt-out visibility)
    let siteBenchmarksList: Array<{ benchmark: typeof siteBenchmarks.$inferSelect }> = [];
    if (selectedSiteBenchmarkIds.length > 0) {
      siteBenchmarksList = await db
        .select({
          benchmark: siteBenchmarks,
        })
        .from(siteBenchmarks)
        .leftJoin(
          organizationBenchmarks,
          and(
            eq(organizationBenchmarks.benchmarkId, siteBenchmarks.id),
            eq(organizationBenchmarks.benchmarkType, 'site'),
            eq(organizationBenchmarks.organizationId, organizationId)
          )
        )
        .where(
          and(
            eq(siteBenchmarks.isActive, true),
            inArray(siteBenchmarks.id, selectedSiteBenchmarkIds),
            // No row = visible (set opt-out model); an explicit disable still hides it
            or(isNull(organizationBenchmarks.id), eq(organizationBenchmarks.isEnabled, true))
          )
        );
    }

    // Get selected custom benchmark IDs from report config
    const selectedCustomBenchmarkIds = reportConfig.benchmarks?.custom || [];

    // Get custom benchmarks for this organization AND selected in the report
    let customBenchmarksList: Array<{ benchmark: typeof customBenchmarks.$inferSelect }> = [];
    if (selectedCustomBenchmarkIds.length > 0) {
      customBenchmarksList = await db
        .select({
          benchmark: customBenchmarks,
        })
        .from(customBenchmarks)
        .innerJoin(
          organizationBenchmarks,
          and(
            eq(organizationBenchmarks.benchmarkId, customBenchmarks.id),
            eq(organizationBenchmarks.benchmarkType, 'custom'),
            eq(organizationBenchmarks.organizationId, organizationId),
            eq(organizationBenchmarks.isEnabled, true)
          )
        )
        .where(
          and(
            eq(customBenchmarks.organizationId, organizationId),
            eq(customBenchmarks.isActive, true),
            inArray(customBenchmarks.id, selectedCustomBenchmarkIds)
          )
        );
    }

    // Collect all benchmarks from all sources for unified processing.
    // Tag each with _source so tier group map keys are namespaced by table,
    // preventing theoretical cross-table tierGroupId collisions.
    // userDefinedBenchmarks (from reportBenchmarks table) don't have tier fields —
    // accessing .tierGroupId yields undefined, falling through to single-value path.
    const allBenchmarks: any[] = [
      ...userDefinedBenchmarks.map(b => ({ ...b, _source: 'report' })),
      ...siteBenchmarksList.map(({ benchmark }) => ({ ...benchmark, _source: 'site' })),
      ...customBenchmarksList.map(({ benchmark }) => ({ ...benchmark, _source: 'custom' })),
    ];

    // Collect tier group IDs and fetch all sibling tiers for distance-to-next calculation
    const tierGroupIds = [...new Set(
      allBenchmarks
        .filter(b => b.tierGroupId)
        .map(b => b.tierGroupId as string)
    )];

    // Build a map of source:tierGroupId -> all tiers in that group (sorted by tierOrder)
    const tierGroupMap = new Map<string, typeof allBenchmarks>();
    if (tierGroupIds.length > 0) {
      // Fetch all tiers from both tables in parallel
      const [siteTierRows, customTierRows] = await Promise.all([
        db.select().from(siteBenchmarks).where(and(
          inArray(siteBenchmarks.tierGroupId, tierGroupIds),
          eq(siteBenchmarks.isActive, true)
        )),
        db.select().from(customBenchmarks).where(and(
          inArray(customBenchmarks.tierGroupId, tierGroupIds),
          eq(customBenchmarks.isActive, true)
        )),
      ]);

      for (const tier of siteTierRows) {
        if (!tier.tierGroupId) continue;
        const key = `site:${tier.tierGroupId}`;
        const group = tierGroupMap.get(key) || [];
        group.push(tier);
        tierGroupMap.set(key, group);
      }

      for (const tier of customTierRows) {
        if (!tier.tierGroupId) continue;
        const key = `custom:${tier.tierGroupId}`;
        const group = tierGroupMap.get(key) || [];
        group.push(tier);
        tierGroupMap.set(key, group);
      }

      // Sort each group by tierOrder
      for (const [, tiers] of tierGroupMap) {
        tiers.sort((a, b) => (a.tierOrder || 0) - (b.tierOrder || 0));
      }
    }

    // Track which tier groups we've already processed per metric (avoid duplicate entries)
    const processedTierGroups = new Set<string>();

    // Process all benchmarks
    for (const [metricCode, athleteValue] of Object.entries(athletePerformances)) {
      comparisons[metricCode] = [];
      processedTierGroups.clear();

      for (const benchmark of allBenchmarks) {
        if (benchmark.metricCode !== metricCode) continue;
        // Note: we intentionally do NOT filter by benchmarkMatchesAthlete() here.
        // This applies to ALL benchmarks (both tier and single-value).
        // These benchmarks were explicitly selected by the user for this report,
        // so they should always appear regardless of athlete attribute filters
        // (gender, age, position). This means a coach may see a "Males 18+"
        // benchmark on a female athlete's report if they selected it — this is
        // a deliberate design choice: user selection overrides demographic filters.

        // Tier/range benchmark — use source-namespaced key to avoid cross-table collisions
        const tierMapKey = benchmark.tierGroupId ? `${benchmark._source}:${benchmark.tierGroupId}` : null;
        if (tierMapKey && tierGroupMap.has(tierMapKey)) {
          // Only process each tier group once per metric
          const groupKey = `${metricCode}:${tierMapKey}`;
          if (processedTierGroups.has(groupKey)) continue;
          processedTierGroups.add(groupKey);

          const allTiers = tierGroupMap.get(tierMapKey)!;
          const tierComparison = await this.evaluateTierBenchmark(
            athleteValue,
            metricCode,
            allTiers,
            organizationId
          );
          if (tierComparison) {
            comparisons[metricCode].push(tierComparison);
          }
          continue;
        }

        // Single-value benchmark (existing behavior)
        if (!benchmark.benchmarkValue) continue;
        const comparison = this.createBenchmarkComparison(
          benchmark.name,
          parseFloat(benchmark.benchmarkValue),
          athleteValue,
          benchmark.comparisonOperator
        );
        comparisons[metricCode].push(comparison);
      }
    }

    return comparisons;
  }

  /**
   * Create a public snapshot of a report
   */
  async createSnapshot(
    reportId: string,
    userId: string,
    expirationDays: number = 30
  ): Promise<ReportSnapshot> {
    // Get report
    const report = await db
      .select()
      .from(reports)
      .where(eq(reports.id, reportId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!report) {
      throw new Error('Report not found');
    }

    // Validate access
    const hasAccess = await this.validateOrganizationAccess(
      userId,
      report.organizationId
    );
    if (!hasAccess) {
      throw new Error('Access denied to this report');
    }

    // Generate report data. snapshotData is built from the generators below, never from the raw reports row,
    // so coachNotes cannot reach snapshots or public links (tests/integration/report-coach-notes.test.ts).
    let snapshotData: TeamReportData | IndividualReportData | { reportType: 'eval'; model: unknown; orgBranding?: unknown };
    if (report.reportType === 'eval') {
      // AM-FEAT-019: an eval report snapshots its frozen model; it never goes through the individual generator
      const model = (report.config as any)?.model;
      if (!model) throw new Error('Eval report has no saved model');
      snapshotData = { reportType: 'eval', model };
    } else if (report.reportType === 'team') {
      snapshotData = await this.generateTeamReport(reportId, userId);
    } else {
      // For individual reports, we need an athleteId
      // This should be passed in the config or as a parameter
      const config = report.config as ReportConfig;
      const athleteId = (config as any).athleteId;
      if (!athleteId) {
        throw new Error('Athlete ID required for individual report');
      }
      snapshotData = await this.generateIndividualReport(
        reportId,
        userId,
        athleteId
      );
    }

    // Embed org branding so the public report page can display org-specific tagline
    const org = await db
      .select({ name: organizations.name, brandTagline: organizations.brandTagline })
      .from(organizations)
      .where(eq(organizations.id, report.organizationId))
      .limit(1)
      .then((rows) => rows[0]);

    snapshotData = {
      ...snapshotData,
      orgBranding: {
        orgName: org?.name ?? null,
        tagline: org?.brandTagline ?? null,
      },
    };

    // Coach notes are merged live into public links, so only the automatic notes are frozen: COPPA deletion clears
    // reports.result_notes but does not rewrite snapshots.
    if ('athlete' in snapshotData) {
      const { unratedNotes: _live, ...athlete } = snapshotData.athlete;
      snapshotData = { ...snapshotData, athlete: { ...athlete, resultNotes: applyResultNoteOverrides(athlete.resultNotes, null) } };
    }

    // AM-FEAT-035: the coach's opted-in video links are frozen into the snapshot. Kinograms are not: their image route
    // needs a signed-in viewer, so image-only items are dropped.
    const withMedia = snapshotData as { runMedia?: ReportRunMedia[] };
    if (withMedia.runMedia) {
      withMedia.runMedia = withMedia.runMedia.filter(m => m.videoUrl).map(m => ({ ...m, hasImage: false }));
    }
    // defense in depth for the measurement mediaUrl keys
    snapshotData = stripMediaUrlDeep(snapshotData);

    // shareBlockedUnder13 is a coach-UI flag derived from the date of birth; never freeze it into a public snapshot
    // Known snapshot paths carrying this flag: snapshotData.athlete and snapshotData.athletes[]. If a new snapshot
    // shape embeds athletes elsewhere, extend this strip; the integration test's JSON.stringify assertion is the safety net.
    const snapshotAthletes = snapshotData as any;
    const athletesArray: any[] = [snapshotAthletes.athlete, ...(snapshotAthletes.athletes ?? [])];
    for (const a of athletesArray) if (a) delete (a as any).shareBlockedUnder13;

    // Generate secure token
    const publicToken = nanoid(21);

    // Calculate expiration
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + expirationDays);

    // COPPA: detect minor athlete data at snapshot creation time.
    // IMPORTANT: use isMinor field (set at registration based on birthDate) —
    // NOT current age — because we need age-at-collection, not current age.
    // containsMinorData is immutable; consent withdrawal can later set publicAccessRestricted.
    let containsMinorData = false;
    if (report.reportType === 'eval') {
      containsMinorData = await isEvalSnapshotRestricted(
        (report.config as any)?.athleteId,
        (snapshotData as any).model?.eventDate
      );
    } else {
      try {
        const data = snapshotData as any;
        const athleteIds: string[] = [];

        // Collect athlete IDs from team or individual report
        if (report.reportType === 'individual') {
          const config = report.config as any;
          if (config?.athleteId) athleteIds.push(config.athleteId);
        } else if (data?.athleteRankings) {
          for (const a of data.athleteRankings) {
            if (a?.userId) athleteIds.push(a.userId);
          }
        }

        if (athleteIds.length > 0) {
          const minorCheck = await db
            .select({ isMinor: users.isMinor })
            .from(users)
            .where(inArray(users.id, athleteIds));
          containsMinorData = minorCheck.some(u => u.isMinor === true);
        }
      } catch (err) {
        // Fail-closed: if we can't determine whether the snapshot contains minor
        // data, conservatively restrict public access. Better to over-restrict
        // than to expose COPPA-protected data publicly.
        console.error('[COPPA] Failed to check minor data in snapshot:', err);
        containsMinorData = true;
      }
    }

    // Create snapshot
    const [snapshot] = await db
      .insert(reportSnapshots)
      .values({
        reportId,
        publicToken,
        snapshotData: snapshotData as any,
        createdBy: userId,
        expiresAt,
        isActive: true,
        viewCount: 0,
        containsMinorData,
        publicAccessRestricted: containsMinorData,
      })
      .returning();

    return snapshot;
  }

  /**
   * Get a public snapshot by token
   */
  async getPublicSnapshot(token: string): Promise<ReportSnapshot | null> {
    const snapshot = await db
      .select()
      .from(reportSnapshots)
      .where(eq(reportSnapshots.publicToken, token))
      .limit(1)
      .then((rows) => rows[0]);

    if (!snapshot) {
      return null;
    }

    // Check if snapshot is active and not expired
    if (!snapshot.isActive || snapshot.revokedAt) {
      throw new Error('Snapshot has been revoked');
    }

    if (new Date() > new Date(snapshot.expiresAt)) {
      throw new Error('Snapshot has expired');
    }

    // Increment view count
    await db
      .update(reportSnapshots)
      .set({
        viewCount: snapshot.viewCount + 1,
        lastViewedAt: new Date(),
      })
      .where(eq(reportSnapshots.id, snapshot.id));

    return {
      ...snapshot,
      viewCount: snapshot.viewCount + 1,
    };
  }

  /**
   * Revoke a snapshot
   */
  async revokeSnapshot(
    snapshotId: string,
    userId: string
  ): Promise<void> {
    const snapshot = await db
      .select()
      .from(reportSnapshots)
      .where(eq(reportSnapshots.id, snapshotId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!snapshot) {
      throw new Error('Snapshot not found');
    }

    // Get report to validate access
    const report = await db
      .select()
      .from(reports)
      .where(eq(reports.id, snapshot.reportId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!report) {
      throw new Error('Report not found');
    }

    const hasAccess = await this.validateOrganizationAccess(
      userId,
      report.organizationId
    );
    if (!hasAccess) {
      throw new Error('Access denied');
    }

    // Revoke snapshot
    await db
      .update(reportSnapshots)
      .set({
        isActive: false,
        revokedAt: new Date(),
        revokedBy: userId,
      })
      .where(eq(reportSnapshots.id, snapshotId));
  }

  // Private helper methods

  private calculateDateRange(timeframe: TimeframeConfig): {
    startDate: string;
    endDate: string;
  } {
    const now = new Date();
    let startDate: Date;
    let endDate: Date = now;

    if (timeframe.type === 'custom') {
      startDate = new Date(timeframe.customStart!);
      return {
        startDate: startDate.toISOString().split('T')[0],
        endDate: new Date(timeframe.customEnd!).toISOString().split('T')[0],
      };
    }

    switch (timeframe.preset) {
      case 'season':
        // Current season (assume Sep-May for academic year)
        const month = now.getMonth();
        if (month >= 8) {
          // Sep-Dec: current year season
          startDate = new Date(now.getFullYear(), 8, 1);
        } else {
          // Jan-Aug: previous year season
          startDate = new Date(now.getFullYear() - 1, 8, 1);
        }
        break;
      case 'year':
        startDate = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
        break;
      case 'all_time':
      default:
        startDate = new Date('2000-01-01');
        // For all_time, include future dates
        endDate = new Date('2099-12-31');
        break;
    }

    return {
      startDate: startDate.toISOString().split('T')[0],
      endDate: endDate.toISOString().split('T')[0],
    };
  }

  private async getFilteredMeasurements(
    organizationId: string,
    metrics: string[],
    filters: ReportFilters | undefined,
    startDate: string,
    endDate: string,
    eventId?: string
  ) {
    let whereConditions = [
      eq(measurements.organizationId, organizationId),
      eq(measurements.isVerified, true),
      inArray(measurements.metric, metrics),
      gte(measurements.date, startDate),
      lte(measurements.date, endDate),
    ];

    // Apply event filter (when specified, ONLY include event measurements)
    if (eventId) {
      whereConditions.push(eq(measurements.eventId, eventId));
    }

    // Apply team filter
    if (filters?.teamIds && filters.teamIds.length > 0) {
      whereConditions.push(countsForTeams(organizationId, filters.teamIds));
    }

    // Get measurements with user data for filtering
    const results = await db
      .select({
        measurement: measurements,
        user: users,
      })
      .from(measurements)
      .leftJoin(users, eq(measurements.userId, users.id))
      .where(and(...whereConditions));

    // Filter by gender and positions
    let filteredResults = results;

    if (filters?.gender) {
      filteredResults = filteredResults.filter(
        (r) => r.user?.gender === filters.gender
      );
    }

    if (filters?.positions && filters.positions.length > 0) {
      filteredResults = filteredResults.filter((r) =>
        r.user?.positions?.some((p) => filters.positions!.includes(p))
      );
    }

    return filteredResults;
  }

  private async calculateTeamStatistics(
    measurementData: any[],
    metrics: string[],
    benchmarkConfig: ReportConfig['benchmarks'],
    organizationId: string,
    reportId: string
  ): Promise<TeamStatistics[]> {
    const stats: TeamStatistics[] = [];

    // Fetch all relevant benchmarks
    const benchmarksByMetric = await this.getBenchmarksForReport(
      benchmarkConfig,
      organizationId,
      reportId
    );

    // Pre-fetch all metric configs to warm the cache and avoid N+1 queries
    await Promise.all(metrics.map(m => this.getMetricInfo(m, organizationId)));

    // Performance optimization: Pre-group measurements by metric to avoid O(n×m) complexity
    // This reduces from O(n×m) to O(n+m) where n=measurements, m=metrics
    const measurementsByMetric = new Map<string, typeof measurementData>();
    for (const item of measurementData) {
      const metricCode = item.measurement.metric;
      if (!measurementsByMetric.has(metricCode)) {
        measurementsByMetric.set(metricCode, []);
      }
      measurementsByMetric.get(metricCode)!.push(item);
    }

    for (const metric of metrics) {
      // Get metric configuration to determine lowerIsBetter (from cache)
      const metricInfo = await this.getMetricInfo(metric, organizationId);

      // Get only measurements for this specific metric (already filtered)
      const metricMeasurements = measurementsByMetric.get(metric) || [];

      // Group measurements by athlete to get best performance per athlete
      // This ensures each athlete contributes equally to statistics regardless of test frequency
      const athleteBestPerformances = new Map<string, { value: number; userName: string; units: string }>();

      for (const item of metricMeasurements) {
        const value = parseFloat(item.measurement.value);
        if (isNaN(value)) continue;

        const userId = item.measurement.userId;
        const userName = item.user?.fullName || 'Unknown';
        const units = item.measurement.units;

        if (!athleteBestPerformances.has(userId)) {
          // First measurement for this athlete
          athleteBestPerformances.set(userId, { value, userName, units });
        } else {
          // Update with best performance (userName updated to match best measurement)
          const current = athleteBestPerformances.get(userId)!;
          const shouldUpdate = metricInfo.lowerIsBetter
            ? value < current.value
            : value > current.value;

          if (shouldUpdate) {
            athleteBestPerformances.set(userId, { value, userName, units });
          }
        }
      }

      if (athleteBestPerformances.size === 0) {
        continue;
      }

      // Extract aggregated values (one per athlete)
      const aggregatedPerformances = Array.from(athleteBestPerformances.entries()).map(
        ([userId, perf]) => ({
          userId,
          userName: perf.userName,
          value: perf.value,
          units: perf.units,
        })
      );

      const values = aggregatedPerformances.map((p) => p.value);

      // Explicit check for empty values array for safety
      if (values.length === 0) {
        console.warn(`No valid values for metric ${metric} after aggregation`);
        continue;
      }

      // Find best overall performer from aggregated data
      const bestValue = metricInfo.lowerIsBetter ? Math.min(...values) : Math.max(...values);
      const topPerformer = aggregatedPerformances.find((p) => p.value === bestValue);

      // Use units from top performer for consistency, fallback to first athlete's units
      const units = topPerformer?.units || aggregatedPerformances[0]?.units || '';

      // Get benchmarks for this metric
      const metricBenchmarks = benchmarksByMetric[metric] || [];

      stats.push({
        metric,
        average: mean(values),
        median: median(values),
        min: Math.min(...values),
        max: Math.max(...values),
        standardDeviation: values.length > 1 ? standardDeviation(values) : 0,
        // A tracking metric has no better direction, so no top performer (#805)
        topPerformer: topPerformer && isRankableMetric(metric, metricInfo.metricType)
          ? {
              userId: topPerformer.userId,
              userName: topPerformer.userName,
              value: topPerformer.value,
            }
          : undefined,
        benchmarks: metricBenchmarks.length > 0 ? metricBenchmarks : undefined,
        units,
      } as any);
    }

    return stats;
  }

  private async calculateAthleteRankings(
    measurementData: any[],
    metrics: string[],
    compositeIndexConfig: CompositeIndexConfig | undefined,
    reportId: string,
    benchmarksByMetric?: Record<string, Array<{
      name: string;
      value: number | null;
      minValue?: number;
      maxValue?: number;
      comparisonOperator?: 'lte' | 'gte' | 'eq' | 'range';
      tierName?: string;
      tierColor?: string;
      tierGroupId?: string;
      tierOrder?: number;
      coachingNote?: string | null;
    }>>,
    includeEventPercentiles?: boolean,
    organizationId?: string
  ): Promise<AthletePerformance[]> {
    // Group measurements by athlete
    const athleteMap = new Map<string, any>();

    for (const item of measurementData) {
      const userId = item.measurement.userId;
      if (!athleteMap.has(userId)) {
        athleteMap.set(userId, {
          userId,
          userName: item.user?.fullName || 'Unknown',
          gender: item.user?.gender,
          positions: item.user?.positions,
          age: currentAge(item.user?.birthDate, item.user?.birthYear) ?? undefined,
          measurements: {},
          percentiles: {},
          eventPercentiles: {}, // Will be populated if includeEventPercentiles is true
          teamAverages: {},
          benchmarkComparisons: {},
        });
      }

      const athlete = athleteMap.get(userId);
      const metric = item.measurement.metric;
      const value = parseFloat(item.measurement.value);

      // Keep best performance
      if (!athlete.measurements[metric]) {
        athlete.measurements[metric] = value;
      } else {
        const metricInfo = await this.getMetricInfo(metric, organizationId);
        if (metricInfo.lowerIsBetter) {
          athlete.measurements[metric] = Math.min(
            athlete.measurements[metric],
            value
          );
        } else {
          athlete.measurements[metric] = Math.max(
            athlete.measurements[metric],
            value
          );
        }
      }
    }

    // Calculate percentiles and team averages for each athlete
    const athletes = Array.from(athleteMap.values());

    for (const metric of metrics) {
      // MQ ordinal scores are excluded from peer percentiles/rankings (AM-FEAT-015 D7)
      if (isPeerComparisonExcludedMetric(metric)) continue;

      const values = athletes
        .filter((a) => a.measurements[metric] !== undefined)
        .map((a) => a.measurements[metric]);

      if (values.length === 0) continue;

      const metricInfo = await this.getMetricInfo(metric, organizationId);
      const teamAverage = mean(values);
      // A tracking metric has no better direction: a team average, but no rank (#805)
      const ranked = isRankableMetric(metric, metricInfo.metricType);

      for (const athlete of athletes) {
        if (athlete.measurements[metric] !== undefined) {
          athlete.teamAverages[metric] = teamAverage;
          if (!ranked) continue;
          const rank = quantileRank(values, athlete.measurements[metric]) * 100;
          athlete.percentiles[metric] = metricInfo.lowerIsBetter
            ? 100 - rank
            : rank;

          // Calculate event percentiles if requested
          // For team reports with event filter, percentiles are already event-based
          // This adds explicit event percentiles for comparison
          if (includeEventPercentiles) {
            athlete.eventPercentiles[metric] = athlete.percentiles[metric];
          }
        }
      }
    }

    // Populate benchmark comparisons if benchmarks are provided
    if (benchmarksByMetric) {
      // Pre-group tier benchmarks by tierGroupId for evaluateTierBenchmark
      const tierGroupsByMetric = new Map<string, Map<string, any[]>>();
      // INVARIANT: benchmarksByMetric must contain ALL tiers for each tier group.
      // The ReportWizard enforces this by selecting all tier IDs atomically.
      // If a future caller provides partial tier groups, evaluateTierBenchmark
      // will produce incorrect results (missing tiers in the evaluation).
      // The individual report path (getBenchmarkComparisons) separately fetches
      // complete groups from the DB, so it's not affected.
      for (const [metric, benchmarks] of Object.entries(benchmarksByMetric)) {
        const tierGroups = new Map<string, any[]>();
        for (const b of benchmarks) {
          if (b.tierGroupId) {
            const group = tierGroups.get(b.tierGroupId) || [];
            group.push(b);
            tierGroups.set(b.tierGroupId, group);
          }
        }
        // Sort each group by tierOrder
        for (const [, tiers] of tierGroups) {
          tiers.sort((a, b) => (a.tierOrder || 0) - (b.tierOrder || 0));
        }
        if (tierGroups.size > 0) {
          tierGroupsByMetric.set(metric, tierGroups);
        }
      }

      // Pre-warm metric info cache to avoid sequential DB hits in the nested loop
      await Promise.all(metrics.map(m => this.getMetricInfo(m, organizationId)));

      for (const athlete of athletes) {
        for (const metric of metrics) {
          const value = athlete.measurements[metric];
          if (value === undefined) continue;

          const benchmarks = benchmarksByMetric[metric];
          if (!benchmarks || benchmarks.length === 0) continue;

          const metricInfo = await this.getMetricInfo(metric, organizationId); // cached from pre-warm
          const comparisons: any[] = [];
          const processedGroups = new Set<string>();

          for (const benchmark of benchmarks) {
            // Tier group benchmark — use evaluateTierBenchmark for proper tier assignment
            if (benchmark.tierGroupId) {
              if (processedGroups.has(benchmark.tierGroupId)) continue;
              processedGroups.add(benchmark.tierGroupId);

              const tierGroup = tierGroupsByMetric.get(metric)?.get(benchmark.tierGroupId);
              if (tierGroup) {
                const tierComparison = await this.evaluateTierBenchmark(value, metric, tierGroup, organizationId);
                if (tierComparison) {
                  comparisons.push(tierComparison);
                }
              }
              continue;
            }

            // Single-value benchmark
            if (benchmark.value == null) continue;

            comparisons.push({
              benchmarkName: benchmark.name,
              benchmarkValue: benchmark.value,
              meetsOrExceeds: metricInfo.lowerIsBetter
                ? value <= benchmark.value
                : value >= benchmark.value,
              percentageDiff: benchmark.value !== 0
                ? ((value - benchmark.value) / benchmark.value) * 100
                : 0,
              comparisonOperator: benchmark.comparisonOperator || 'gte',
            });
          }

          athlete.benchmarkComparisons[metric] = comparisons;
        }
      }
    }

    // Calculate composite index if enabled
    if (compositeIndexConfig?.enabled && compositeIndexConfig.weights) {
      const weighted = Object.keys(compositeIndexConfig.weights);
      for (const athlete of athletes) {
        // No score, rather than 0, when no weighted metric has a percentile (e.g. only tracking metrics are weighted)
        if (!weighted.some(metric => athlete.percentiles[metric] !== undefined)) continue;
        athlete.compositeIndex = this.calculateCompositeIndex(
          athlete.measurements,
          compositeIndexConfig.weights,
          athlete.percentiles
        );
      }

      // Sort by composite index; athletes without one last
      if (athletes.some(a => a.compositeIndex !== undefined)) {
        athletes.sort((a, b) => (b.compositeIndex ?? -1) - (a.compositeIndex ?? -1));
      }
    }

    return athletes;
  }

  private benchmarkMatchesAthlete(
    benchmark: any,
    athlete: any,
    athleteAge: number | undefined
  ): boolean {
    // Check gender filter
    if (benchmark.gender && benchmark.gender !== athlete.gender) {
      return false;
    }

    // Check age filter
    if (athleteAge !== undefined) {
      if (benchmark.ageMin && athleteAge < benchmark.ageMin) {
        return false;
      }
      if (benchmark.ageMax && athleteAge > benchmark.ageMax) {
        return false;
      }
    }

    // Check position filter
    if (
      benchmark.position &&
      athlete.positions &&
      !athlete.positions.includes(benchmark.position)
    ) {
      return false;
    }

    return true;
  }

  private createBenchmarkComparison(
    name: string,
    benchmarkValue: number,
    athleteValue: number,
    comparisonOperator: string
  ): BenchmarkComparison {
    let meetsTarget = false;

    switch (comparisonOperator) {
      case 'lte':
        meetsTarget = athleteValue <= benchmarkValue;
        break;
      case 'gte':
        meetsTarget = athleteValue >= benchmarkValue;
        break;
      case 'eq':
        meetsTarget = Math.abs(athleteValue - benchmarkValue) < 0.01;
        break;
    }

    const percentageDiff =
      benchmarkValue !== 0
        ? ((athleteValue - benchmarkValue) / benchmarkValue) * 100
        : 0;

    return {
      benchmarkName: name,
      benchmarkValue,
      athleteValue,
      meetsOrExceeds: meetsTarget,
      percentageDiff,
      comparisonOperator,
    };
  }

  /**
   * Evaluate which tier an athlete's value falls into within a tier group,
   * and calculate distance to the next tier up.
   */
  private async evaluateTierBenchmark(
    athleteValue: number,
    metricCode: string,
    allTiers: any[],
    organizationId?: string
  ): Promise<BenchmarkComparison | null> {
    const info = await this.getMetricInfo(metricCode, organizationId);
    return evaluateTierBenchmarkPure(athleteValue, info.lowerIsBetter, allTiers);
  }

  private async getBenchmarksForReport(
    benchmarkConfig: ReportConfig['benchmarks'],
    organizationId: string,
    reportId: string
  ): Promise<Record<string, Array<{
    name: string;
    value: number | null;
    minValue?: number;
    maxValue?: number;
    comparisonOperator?: 'lte' | 'gte' | 'eq' | 'range';
    tierName?: string;
    tierColor?: string;
    tierGroupId?: string;
    tierOrder?: number;
    coachingNote?: string | null;
  }>>> {
    const benchmarksByMetric: Record<string, Array<{
      name: string;
      value: number | null;
      minValue?: number;
      maxValue?: number;
      comparisonOperator?: 'lte' | 'gte' | 'eq' | 'range';
      tierName?: string;
      tierColor?: string;
      tierGroupId?: string;
      tierOrder?: number;
      coachingNote?: string | null;
    }>> = {};

    if (!benchmarkConfig) {
      return benchmarksByMetric;
    }

    // Get user-defined benchmarks from the report
    if (benchmarkConfig.userDefined && benchmarkConfig.userDefined.length > 0) {
      for (const benchmark of benchmarkConfig.userDefined) {
        if (!benchmarksByMetric[benchmark.metricCode]) {
          benchmarksByMetric[benchmark.metricCode] = [];
        }
        benchmarksByMetric[benchmark.metricCode].push({
          name: benchmark.label,
          value: benchmark.value,
        });
      }
    }

    // Get site benchmarks
    if (benchmarkConfig.site && benchmarkConfig.site.length > 0) {
      const siteBenchmarksList = await db
        .select({
          benchmark: siteBenchmarks,
        })
        .from(siteBenchmarks)
        .leftJoin(
          organizationBenchmarks,
          and(
            eq(organizationBenchmarks.benchmarkId, siteBenchmarks.id),
            eq(organizationBenchmarks.benchmarkType, 'site'),
            eq(organizationBenchmarks.organizationId, organizationId)
          )
        )
        .where(
          and(
            eq(siteBenchmarks.isActive, true),
            inArray(siteBenchmarks.id, benchmarkConfig.site),
            // No row = visible (set opt-out model); an explicit disable still hides it
            or(isNull(organizationBenchmarks.id), eq(organizationBenchmarks.isEnabled, true))
          )
        );

      for (const { benchmark } of siteBenchmarksList) {
        if (!benchmarksByMetric[benchmark.metricCode]) {
          benchmarksByMetric[benchmark.metricCode] = [];
        }

        // Handle tier groups and range benchmarks (minValue/maxValue)
        if (benchmark.minValue != null && benchmark.maxValue != null) {
          benchmarksByMetric[benchmark.metricCode].push({
            name: benchmark.tierName || benchmark.name,
            value: null, // No single value for range benchmarks
            minValue: parseFloat(String(benchmark.minValue)),
            maxValue: parseFloat(String(benchmark.maxValue)),
            comparisonOperator: 'range',
            tierName: benchmark.tierName ?? undefined,
            tierColor: benchmark.tierColor ?? undefined,
            tierGroupId: benchmark.tierGroupId ?? undefined,
            tierOrder: benchmark.tierOrder ?? undefined,
            coachingNote: benchmark.coachingNote ?? null,
          });
        }
        // Handle single-value benchmarks (may also be part of a tier group with lte/gte operator)
        else if (benchmark.benchmarkValue != null) {
          benchmarksByMetric[benchmark.metricCode].push({
            name: benchmark.name,
            value: parseFloat(String(benchmark.benchmarkValue)),
            comparisonOperator: (benchmark.comparisonOperator as 'lte' | 'gte' | 'eq') ?? 'gte',
            tierName: benchmark.tierName ?? undefined,
            tierColor: benchmark.tierColor ?? undefined,
            tierGroupId: benchmark.tierGroupId ?? undefined,
            tierOrder: benchmark.tierOrder ?? undefined,
            coachingNote: benchmark.coachingNote ?? null,
          });
        }
        // Skip benchmarks with neither (invalid data)
      }
    }

    // Get custom benchmarks
    if (benchmarkConfig.custom && benchmarkConfig.custom.length > 0) {
      const customBenchmarksList = await db
        .select({
          benchmark: customBenchmarks,
        })
        .from(customBenchmarks)
        .innerJoin(
          organizationBenchmarks,
          and(
            eq(organizationBenchmarks.benchmarkId, customBenchmarks.id),
            eq(organizationBenchmarks.benchmarkType, 'custom'),
            eq(organizationBenchmarks.organizationId, organizationId),
            eq(organizationBenchmarks.isEnabled, true)
          )
        )
        .where(
          and(
            eq(customBenchmarks.organizationId, organizationId),
            eq(customBenchmarks.isActive, true),
            inArray(customBenchmarks.id, benchmarkConfig.custom)
          )
        );

      for (const { benchmark } of customBenchmarksList) {
        if (!benchmarksByMetric[benchmark.metricCode]) {
          benchmarksByMetric[benchmark.metricCode] = [];
        }

        // Handle tier groups and range benchmarks (minValue/maxValue)
        if (benchmark.minValue != null && benchmark.maxValue != null) {
          benchmarksByMetric[benchmark.metricCode].push({
            name: benchmark.tierName || benchmark.name,
            value: null, // No single value for range benchmarks
            minValue: parseFloat(String(benchmark.minValue)),
            maxValue: parseFloat(String(benchmark.maxValue)),
            comparisonOperator: 'range',
            tierName: benchmark.tierName ?? undefined,
            tierColor: benchmark.tierColor ?? undefined,
            tierGroupId: benchmark.tierGroupId ?? undefined,
            tierOrder: benchmark.tierOrder ?? undefined,
            // customBenchmarks doesn't carry coaching_note (site-level only)
            coachingNote: null,
          });
        }
        // Handle single-value benchmarks (may also be part of a tier group with lte/gte operator)
        else if (benchmark.benchmarkValue != null) {
          benchmarksByMetric[benchmark.metricCode].push({
            name: benchmark.name,
            value: parseFloat(String(benchmark.benchmarkValue)),
            comparisonOperator: (benchmark.comparisonOperator as 'lte' | 'gte' | 'eq') ?? 'gte',
            tierName: benchmark.tierName ?? undefined,
            tierColor: benchmark.tierColor ?? undefined,
            tierGroupId: benchmark.tierGroupId ?? undefined,
            tierOrder: benchmark.tierOrder ?? undefined,
            coachingNote: null,
          });
        }
        // Skip benchmarks with neither (invalid data)
      }
    }

    return benchmarksByMetric;
  }

  /**
   * Human label for a filter-narrowed cohort (e.g. "the Varsity Squad, Male"),
   * shared by both the individual "Where You Stand" caption and the team
   * report's roster caption. Undefined when no filter narrows the cohort.
   */
  private async resolveComparisonLabel(
    organizationId: string,
    filters: { teamIds?: string[]; gender?: string; positions?: string[] } | undefined,
  ): Promise<string | undefined> {
    if (!filters || !(filters.teamIds?.length || filters.gender || filters.positions?.length)) {
      return undefined;
    }
    let filterTeamNames: string[] = [];
    if (filters.teamIds?.length) {
      const rows = await db
        .select({ name: teams.name })
        .from(teams)
        // Scope to this report's org so a crafted cross-org teamId can't leak
        // another org's team name into the caption.
        .where(and(eq(teams.organizationId, organizationId), inArray(teams.id, filters.teamIds)))
        .orderBy(teams.name); // deterministic label order for multi-team cohorts
      filterTeamNames = rows.map((r) => r.name);
    }
    return buildCohortLabel(filterTeamNames, filters.gender, filters.positions);
  }

  /** Direction of a metric for the report's organization: site metric first, then that org's custom metric. */
  private async getMetricInfo(metricCode: string, organizationId?: string) {
    // Check cache first to prevent N+1 queries
    const key = `${organizationId ?? ''}:${metricCode}`;
    if (this.metricInfoCache.has(key)) {
      return this.metricInfoCache.get(key)!;
    }

    const metricType = await getMetricType(metricCode, organizationId);
    const result = { lowerIsBetter: metricType === 'lower_is_better', metricType };

    this.metricInfoCache.set(key, result);
    return result;
  }
}
