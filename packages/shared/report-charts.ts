// packages/shared/report-charts.ts

export interface ChartSelection {
  radar: boolean;
  benchmarkStanding: boolean;
  trends: boolean;
  distribution: boolean;
  /** Sprint Force-Velocity profile section (individual reports only; requires the sprint-FV feature flag). */
  fvProfile: boolean;
  /** Sprint runs section: device-imported dash runs inside the report window (individual reports only). */
  sprintRuns: boolean;
  /** Flying runs section: verified fly rows (FLY10_TIME*, FLY10M_TIME, FLY20_TIME drills and Flying 20 split legs), not derived from dash gates, inside the report window (individual reports only). */
  flyRuns: boolean;
  // Team-only charts (team-report-charts Stage 1). Optional here so
  // resolveChartSelection's existing individual-only return values (which
  // don't set these) keep type-checking unchanged; resolveTeamChartSelection
  // always sets them concretely.
  leaderboard?: boolean;
  tierDistribution?: boolean;
  boxSwarm?: boolean;
}

/** How much of a run section an individual report shows when it is on. */
export const RUN_DETAILS = ['summary', 'full'] as const;
export type RunDetail = (typeof RUN_DETAILS)[number];
export type RunLevel = 'off' | RunDetail;
export type RunSection = 'sprintRuns' | 'flyRuns';

/**
 * Level keys for the run sections, kept beside ChartSelection (not in it: chart keys are booleans).
 * The booleans stay the on/off switch; these only say how much a section that is on shows.
 * Rollback: a server without these keys rejects them in templates (strict schema) and drops them on report save.
 */
export interface ChartRunDetail {
  sprintRunsDetail?: RunDetail;
  flyRunsDetail?: RunDetail;
}

/** Default chart selection for new reports — all charts on. */
export const DEFAULT_CHART_SELECTION: ChartSelection = {
  radar: true, benchmarkStanding: true, trends: true, distribution: true, fvProfile: true, sprintRuns: true,
  // Off by default: existing reports and templates without the key stay off, so new ones match them
  flyRuns: false,
  leaderboard: true, tierDistribution: true, boxSwarm: true,
};

/** Team reports don't use the individual-only `distribution` histogram — they
 *  use `boxSwarm` instead. They also don't use `radar`: unlike an individual
 *  athlete's percentile (computed against an external cohort), a team's
 *  average percentile is computed against its own roster, so averaging it
 *  across the team converges toward ~50% regardless of how good the team
 *  actually is — not a meaningful "team all-around profile."
 *
 *  A dedicated interface (rather than `Omit<ChartSelection, ...>`) so these
 *  fields are required booleans here — resolveTeamChartSelection always sets
 *  all five concretely, even though ChartSelection itself declares them
 *  optional for the individual resolver's sake. */
export interface TeamChartSelection {
  benchmarkStanding: boolean;
  trends: boolean;
  leaderboard: boolean;
  tierDistribution: boolean;
  boxSwarm: boolean;
}

/** Config subset this resolver reads. */
interface ChartConfigInput {
  charts?: Partial<ChartSelection> & ChartRunDetail;
  showTrends?: boolean;
  groupComparison?: boolean;
}

/** Missing key = compare (legacy reports, API callers); only an explicit false turns it off. */
export const isGroupComparisonOn = (c: { groupComparison?: boolean } | undefined | null): boolean =>
  c?.groupComparison !== false;

/**
 * Resolve which report charts are enabled. New reports carry `charts`; legacy
 * reports (no `charts`) fall back to historical behavior: radar + benchmark
 * standing on, trends driven by the old `showTrends` flag, distribution off.
 */
export function resolveChartSelection(config: ChartConfigInput | undefined | null): ChartSelection {
  const sel = resolveChartSelectionRaw(config);
  // Radar and distribution are comparisons against a group.
  return isGroupComparisonOn(config) ? sel : { ...sel, radar: false, distribution: false };
}

function resolveChartSelectionRaw(config: ChartConfigInput | undefined | null): ChartSelection {
  const c = config?.charts;
  // A present `charts` object is the explicit selection — an empty object means
  // all charts off (only legacy reports, which have no `charts`, get the defaults).
  if (c) {
    return {
      radar: c.radar ?? false,
      benchmarkStanding: c.benchmarkStanding ?? false,
      trends: c.trends ?? false,
      distribution: c.distribution ?? false,
      fvProfile: c.fvProfile ?? false,
      sprintRuns: c.sprintRuns ?? false,
      flyRuns: c.flyRuns ?? false,
    };
  }
  return {
    radar: true,
    benchmarkStanding: true,
    trends: config?.showTrends ?? false,
    distribution: false,
    fvProfile: false,
    sprintRuns: false,
    flyRuns: false,
  };
}

/** Level of a section that is on without a level key: what reports, snapshots and templates saved before levels show. */
const LEGACY_RUN_DETAIL: Record<RunSection, RunDetail> = { sprintRuns: 'full', flyRuns: 'summary' };

/** Level of one run section in a charts object: off when its boolean is off, else its level key or the legacy level. */
export function runLevel(charts: Partial<ChartSelection> & ChartRunDetail, section: RunSection): RunLevel {
  if (!charts[section]) return 'off';
  return charts[`${section}Detail`] ?? LEGACY_RUN_DETAIL[section];
}

/** Charts with one run section set to a level: off clears the boolean and drops the level key. */
export function withRunLevel<T extends Partial<ChartSelection> & ChartRunDetail>(charts: T, section: RunSection, level: RunLevel): T {
  const next: Partial<ChartSelection> & ChartRunDetail = { ...charts, [section]: level !== 'off' };
  if (level === 'off') delete next[`${section}Detail`];
  else next[`${section}Detail`] = level;
  return next as T; // intentional: the result only adds or removes optional level keys of T
}

/** Resolved level of each run section of an individual report, so callers never handle an absent key. */
export function resolveRunDetail(config: ChartConfigInput | undefined | null): Record<RunSection, RunLevel> {
  // Level keys survive from the left (resolveChartSelection never emits them); the resolved booleans on the right win
  const charts = { ...config?.charts, ...resolveChartSelection(config) };
  return { sprintRuns: runLevel(charts, 'sprintRuns'), flyRuns: runLevel(charts, 'flyRuns') };
}

/**
 * Resolve which team-report charts are enabled. Unlike {@link resolveChartSelection},
 * the legacy branch (no `charts` field) returns ALL FALSE — every pre-existing
 * team report has no `charts` field today and rendered tables only, so it must
 * NOT inherit the individual resolver's "radar+benchmarkStanding on" default.
 */
export function resolveTeamChartSelection(config: ChartConfigInput | undefined | null): TeamChartSelection {
  const c = config?.charts;
  // A present `charts` object is the explicit selection — an empty object means
  // all charts off (same convention as resolveChartSelection).
  if (c) {
    return {
      benchmarkStanding: c.benchmarkStanding ?? false,
      trends: c.trends ?? false,
      leaderboard: c.leaderboard ?? false,
      tierDistribution: c.tierDistribution ?? false,
      boxSwarm: c.boxSwarm ?? false,
    };
  }
  return {
    benchmarkStanding: false,
    trends: false,
    leaderboard: false,
    tierDistribution: false,
    boxSwarm: false,
  };
}
