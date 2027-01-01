import { useState } from "react";
import { useRoute } from "wouter";
import { usePublicReport } from "@/hooks/use-reports";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TierBadge } from "@/components/benchmarks/TierBadge";
import { isFly10Metric, formatFly10Dual } from "@/utils/fly10-conversion";
import { formatMeasurement, formatRecorded, type MeasurementFormat } from "@shared/duration-format";
import { resolveTierText } from "@shared/tier-colors";
import { format } from "date-fns";
import { captureTrendCharts } from "@/lib/chartExport";
import { Lock } from "lucide-react";
import { useContextualLabels } from "@/hooks/useContextualLabels";
import { useToast } from "@/hooks/use-toast";
import { MetricExplanation } from "@/components/reports/MetricExplanation";
import { MetricsWithoutResults } from "@/components/reports/MetricsWithoutResults";
import { ResultNote, ResultGrowthLine, hasResultNote } from "@/components/reports/ResultNote";
import { MetricGroupRowHeading, MetricGroupHeading } from "@/components/reports/MetricGroupHeading";
import { groupedCodes } from "@/lib/metric-groups";
import { sortCodesByGroups, type MetricGroup } from "@shared/metric-order";
import { ReportMetricsGlossary } from "@/components/reports/ReportMetricsGlossary";
import { TrendSection } from "@/components/reports/TrendSection";
import { PercentileRadarSection } from "@/components/reports/PercentileRadarSection";
import { DistributionSection } from "@/components/reports/DistributionSection";
import { FvProfileSection } from "@/components/reports/FvProfileSection";
import { SprintRunsCard } from "@/components/athlete/SprintRunsCard";
import { hasFlyRunInTiles } from "@/utils/fly-runs";
import { FlyingRunsCard } from "@/components/athlete/FlyingRunsCard";
import type { FlyRunMeasurement, SprintRunMeasurement } from "@shared/report-sprint-runs-types";
import type { ReportFvProfile } from "@shared/report-fv-types";
import { isGroupComparisonOn, resolveChartSelection, resolveRunDetail, resolveTeamChartSelection } from "@shared/report-charts";
import { TierProgressChart } from "@/components/charts/TierProgressChart";
import { BenchmarkStandingBar } from "@/components/charts/BenchmarkStandingBar";
import { TeamTrendSection } from "@/components/reports/TeamTrendSection";
import { TeamBenchmarkStandingSection } from "@/components/reports/TeamBenchmarkStandingSection";
import { TeamBoxSwarmSection } from "@/components/reports/TeamBoxSwarmSection";
import { LeaderboardBarSection } from "@/components/reports/LeaderboardBarSection";
import { TierDistributionChartSection } from "@/components/reports/TierDistributionChartSection";
import { calculateTierDistributions } from "@shared/benchmark-utils";
import type { MetricExplanation as MetricExplanationData } from "@shared/metric-explanations";
import type { ReportTrends, TeamReportTrends, TeamReportDistributions } from "@shared/report-trends-types";
import type { TeamReportConfig, AthleteRanking } from "@/types/report-types";
import { EvalReportBody } from "@/components/reports/EvalReportView";
import { ReadOnlyCoachingInsights } from "@/components/reports/ReadOnlyCoachingInsights";
import { formatDateRange } from "@/components/reports/report-utils";
import { RunMediaReportCard } from "@/components/reports/RunMediaReportCard";
import type { ReportRunMedia } from "@shared/report-run-media-types";

