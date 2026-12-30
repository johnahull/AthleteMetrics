import type { MetricExplanation } from '@shared/metric-explanations';
import type { ReportTrends, ReportDistributions, TeamReportTrends, TeamReportDistributions } from '@shared/report-trends-types';
import type { ReportFvProfile } from '@shared/report-fv-types';
import type { FlyRunMeasurement, SprintRunMeasurement } from '@shared/report-sprint-runs-types';
import type { ReportRunMedia } from '@shared/report-run-media-types';
import type { MetricGroup } from '@shared/metric-order';
import type { BenchmarkComparison } from '@shared/benchmark-types';
import type { ChartSelection, TeamChartSelection } from '@shared/report-charts';
import type { StoredResultNotes } from '@shared/result-notes';
import type { DisplayFormat, MeasurementFormat } from '@shared/duration-format';

export interface Benchmark {
  name: string;
  value: number | null;
  minValue?: number | null;
  maxValue?: number | null;
  comparisonOperator?: 'lte' | 'gte' | 'eq' | 'range';
  tierName?: string;
  tierColor?: string;
  tierGroupId?: string;
  tierOrder?: number;
}

export interface TopPerformer {
  userName: string;
  value: number;
}

export interface TeamStatistic {
  metric: string;
  units?: string;
  average: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  standardDeviation: number | null;
  topPerformer: TopPerformer | null;
  benchmarks?: Benchmark[];
}

export type { BenchmarkComparison };

export interface AthleteRanking {
  userId: string;
  userName: string;
  compositeIndex?: number;
  measurements: Record<string, number>;
  percentiles?: Record<string, number>;
  benchmarkComparisons?: Record<string, BenchmarkComparison[]>;
}

export interface TimeframeConfig {
  type: 'preset' | 'custom';
  preset?: 'season' | 'year' | 'all_time';
  customStart?: string;
  customEnd?: string;
}

export interface ReportFilters {
  teamIds?: string[];
  gender?: string;
  positions?: string[];
}

export interface TeamReportConfig {
  timeframe: TimeframeConfig;
  metrics: string[];
  filters?: ReportFilters;
  includeCompositeIndex?: boolean;
  audience?: 'coach' | 'athlete' | 'parent';
  benchmarks?: {
    site?: string[]; // Site benchmark IDs
    custom?: string[]; // Custom benchmark IDs
    userDefined?: Array<{
      metricCode: string;
      value: number;
      label: string;
    }>;
  };
  compositeIndex?: {
    enabled: boolean;
    weights?: Record<string, number>;
  };
  // Partial<TeamChartSelection>, not ChartSelection: team configs don't have
  // radar/distribution, so this rejects those individual-only keys at compile
  // time instead of only filtering them out at wizard-submit time.
  charts?: Partial<TeamChartSelection>;
}

export interface IndividualReportConfig {
  athleteId?: string;
  athleteIds?: string[];
  timeframe: TimeframeConfig;
  metrics: string[];
  groupComparison?: boolean; // false = no group comparison; missing = compare
  audience?: 'coach' | 'athlete' | 'parent';
  benchmarks?: {
    site?: string[]; // Site benchmark IDs
    custom?: string[]; // Custom benchmark IDs
  };
  showTrends?: boolean;
  charts?: Partial<ChartSelection>;
}

export interface OrgBranding {
  tagline?: string | null;
  orgName?: string | null;
}

