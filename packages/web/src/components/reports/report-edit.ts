/** Form state of the report edit page, and the PUT body it produces. */
import { resolveChartSelection, resolveTeamChartSelection, isGroupComparisonOn, type ChartRunDetail, type ChartSelection } from "@shared/report-charts";
import type { Report, TeamReportConfig, TimeframeConfig } from "@/types/report-types";

export type EditCharts = Partial<ChartSelection> & ChartRunDetail;

export interface ReportEditForm {
  name: string;
  description: string;
  timeframe: TimeframeConfig;
  metrics: string[];
  site: string[];
  custom: string[];
  charts: EditCharts;
  /** Untouched charts are not written, so a report saved before chart choices keeps its legacy view */
  chartsTouched: boolean;
}

// The stored config, including the keys this page does not edit
type StoredConfig = TeamReportConfig & {
  eventId?: string;
  groupComparison?: boolean;
  charts?: EditCharts;
  showTrends?: boolean;
};

const storedConfig = (report: Report) => report.config as StoredConfig;

function initialCharts(report: Report): EditCharts {
  const config = storedConfig(report);
  if (report.reportType === "team") return { ...resolveTeamChartSelection(config) };
  // The resolver returns booleans only; the run section levels come from the stored config
  const { sprintRunsDetail, flyRunsDetail } = config.charts ?? {};
  return {
    ...resolveChartSelection(config),
    ...(sprintRunsDetail && { sprintRunsDetail }),
    ...(flyRunsDetail && { flyRunsDetail }),
  };
}

export function reportToForm(report: Report): ReportEditForm {
  const config = storedConfig(report);
  return {
    name: report.name,
    description: report.description ?? "",
    timeframe: {
      ...config.timeframe,
      preset: config.timeframe.preset ?? "all_time",
      customStart: config.timeframe.customStart?.slice(0, 10),
      customEnd: config.timeframe.customEnd?.slice(0, 10),
    },
    metrics: config.metrics,
    site: config.benchmarks?.site ?? [],
    custom: config.benchmarks?.custom ?? [],
    charts: initialCharts(report),
    chartsTouched: false,
  };
}

export const isTimeframeValid = (t: TimeframeConfig) =>
  t.type !== "custom" || (!!t.customStart && !!t.customEnd && t.customStart <= t.customEnd);

export function buildReportUpdate(report: Report, form: ReportEditForm, fvEnabled: boolean) {
  const stored = storedConfig(report);
  const { type, preset, customStart, customEnd } = form.timeframe;
  const config: StoredConfig = {
    ...stored,
    // An event report's timeframe is not editable
    timeframe: stored.eventId ? stored.timeframe : type === "preset" ? { type, preset } : { type, customStart, customEnd },
    metrics: form.metrics,
  };

  if (stored.benchmarks || form.site.length || form.custom.length) {
    config.benchmarks = { ...stored.benchmarks, site: form.site, custom: form.custom };
  }

  if (stored.compositeIndex?.weights) {
    const weights = Object.fromEntries(
      Object.entries(stored.compositeIndex.weights).filter(([code]) => form.metrics.includes(code)),
    );
    config.compositeIndex = { enabled: stored.compositeIndex.enabled && Object.keys(weights).length > 0, weights };
  }

  if (form.chartsTouched) {
    const compare = isGroupComparisonOn(stored);
    config.charts = report.reportType === "team"
      ? form.charts
      : {
          ...form.charts,
          radar: compare && !!form.charts.radar,
          distribution: compare && !!form.charts.distribution,
          // The checkbox is hidden while the module is off (or still loading), so keep what was stored
          fvProfile: fvEnabled ? !!form.charts.fvProfile : !!stored.charts?.fvProfile,
        };
  }

  return { name: form.name.trim(), description: form.description.trim(), config };
}