export default function PublicReport() {
  const labels = useContextualLabels();
  const { toast } = useToast();
  const [, params] = useRoute("/public/reports/:token");
  const [isPdfDownloading, setIsPdfDownloading] = useState(false);
  const token = params?.token || "";

  const { data: snapshot, isLoading, error } = usePublicReport(token);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <LoadingSpinner />
      </div>
    );
  }

  if (error || !snapshot) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Lock className="h-5 w-5" />
              Access Denied
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground">
              This report link is invalid, expired, or has been revoked.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { snapshotData } = snapshot;
  const { generatedAt } = snapshotData;
  // `reportType` is a TOP-LEVEL field on the stored snapshot (the verbatim return
  // of generateTeamReport / generateIndividualReport). It is NOT on reportConfig.
  const reportType = snapshotData.reportType as 'team' | 'individual' | 'eval' | undefined;
  const metricExplanations = (snapshotData.metricExplanations ?? {}) as Record<string, MetricExplanationData>;
  const metricLabels = (snapshotData.metricLabels ?? {}) as Record<string, string>;
  const metricUnits = (snapshotData.metricUnits ?? {}) as Record<string, string>;
  // Duration (mm:ss) metrics only; absent on snapshots taken before it existed
  const metricGroups = snapshotData.metricGroups as MetricGroup[] | undefined;
  const metricFormats = snapshotData.metricFormats as Record<string, MeasurementFormat> | undefined;
  const trends = snapshotData.trends as ReportTrends | undefined;
  const fvProfile = snapshotData.fvProfile as ReportFvProfile | undefined;
  // Snapshots taken before sprint runs existed have no rows, so the section stays hidden
  const sprintRunMeasurements = snapshotData.sprintRunMeasurements as SprintRunMeasurement[] | undefined;
  // Keep the dash-split fly bests unless the Flying runs card shows yard run-in tiles (older snapshots have no fly rows)
  const flyRunMeasurements = snapshotData.flyRunMeasurements as FlyRunMeasurement[] | undefined;
  const hasFlyRunRows = hasFlyRunInTiles(flyRunMeasurements);
  const sel = resolveChartSelection(snapshotData.reportConfig);
  const runDetail = resolveRunDetail(snapshotData.reportConfig);
  // Oldest date kept when the run rows hit their cap; older snapshots have no such field
  const sprintRunsFrom = snapshotData.sprintRunsFrom as string | undefined;
  const flyRunsFrom = snapshotData.flyRunsFrom as string | undefined;
  const showComparison = isGroupComparisonOn(snapshotData.reportConfig as { groupComparison?: boolean } | undefined);
  // Team charts: separate resolver + payload fields (mirrors TeamReportView).
  // Does NOT touch the individual `sel` computation above.
  const teamSel = resolveTeamChartSelection(snapshotData.reportConfig as TeamReportConfig);
  const teamTrends = snapshotData.teamTrends as TeamReportTrends | undefined;
  const teamDistributions = snapshotData.teamDistributions as TeamReportDistributions | undefined;
  const teamMetricDirections = snapshotData.metricDirections as Record<string, 'higher' | 'lower'> | undefined;
  // Tracking metrics athletes are not ranked on (issue #805); absent on old snapshots = none
  const unrankedMetrics = snapshotData.unrankedMetrics as string[] | undefined;

  // Real produced shapes (mirror IndividualReportView / TeamReportView).
  const athlete = snapshotData.athlete as any;
  const teamStatistics = (snapshotData.teamStatistics ?? []) as any[];
  const athleteRankings = (snapshotData.athleteRankings ?? []) as AthleteRanking[];
  const teamTierDistributions = calculateTierDistributions(athleteRankings);
  const coachingInsights = snapshotData.coachingInsights as string | null | undefined;
  const coachingInsightsGeneratedAt = snapshotData.coachingInsightsGeneratedAt as string | null | undefined;
  const insightsCard = coachingInsights
    ? <ReadOnlyCoachingInsights insights={coachingInsights} generatedAt={coachingInsightsGeneratedAt} />
    : null;
  const teamTimeframe = (snapshotData.reportConfig as TeamReportConfig | undefined)?.timeframe;
  const teamMetricsList = teamStatistics
    .map((s) => {
      const unit = metricUnits[s.metric] ?? s.units;
      return `${metricLabels[s.metric] ?? s.metric}${unit ? ` (${unit})` : ''}`;
    })
    .join(', ');

  // Glossary order recomputed from the real data (was previously read from a
  // stale `dataSnapshot` shape that the producer no longer emits).
  const glossaryOrder =
    reportType === 'individual'
      ? sortCodesByGroups(Object.keys(athlete?.measurements ?? {}), metricGroups)
      : sortCodesByGroups(teamStatistics.map((s) => s.metric), metricGroups);

  // Team: collect all unique benchmark names across metrics (mirrors TeamReportView).
  const allBenchmarkNames = new Set<string>();
  teamStatistics.forEach((stat) => {
    if (Array.isArray(stat.benchmarks)) {
      stat.benchmarks.forEach((b: any) => allBenchmarkNames.add(b.name));
    }
  });
  const benchmarkColumns = Array.from(allBenchmarkNames);

  const hasComposite =
    Array.isArray(athleteRankings) &&
    athleteRankings.some((a) => a?.compositeIndex !== undefined);

  async function handleDownloadPdf() {
    if (isPdfDownloading) return;
    setIsPdfDownloading(true);
    try {
      const chartImages = await captureTrendCharts();
      const res = await fetch(`/api/public/reports/${token}/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'visual', chartImages, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      });
      if (!res.ok) {
        throw new Error('Failed to download PDF');
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'report.pdf';
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (error) {
      console.error('Error downloading PDF:', error);
      toast({
        variant: 'destructive',
        title: 'Download failed',
        description: 'Could not download the report PDF. Please try again.',
      });
    } finally {
      setIsPdfDownloading(false);
    }
  }

  // AM-FEAT-019: an eval snapshot is {reportType: 'eval', model}; it has no generatedAt or team/individual payload
  if (reportType === 'eval' && snapshotData.model) {
    return (
      <div className="min-h-screen bg-background">
        <div className="container mx-auto py-8 space-y-6">
          <div className="flex justify-between items-center border-b pb-4">
            <h1 className="text-2xl font-bold">AthleteMetrics — Eval Report</h1>
            <div className="flex items-center gap-3">
              <Button variant="outline" size="sm" onClick={handleDownloadPdf} disabled={isPdfDownloading}>
                {isPdfDownloading ? 'Downloading…' : 'Download PDF'}
              </Button>
              <Badge variant="outline">AthleteMetrics</Badge>
            </div>
          </div>
          <EvalReportBody model={snapshotData.model} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto py-8 space-y-6">
        {/* Watermark */}
        <div className="flex justify-between items-center border-b pb-4">
          <div>
            <h1 className="text-2xl font-bold">AthleteMetrics — Performance Report</h1>
            <p className="text-sm text-muted-foreground">
              Generated on {format(new Date(generatedAt), "PPP")} · {snapshotData.orgBranding?.tagline ?? "Athletic Performance Report"}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={handleDownloadPdf} disabled={isPdfDownloading}>
              {isPdfDownloading ? 'Downloading…' : 'Download PDF'}
            </Button>
            <Badge variant="outline">AthleteMetrics</Badge>
          </div>
        </div>

        {/* Coach / Team Report View */}
        {reportType === 'team' && (
          <>
            {/* Report Summary (team names are not in a snapshot, so they are left out) */}
            <Card>
              <CardHeader>
                <CardTitle>Report Summary</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {teamTimeframe && (
                    <div>
                      <p className="text-sm font-medium text-muted-foreground">Testing Period</p>
                      <p className="text-base font-semibold mt-1">{formatDateRange(teamTimeframe)}</p>
                    </div>
                  )}
                  <div>
                    <p className="text-sm font-medium text-muted-foreground">{labels.athletes} Tested</p>
                    <p className="text-base font-semibold mt-1">
                      {snapshotData.athleteCount ?? 0} {snapshotData.athleteCount === 1 ? labels.athlete.toLowerCase() : labels.athletes.toLowerCase()}
                    </p>
                  </div>
                  {teamMetricsList && (
                    <div className="md:col-span-2">
                      <p className="text-sm font-medium text-muted-foreground">Metrics</p>
                      <p className="text-base font-semibold mt-1 wrap-break-word">{teamMetricsList}</p>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Coaching Insights (the coach's words, before any metrics) */}
            {insightsCard}

            <MetricsWithoutResults codes={snapshotData.metricsWithoutResults as string[] | undefined} getLabel={(code) => metricLabels[code] ?? code} />

            {/* Performance Snapshot */}
            {teamStatistics.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Performance Snapshot</CardTitle>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Test</TableHead>
                        <TableHead>{labels.team} Average</TableHead>
                        {benchmarkColumns.map((name) => (
                          <TableHead key={name}>{name}</TableHead>
                        ))}
                        <TableHead>Top Performer</TableHead>
                        <TableHead>Range</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {teamStatistics.map((stat: any) => {
                        const benchmarkMap = new Map<string, any>();
                        if (Array.isArray(stat.benchmarks)) {
                          stat.benchmarks.forEach((b: any) => benchmarkMap.set(b.name, b));
                        }
                        const units = stat.units || '';
                        return (
                          <TableRow key={stat.metric}>
                            <TableCell className="font-medium align-top">
                              <MetricExplanation
                                label={metricLabels[stat.metric] || stat.metric}
                                explanation={metricExplanations[stat.metric]}
                              />
                            </TableCell>
                            <TableCell>
                              {stat.average !== null && stat.average !== undefined
                                ? (isFly10Metric(stat.metric)
                                    ? formatFly10Dual(stat.average, 'time-first', true)
                                    : (metricFormats?.[stat.metric] ? formatMeasurement(stat.average, metricFormats[stat.metric]) : `${stat.average.toFixed(2)} ${units}`))
                                : "N/A"}
                            </TableCell>
                            {benchmarkColumns.map((name) => {
                              const b = benchmarkMap.get(name);
                              if (!b) return <TableCell key={name}>-</TableCell>;
                              if (b.minValue != null && b.maxValue != null) {
                                return (
                                  <TableCell key={name}>
                                    <span style={b.tierColor ? { color: resolveTierText(b.tierColor) } : undefined}>
                                      {(metricFormats?.[stat.metric] ? `${formatMeasurement(b.minValue, metricFormats[stat.metric])} - ${formatMeasurement(b.maxValue, metricFormats[stat.metric])}` : `${formatRecorded(b.minValue)} - ${formatRecorded(b.maxValue)} ${units}`)}
                                    </span>
                                  </TableCell>
                                );
                              }
                              if (b.value != null) {
                                return (
                                  <TableCell key={name}>
                                    {(metricFormats?.[stat.metric] ? formatMeasurement(b.value, metricFormats[stat.metric]) : `${formatRecorded(b.value)} ${units}`)}
                                  </TableCell>
                                );
                              }
                              return <TableCell key={name}>-</TableCell>;
                            })}
                            <TableCell>
                              {stat.topPerformer ? (
                                <div>
                                  <div className="font-medium">{stat.topPerformer.userName}</div>
                                  <div className="text-sm text-muted-foreground">
                                    {stat.topPerformer.value !== null && stat.topPerformer.value !== undefined
                                      ? (isFly10Metric(stat.metric)
                                          ? formatFly10Dual(stat.topPerformer.value)
                                          : (metricFormats?.[stat.metric] ? formatMeasurement(stat.topPerformer.value, metricFormats[stat.metric]) : `${formatRecorded(stat.topPerformer.value)} ${units}`))
                                      : "N/A"}
                                  </div>
                                </div>
                              ) : (
                                unrankedMetrics?.includes(stat.metric) ? "-" : "N/A"
                              )}
                            </TableCell>
                            <TableCell>
                              {stat.min !== null && stat.min !== undefined && stat.max !== null && stat.max !== undefined
                                ? (isFly10Metric(stat.metric)
                                    ? `${formatFly10Dual(stat.min)} - ${formatFly10Dual(stat.max)}`
                                    : (metricFormats?.[stat.metric] ? `${formatMeasurement(stat.min, metricFormats[stat.metric])} - ${formatMeasurement(stat.max, metricFormats[stat.metric])}` : `${formatRecorded(stat.min)} - ${formatRecorded(stat.max)} ${units}`))
                                : "N/A"}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}

            {/* Composite Index Rankings — only when composite is enabled */}
            {hasComposite && (
              <Card>
                <CardHeader>
                  <CardTitle>Composite Index Rankings</CardTitle>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">Rank</TableHead>
                        <TableHead>Athlete</TableHead>
                        <TableHead>Composite Score</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {athleteRankings.map((a: any, idx: number) => (
                        <TableRow key={a.userId}>
                          <TableCell>
                            {a.compositeIndex === undefined ? "-" : (
                              <Badge variant={idx < 3 ? "default" : "secondary"}>
                                #{idx + 1}
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell className="font-medium">{a.userName}</TableCell>
                          <TableCell>{a.compositeIndex?.toFixed(2) ?? "N/A"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}

            {/* Charts (additive — gated by resolveTeamChartSelection, same as TeamReportView) */}
            {teamSel.benchmarkStanding && (
              <TeamBenchmarkStandingSection
                teamStatistics={teamStatistics}
                metricLabels={metricLabels}
                metricUnits={metricUnits}
                metricFormats={metricFormats}
                metricDirections={teamMetricDirections}
                athleteRankings={athleteRankings}
                timeframe={snapshotData.reportConfig?.timeframe}
              />
            )}

            {teamSel.trends && teamTrends && Object.keys(teamTrends).length > 0 && (
              <TeamTrendSection trends={teamTrends} metricLabels={metricLabels} metricUnits={metricUnits} metricFormats={metricFormats} metricGroups={metricGroups} />
            )}

            {/* teamName falls back to comparisonLabel (the cohort filter label,
                e.g. "Varsity Squad, Male") since the public view has no live
                teams list to build a richer name from the way the coach view's
                getTeamNames() does. Known limitation: an unfiltered whole-org
                report has no comparisonLabel, so these tooltips show
                "Team: Independent" here even though the coach view shows the
                real team name(s) for the same report. */}
            {teamSel.boxSwarm && teamDistributions && Object.keys(teamDistributions).length > 0 && (
              <TeamBoxSwarmSection
                metricGroups={metricGroups}
                distributions={teamDistributions}
                metricLabels={metricLabels}
                generatedAt={generatedAt}
                teamName={snapshotData.comparisonLabel}
              />
            )}

            {teamSel.leaderboard && (
              <LeaderboardBarSection
                metricGroups={metricGroups}
                athleteRankings={athleteRankings}
                teamStatistics={teamStatistics}
                metricLabels={metricLabels}
                generatedAt={generatedAt}
                teamName={snapshotData.comparisonLabel}
                unrankedMetrics={unrankedMetrics}
              />
            )}

            {teamSel.tierDistribution && teamTierDistributions.length > 0 && (
              <TierDistributionChartSection tierDistributions={teamTierDistributions} metricLabels={metricLabels} />
            )}

            {/* Glossary of metrics (Team) */}
            {Object.keys(metricExplanations).length > 0 && (
              <ReportMetricsGlossary
                explanations={metricExplanations}
                metricOrder={glossaryOrder}
              />
            )}
          </>
        )}

        {/* Individual Report View */}
        {reportType === "individual" && athlete && (
          <>
            {/* Athlete Info */}
            <Card>
              <CardHeader>
                <CardTitle>Athlete Information</CardTitle>
              </CardHeader>
              <CardContent>
                <div>
                  <h3 className="text-lg font-semibold">{athlete.userName}</h3>
                  {athlete.teams && athlete.teams.length > 0 && (
                    <p className="text-muted-foreground">{athlete.teams[0]}</p>
                  )}
                  {athlete.age && (
                    <p className="text-muted-foreground">Age: {athlete.age}</p>
                  )}
                  {athlete.gender && (
                    <p className="text-muted-foreground">Gender: {athlete.gender}</p>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Coaching Insights (the coach's words, before any metrics) */}
            {insightsCard}

            <MetricsWithoutResults codes={snapshotData.metricsWithoutResults as string[] | undefined} getLabel={(code) => metricLabels[code] ?? code} />

            {/* Performance Table */}
            {athlete.measurements && Object.keys(athlete.measurements).length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Performance Summary</CardTitle>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Metric</TableHead>
                        <TableHead>Best Result</TableHead>
                        {showComparison && <TableHead>{labels.team} Average</TableHead>}
                        {showComparison && <TableHead>Percentile</TableHead>}
                        <TableHead>Benchmarks and notes</TableHead>
                      </TableRow>
                    </TableHeader>
                    {groupedCodes(Object.keys(athlete.measurements), metricGroups).map((g) => (
                      <TableBody key={g.group ?? 'all'}>
                        <MetricGroupRowHeading label={g.label} colSpan={3 + (showComparison ? 2 : 0)} />
                        {g.codes.map((metricCode) => {
                          const value = athlete.measurements[metricCode];
                        const percentile = athlete.percentiles?.[metricCode];
                        const teamAverage = athlete.teamAverages?.[metricCode];
                        const benchmarks = athlete.benchmarkComparisons?.[metricCode] || [];
                        const resultNote = athlete.resultNotes?.[metricCode];
                        const unratedNote = athlete.unratedNotes?.[metricCode];
                        const metricLabel = metricLabels[metricCode] || metricCode;
                        const unit = metricUnits[metricCode] || '';

                        return (
                          <TableRow key={metricCode}>
                            <TableCell className="font-medium align-top">
                              <MetricExplanation
                                label={metricLabel}
                                explanation={metricExplanations[metricCode]}
                              />
                            </TableCell>
                            <TableCell>
                              {typeof value === 'number'
                                ? (isFly10Metric(metricCode)
                                    ? formatFly10Dual(value)
                                    : (metricFormats?.[metricCode] ? formatMeasurement(value, metricFormats[metricCode]) : `${formatRecorded(value)}${unit ? ` ${unit}` : ''}`))
                                : "N/A"}
                            </TableCell>
                            {showComparison && (
                              <TableCell>
                                {typeof teamAverage === 'number'
                                  ? (isFly10Metric(metricCode)
                                      ? formatFly10Dual(teamAverage, 'time-first', true)
                                      : (metricFormats?.[metricCode] ? formatMeasurement(teamAverage, metricFormats[metricCode]) : `${teamAverage.toFixed(2)}${unit ? ` ${unit}` : ''}`))
                                  : "N/A"}
                              </TableCell>
                            )}
                            {showComparison && (
                              <TableCell>
                                {typeof percentile === 'number' ? (
                                  <Badge>{percentile.toFixed(1)}th percentile</Badge>
                                ) : (
                                  "N/A"
                                )}
                              </TableCell>
                            )}
                            <TableCell>
                              <div className="space-y-2">
                                <ResultNote result={resultNote} unrated={unratedNote} />
                                {benchmarks.map((b: any, idx: number) => (
                                  <div key={idx}>
                                    {b.tierName ? (
                                      <div className="flex items-center gap-2">
                                        <span className="text-sm font-medium">{b.tierGroupName || b.benchmarkName}:</span>
                                        <TierBadge
                                          tierName={b.tierName}
                                          tierColor={b.tierColor || 'gray'}
                                          tierOrder={b.tierOrder}
                                          nextTierName={b.nextTierName}
                                          distanceToNextTier={b.distanceToNextTier}
                                          unit={unit}
                                          format={metricFormats?.[metricCode]}
                                          showProgress={true}
                                        />
                                      </div>
                                    ) : (
                                      <div className="text-sm">
                                        <span className="font-medium">{b.benchmarkName}:</span>{" "}
                                        {isFly10Metric(metricCode)
                                          ? formatFly10Dual(b.benchmarkValue)
                                          : (metricFormats?.[metricCode] ? formatMeasurement(b.benchmarkValue, metricFormats[metricCode]) : `${formatRecorded(b.benchmarkValue)}${unit ? ` ${unit}` : ''}`)}
                                        {!resultNote && !unratedNote?.hidden && (
                                          <Badge
                                            variant={b.meetsOrExceeds ? "default" : "secondary"}
                                            className="ml-2"
                                          >
                                            {b.meetsOrExceeds ? "✓ Meets" : "✗ Below"}
                                          </Badge>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                ))}
                                {benchmarks.length === 0 && !hasResultNote({ result: resultNote, unrated: unratedNote }) && "-"}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                        })}
                      </TableBody>
                    ))}
                  </Table>
                  <ResultGrowthLine athlete={athlete} />
                </CardContent>
              </Card>
            )}

            {sel.radar && athlete?.percentiles && Object.keys(athlete.percentiles).length >= 3 && (
              <PercentileRadarSection
                athleteId={athlete.userId}
                athleteName={athlete.userName}
                percentiles={athlete.percentiles}
                measurements={athlete.measurements}
                unrankedMetrics={unrankedMetrics}
              />
            )}

            {sel.benchmarkStanding && athlete?.benchmarkComparisons &&
              Object.values(athlete.benchmarkComparisons).some((cs: any) =>
                cs && cs.length > 0
              ) && (
              <Card>
                <CardHeader><CardTitle>Benchmark Standing</CardTitle></CardHeader>
                <CardContent className="space-y-4">
                  {groupedCodes(Object.keys(athlete.benchmarkComparisons), metricGroups).map((g) => (
                    <div key={g.group ?? 'all'} data-metric-group={g.group ?? undefined} data-metric-group-label={g.label ?? undefined} data-metric-section="standing" className="space-y-4">
                      <MetricGroupHeading label={g.label} />
                      {g.codes.map((code) => {
                        const comps: any = athlete.benchmarkComparisons[code];
                    const list = comps || [];
                    const tiered = list.find((c: any) => c.allTiers && c.allTiers.length > 0);
                    if (tiered) {
                      return (
                        <TierProgressChart
                          key={code}
                          label={metricLabels[code] || code}
                          metricCode={code}
                          comparison={tiered}
                          unit={metricUnits[code]}
                          format={metricFormats?.[code]}
                        />
                      );
                    }
                    return list.map((c: any, i: number) => (
                      <BenchmarkStandingBar
                        key={`${code}-${i}`}
                        label={metricLabels[code] || code}
                        metricCode={code}
                        comparison={c}
                        unit={metricUnits[code]}
                        format={metricFormats?.[code]}
                      />
                    ));
                      })}
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            {sel.trends && trends && Object.keys(trends).length > 0 && (
              <TrendSection
                metricGroups={metricGroups}
                trends={trends}
                metricLabels={metricLabels}
                metricUnits={metricUnits}
                metricFormats={metricFormats}
              />
            )}

            {sel.distribution && snapshotData.distributions && Object.keys(snapshotData.distributions).length > 0 && (
              <DistributionSection
                metricGroups={metricGroups}
                athleteName={snapshotData.athlete?.userName ?? ''}
                distributions={snapshotData.distributions}
                metricLabels={metricLabels}
                metricUnits={metricUnits}
                metricFormats={metricFormats}
                percentiles={snapshotData.athlete?.percentiles}
                comparisonLabel={snapshotData.comparisonLabel}
                unrankedMetrics={unrankedMetrics}
              />
            )}

            {sel.fvProfile && Boolean(snapshotData.fvProfileUnverified) && (
              <p className="text-sm text-muted-foreground">No force-velocity profile from verified results</p>
            )}

            {sel.fvProfile && fvProfile && (
              <FvProfileSection
                athleteName={snapshotData.athlete?.userName ?? ''}
                fvProfile={fvProfile}
              />
            )}

            {runDetail.sprintRuns !== 'off' && sprintRunMeasurements && sprintRunMeasurements.length > 0 && (
              <SprintRunsCard
                measurements={sprintRunMeasurements}
                reportMode
                detail={runDetail.sprintRuns}
                cappedFrom={sprintRunsFrom}
                showBestFlies={!hasFlyRunRows}
              />
            )}

            {runDetail.flyRuns !== 'off' && (flyRunMeasurements?.length ?? 0) > 0 && (
              <FlyingRunsCard flyRows={flyRunMeasurements} reportMode cappedFrom={flyRunsFrom} />
            )}

            {(runDetail.sprintRuns !== 'off' || runDetail.flyRuns !== 'off') && snapshotData.runMedia && (
              <RunMediaReportCard items={snapshotData.runMedia as ReportRunMedia[]} />
            )}

            {/* Glossary of metrics (Individual) */}
            {Object.keys(metricExplanations).length > 0 && (
              <ReportMetricsGlossary
                explanations={metricExplanations}
                metricOrder={glossaryOrder}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