export interface TeamReportData {
  reportType: 'team';
  reportConfig: TeamReportConfig;
  teamStatistics: TeamStatistic[];
  athleteRankings: AthleteRanking[];
  athleteCount: number;
  teamIds: string[];
  generatedAt: string;
  metricLabels?: Record<string, string>;
  metricUnits?: Record<string, string>;
  /** Duration (mm:ss) metrics only; absent on data generated before it existed */
  metricFormats?: Record<string, MeasurementFormat>;
  metricExplanations?: Record<string, MetricExplanation>;
  /** Configured metrics without a verified result; absent on data generated before it existed */
  metricsWithoutResults?: string[];
  /** Per-metric direction ('lower' = lower-is-better), so client components can
   *  evaluate tier standing without needing authenticated org-scoped metric
   *  config — required for the public/anonymous report view. */
  metricDirections?: Record<string, 'higher' | 'lower'>;
  orgBranding?: OrgBranding;
  teamTrends?: TeamReportTrends;
  teamDistributions?: TeamReportDistributions;
  comparisonLabel?: string;
  /** Metric groups in display order; absent on data from before grouping existed */
  metricGroups?: MetricGroup[];
  /** Tracking metric codes athletes are not ranked on (issue #805); absent = none */
  unrankedMetrics?: string[];
}

/** Status chip band and one-line note for a metric on an individual report (AM-FEAT-033) */
export interface MetricResultNote {
  band: 'ahead' | 'near' | 'behind';
  note: string | null;
  /** The automatic note, present when a coach override is in play */
  autoNote?: string | null;
  /** Coach marked the metric not representative: readers see no chip and no note */
  hidden?: boolean;
  /** The coach's text was written at another band; the automatic note shows (coach view only) */
  stale?: boolean;
}

/** A coach note on a metric that has a result but no status (no benchmark, or a body measure): no chip */
export interface UnratedNote {
  note: string | null;
  /** Coach marked the metric not representative: readers see no note and no Meets/Below badge */
  hidden?: boolean;
  /** The note was written when the metric had a status; the text is not shown (coach view only) */
  stale?: boolean;
}

export interface IndividualAthleteData {
  userName: string;
  age?: number;
  /** Derived server-side; true when under 13 or no valid date of birth (the DOB itself is never sent). */
  shareBlockedUnder13?: boolean;
  gender?: string;
  sports?: string[];
  teams?: string[];
  email?: string;
  measurements: Record<string, number>;
  percentiles: Record<string, number>;
  teamAverages?: Record<string, number>;
  benchmarkComparisons: Record<string, BenchmarkComparison[]>;
  /** Absent on reports and snapshots generated before result notes existed */
  resultNotes?: Record<string, MetricResultNote>;
  /** Only metrics without a status that the coach wrote something for */
  unratedNotes?: Record<string, UnratedNote>;
  /** True: show the growth-timing line once under the results */
  resultNotesGrowthLine?: boolean;
}

export interface IndividualReportData {
  athlete: IndividualAthleteData;
  reportConfig?: IndividualReportConfig;
  generatedAt: string;
  metricLabels?: Record<string, string>;
  metricUnits?: Record<string, string>;
  /** Duration (mm:ss) metrics only; absent on data generated before it existed */
  metricFormats?: Record<string, MeasurementFormat>;
  metricExplanations?: Record<string, MetricExplanation>;
  /** Configured metrics without a verified result; absent on data generated before it existed */
  metricsWithoutResults?: string[];
  orgBranding?: OrgBranding;
  trends?: ReportTrends;
  distributions?: ReportDistributions;
  fvProfile?: ReportFvProfile; // present only when charts.fvProfile is selected and the sprint-FV flag is on
  /** F-V was selected but no profile rests on verified results only; absent on older data */
  fvProfileUnverified?: boolean;
  /** Verified dash rows in the report window; present only when charts.sprintRuns is selected and there are some */
  sprintRunMeasurements?: SprintRunMeasurement[];
  /** Verified fly rows (FLY10_TIME*, FLY10M_TIME, FLY20_TIME drills and Flying 20 split legs), not derived from dash gates, in the report window; present only when charts.flyRuns is selected and there are some */
  flyRunMeasurements?: FlyRunMeasurement[];
  /** Set with sprintRunMeasurements: true when the row cap dropped older rows; absent in older snapshots */
  sprintRunsCapped?: boolean;
  /** Oldest date kept, only when sprintRunsCapped. The views read this one; the ...Capped booleans are informational */
  sprintRunsFrom?: string;
  /** Set with flyRunMeasurements: true when the row cap dropped older rows; absent in older snapshots */
  flyRunsCapped?: boolean;
  /** Oldest date kept, only when flyRunsCapped. The views read this one; the ...Capped booleans are informational */
  flyRunsFrom?: string;
  /** Form reviews the coach opted into the report (AM-FEAT-035); public links carry the video items only */
  runMedia?: ReportRunMedia[];
  comparisonLabel?: string; // cohort name for the "Where You Stand" caption (undefined = org-wide)
  /** Metric groups in display order; absent on data from before grouping existed */
  metricGroups?: MetricGroup[];
  /** Tracking metric codes athletes are not ranked on (issue #805); absent = none */
  unrankedMetrics?: string[];
}

export type PdfFormat = 'visual' | 'simplified';

/**
 * AM-FEAT-019: the frozen model of a saved eval report, as the web renders it. Structural mirror of
 * EvalReportModel (packages/api/services/eval-report/model.ts); the web does not import from the api package.
 */
export interface EvalMetricResultView {
  key: string | null;
  code: string;
  label: string;
  value: number;
  unit: string;
  /** Absent on models saved before mm:ss display existed (decimal) */
  displayFormat?: DisplayFormat;
  comparison:
    | { kind: "tiers"; comparison: BenchmarkComparison }
    | { kind: "average"; name: string | null; averageValue: number; status: "at_or_better" | "below"; distancePct: number }
    | null;
  collegeStandard: { kind: "average"; status: "at_or_better" | "below"; distancePct: number } | null;
  collegeGauge: boolean;
  trend: { change: number; direction: "improved" | "declined" | "unchanged" } | null;
  /** AM-FEAT-033: absent on models saved before result notes existed */
  band?: "ahead" | "near" | "behind" | null;
  trendBand?: "improved" | "declined" | "about_the_same" | null;
  note?: string | null;
}

export interface EvalReportModelView {
  athlete: { name: string; age: number | null; graduationYear: number | null; sport: string | null; team: string | null };
  /** YYYY-MM-DD */
  eventDate: string;
  metrics: EvalMetricResultView[];
  freshAndHealthy: {
    load?: "light" | "medium" | "heavy";
    balance?: { status: string; label: string; lsiPercent: number };
    movement?: string;
  };
  strengths: string[];
  developmentAreas?: string[];
  limiter?: string | null;
  coachNote: string | null;
  selection?: {
    preset?: "middle_school" | "high_school" | "senior";
    /** Logical keys, or metric codes for measured metrics outside the key map */
    metricKeys?: string[];
    collegeGauge?: boolean;
    headline?: boolean;
    noteFirst?: boolean;
    freshAndHealthy?: boolean;
    coachNote?: boolean;
    strengths?: boolean;
    retestTrend?: boolean;
    radar?: boolean;
  };
}

/** Config of an eval row. List payloads drop `model` and carry `eventDate` instead; the single-report route returns the model. */
export interface EvalReportConfig {
  eventId: string;
  athleteId: string;
  metrics: string[];
  eventDate?: string;
  model?: EvalReportModelView;
}

export interface Report {
  id: string;
  organizationId: string;
  createdBy: string;
  name: string;
  description?: string;
  reportType: "team" | "individual" | "eval";
  config: TeamReportConfig | IndividualReportConfig | EvalReportConfig;
  isTemplate: boolean;
  isPinned: boolean;
  createdAt: string;
  updatedAt?: string;
  coachingInsights?: string | null;
  coachingInsightsGeneratedAt?: string | null;
  coachingInsightsModel?: string | null;
  /** Absent/null for non-writers: the server strips it. */
  coachNotes?: unknown | null;
  /** The coach's stored result notes, hidden and stale text included. Absent for non-writers: the server strips it. */
  resultNotes?: StoredResultNotes | null;
  archivedAt?: string | null;
}

/**
 * Extended Report type with sent-to-athlete tracking information.
 * Used in report list views to show which reports have been shared.
 */
export interface ReportWithSentStatus extends Report {
  targetAthleteName?: string;
  sentToAthlete?: {
    sentAt: string;
    athleteName: string;
  } | null;
}
