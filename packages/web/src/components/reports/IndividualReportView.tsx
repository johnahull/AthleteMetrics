import { useState, useEffect, useCallback } from "react";
import { useGenerateReport } from "@/hooks/use-reports";
import { useReportPdf } from "@/hooks/use-report-pdf";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ReportLoadingState } from "./ReportLoadingState";
import { ReportErrorState } from "./ReportErrorState";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { TierBadge } from "@/components/benchmarks/TierBadge";
import { FileDown, Share2, Send } from "lucide-react";
import { LlmExportButton } from "@/components/athletes/LlmExportButton";
import { useAuth } from "@/lib/auth";
import { getOrgRole } from "@/lib/org-roles";
import { buildReportLlmExport } from "./report-llm-export";
import { ShareReportDialog } from "./ShareReportDialog";
import { SendReportToAthleteDialog } from "./SendReportToAthleteDialog";
import { CoachingInsightsCard } from "./CoachingInsightsCard";
import { ReadOnlyCoachingInsights } from "./ReadOnlyCoachingInsights";
import { useOrganizationDetails } from "@/hooks/use-organization-details";
import { MetricExplanation } from "./MetricExplanation";
import { MetricsWithoutResults } from "@/components/reports/MetricsWithoutResults";
import { ResultNote, ResultGrowthLine, hasResultNote } from "@/components/reports/ResultNote";
import { ResultNoteEditor } from "@/components/reports/ResultNoteEditor";
import { DraftResultNotesButton } from "@/components/reports/ResultNoteDraftButton";
import { MetricGroupRowHeading, MetricGroupHeading } from "./MetricGroupHeading";
import { groupedCodes } from "@/lib/metric-groups";
import { sortCodesByGroups } from "@shared/metric-order";
import { ReportMetricsGlossary } from "./ReportMetricsGlossary";
import { TrendSection } from "@/components/reports/TrendSection";
import { PercentileRadarSection } from "@/components/reports/PercentileRadarSection";
import { DistributionSection } from "@/components/reports/DistributionSection";
import { FvProfileSection } from "@/components/reports/FvProfileSection";
import { SprintRunsCard } from "@/components/athlete/SprintRunsCard";
import { hasFlyRunInTiles } from "@/utils/fly-runs";
import { FlyingRunsCard } from "@/components/athlete/FlyingRunsCard";
import { RunMediaReportCard } from '@/components/reports/RunMediaReportCard';
import { isGroupComparisonOn, resolveChartSelection, resolveRunDetail } from "@shared/report-charts";
import { TierProgressChart } from "@/components/charts/TierProgressChart";
import { BenchmarkStandingBar } from "@/components/charts/BenchmarkStandingBar";
import { format } from "date-fns";
import { isFly10Metric, formatFly10Dual } from "@/utils/fly10-conversion";
import { formatMeasurement, formatRecorded } from "@shared/duration-format";
import { extractAthleteId } from "./report-utils";
import type { Report } from "@/types/report-types";

interface IndividualReportViewProps {
  report: Report;
  /** A report shared with the athlete: same sections, but no coach controls whatever role the viewer holds */
  readOnly?: boolean;
}

export function IndividualReportView({ report, readOnly = false }: IndividualReportViewProps) {
  const [showShareDialog, setShowShareDialog] = useState(false);
  const [showSendDialog, setShowSendDialog] = useState(false);
  const generateReport = useGenerateReport(report.id);
  const [reportData, setReportData] = useState<any>(null);
  const { toast } = useToast();
  const { user, userOrganizations } = useAuth();

  // LLM export is a coaching tool — athletes don't see the button even on their own report.
  // Judged by the role in the report's own organization, not the session role (first org by name).
  const orgRole = getOrgRole(user, userOrganizations, report.organizationId);
  const canExportForLlm = !readOnly && (orgRole === "site_admin" || orgRole === "coach" || orgRole === "org_admin");

  // Determine if AI is enabled for this organization
  const { data: organization } = useOrganizationDetails(readOnly ? null : report.organizationId);

  const aiEnabled = organization?.aiEnabled && organization?.aiEnabledBySiteAdmin;

  // Extract athleteId from config using shared utility
  const athleteId = extractAthleteId(report.config as { athleteId?: string; athleteIds?: string[] });

  // Error handler for PDF download
  const handlePdfError = useCallback((error: Error) => {
    toast({
      variant: "destructive",
      title: "Download Failed",
      description: error.message || "Failed to download PDF. Please try again.",
    });
  }, [toast]);

  // PDF download hook
  const { downloadPdf, isDownloading: isPdfDownloading } = useReportPdf({
    reportId: report.id,
    reportName: report.name,
    onError: handlePdfError,
  });

  useEffect(() => {
    if (!athleteId) {
      return;
    }

    generateReport.mutate({ athleteId }, {
      onSuccess: (data) => {
        setReportData(data);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report.id, athleteId]);

  const handleDownloadPDF = () => {
    if (athleteId) {
      downloadPdf({ athleteId });
    }
  };

  if (generateReport.isPending || !reportData) {
    const status = generateReport.isPending
      ? "Pending"
      : "Waiting for data";
    return <ReportLoadingState message="Generating report..." status={status} />;
  }

  if (generateReport.isError) {
    return (
      <ReportErrorState
        message="Failed to generate report. Please try again."
        errorDetails={generateReport.error?.message || 'Unknown error'}
      />
    );
  }

  const { athlete, metricLabels, metricUnits, metricFormats, metricExplanations, trends, distributions } = reportData;
  const measurementCodes = athlete?.measurements ? sortCodesByGroups(Object.keys(athlete.measurements), reportData.metricGroups) : [];
  const sel = resolveChartSelection(reportData.reportConfig);
  const runDetail = resolveRunDetail(reportData.reportConfig);
  const showComparison = isGroupComparisonOn(reportData.reportConfig);

  return (
    <div className="space-y-6">
      {/* Header */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap justify-between items-start gap-4">
            <div>
              <CardTitle className="text-2xl">{report.name}</CardTitle>
              {report.description && (
                <p className="text-muted-foreground mt-2">{report.description}</p>
              )}
              {athlete && (
                <div className="mt-4">
                  <h3 className="text-lg font-semibold">
                    {athlete.userName}
                  </h3>
                  {athlete.age && (
                    <p className="text-muted-foreground">Age: {athlete.age}</p>
                  )}
                  {athlete.gender && (
                    <p className="text-muted-foreground">Gender: {athlete.gender}</p>
                  )}
                  {athlete.sports && athlete.sports.length > 0 && (
                    <p className="text-muted-foreground">
                      Sport{athlete.sports.length > 1 ? 's' : ''}: {athlete.sports.join(', ')}
                    </p>
                  )}
                  {athlete.teams && athlete.teams.length > 0 && (
                    <p className="text-muted-foreground">
                      Team{athlete.teams.length > 1 ? 's' : ''}: {athlete.teams.join(', ')}
                    </p>
                  )}
                </div>
              )}
              <p className="text-sm text-muted-foreground mt-2">
                Generated on {format(new Date(reportData.generatedAt), "PPP")}
              </p>
            </div>
            <div className="flex gap-2 flex-wrap">
              {canExportForLlm && athleteId && (
                <LlmExportButton
                  athleteId={athleteId}
                  // The `AthletePerformance` DTO's `userName` is mapped from
                  // the underlying user's `fullName` in report-service.ts:549
                  // — it is the athlete's display name, not a login handle,
                  // despite the field name suggesting otherwise.
                  athleteName={athlete?.userName}
                  label="report"
                  buildContent={(f) => buildReportLlmExport(report, reportData, f)}
                />
              )}
              <Button variant="outline" onClick={handleDownloadPDF} disabled={isPdfDownloading}>
                <FileDown className="h-4 w-4 mr-2" />
                {isPdfDownloading ? "Downloading..." : "Export PDF"}
              </Button>
              {!readOnly && (
                <>
                  <Button variant="outline" onClick={() => setShowShareDialog(true)}>
                    <Share2 className="h-4 w-4 mr-2" />
                    Share
                  </Button>
                  <Button variant="outline" onClick={() => setShowSendDialog(true)} data-testid="send-to-athlete-button">
                    <Send className="h-4 w-4 mr-2" />
                    Send to Athlete
                  </Button>
                </>
              )}
            </div>
          </div>
        </CardHeader>
      </Card>

      {readOnly && report.coachingInsights && (
        <ReadOnlyCoachingInsights insights={report.coachingInsights} generatedAt={report.coachingInsightsGeneratedAt} />
      )}

      {measurementCodes.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">
            No verified results for this athlete in this report yet.
          </CardContent>
        </Card>
      ) : !readOnly && (
        <CoachingInsightsCard
          reportId={report.id}
          initialInsights={report.coachingInsights}
          generatedAt={report.coachingInsightsGeneratedAt}
          model={report.coachingInsightsModel}
          aiEnabled={aiEnabled || false}
          canEditNotes={canExportForLlm}
          coachNotes={report.coachNotes}
          audience={(report.config as { audience?: "coach" | "athlete" | "parent" } | null)?.audience}
          metricOptions={measurementCodes.map((code) => ({ code, label: metricLabels?.[code] || code }))}
        />
      )}

      <MetricsWithoutResults codes={reportData.metricsWithoutResults} getLabel={(code) => metricLabels?.[code] || code} />

      {/* Performance Table */}
      {athlete.measurements && Object.keys(athlete.measurements).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Performance Summary</CardTitle>
            {canExportForLlm && <DraftResultNotesButton reportId={report.id} aiEnabled={aiEnabled || false} />}
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Metric</TableHead>
                  <TableHead>Best Result</TableHead>
                  {showComparison && <TableHead>Group Average</TableHead>}
                  {showComparison && <TableHead>Percentile</TableHead>}
                  <TableHead>Benchmarks and notes</TableHead>
                </TableRow>
              </TableHeader>
              {groupedCodes(Object.keys(athlete.measurements), reportData.metricGroups).map((g) => (
                <TableBody key={g.group ?? 'all'}>
                  <MetricGroupRowHeading label={g.label} colSpan={3 + (showComparison ? 2 : 0)} />
                  {g.codes.map((metricCode) => {
                    const value = athlete.measurements[metricCode];
                  const percentile = athlete.percentiles[metricCode];
                  const teamAverage = athlete.teamAverages?.[metricCode];
                  const benchmarks = athlete.benchmarkComparisons[metricCode] || [];
                  const resultNote = athlete.resultNotes?.[metricCode];
                  const unratedNote = athlete.unratedNotes?.[metricCode];
                  const metricLabel = metricLabels?.[metricCode] || metricCode;
                  const unit = metricUnits?.[metricCode] || '';
                  const durationFormat = metricFormats?.[metricCode];

                  return (
                    <TableRow key={metricCode}>
                      <TableCell className="font-medium align-top">
                        <MetricExplanation
                          label={metricLabel}
                          explanation={metricExplanations?.[metricCode]}
                        />
                      </TableCell>
                      <TableCell>
                        {typeof value === 'number'
                          ? (durationFormat
                              ? formatMeasurement(value, durationFormat)
                              : isFly10Metric(metricCode)
                              ? formatFly10Dual(value)
                              : `${formatRecorded(value)}${unit ? ` ${unit}` : ''}`)
                          : "N/A"}
                      </TableCell>
                      {showComparison && (
                        <TableCell>
                          {teamAverage !== undefined
                            ? (durationFormat
                                ? formatMeasurement(teamAverage, durationFormat)
                                : isFly10Metric(metricCode)
                                ? formatFly10Dual(teamAverage, 'time-first', true)
                                : `${teamAverage.toFixed(2)}${unit ? ` ${unit}` : ''}`)
                            : "N/A"}
                        </TableCell>
                      )}
                      {showComparison && (
                        <TableCell>
                          {percentile !== undefined ? (
                            <Badge>{percentile.toFixed(1)}th percentile</Badge>
                          ) : (
                            "N/A"
                          )}
                        </TableCell>
                      )}
                      <TableCell>
                        <div className="space-y-2">
                          <ResultNote result={resultNote} unrated={unratedNote} />
                          {canExportForLlm && (
                            <ResultNoteEditor
                              reportId={report.id}
                              metricCode={metricCode}
                              result={resultNote}
                              unrated={unratedNote}
                              stored={report.resultNotes?.[metricCode]}
                              onUpdated={(notes) => setReportData((d: any) => ({ ...d, athlete: { ...d.athlete, ...notes } }))}
                            />
                          )}
                          {benchmarks.map((b: any, idx: number) => (
                            <div key={idx}>
                              {b.tierName ? (
                                <div>
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-medium">{b.tierGroupName || b.benchmarkName}:</span>
                                    <TierBadge
                                      tierName={b.tierName}
                                      tierColor={b.tierColor || 'gray'}
                                      tierOrder={b.tierOrder}
                                      nextTierName={b.nextTierName}
                                      distanceToNextTier={b.distanceToNextTier}
                                      unit={unit}
                                      format={durationFormat}
                                      showProgress={true}
                                    />
                                  </div>
                                  {b.coachingNote && (
                                    <p className="mt-1 text-xs italic text-muted-foreground">
                                      {b.coachingNote}
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <div className="text-sm">
                                  <span className="font-medium">{b.benchmarkName}:</span>{" "}
                                  {durationFormat
                                    ? formatMeasurement(b.benchmarkValue, durationFormat)
                                    : isFly10Metric(metricCode)
                                    ? formatFly10Dual(b.benchmarkValue)
                                    : `${formatRecorded(b.benchmarkValue)}${unit ? ` ${unit}` : ''}`}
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
                          {/* Coaches get the editor button in an empty cell, so only readers need the dash */}
                          {benchmarks.length === 0 && !canExportForLlm && !hasResultNote({ result: resultNote, unrated: unratedNote }) && "-"}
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
          unrankedMetrics={reportData.unrankedMetrics}
        />
      )}

      {sel.benchmarkStanding && athlete?.benchmarkComparisons &&
        Object.values(athlete.benchmarkComparisons).some((cs: any) =>
          cs && cs.length > 0
        ) && (
        <Card>
          <CardHeader><CardTitle>Benchmark Standing</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            {groupedCodes(Object.keys(athlete.benchmarkComparisons), reportData.metricGroups).map((g) => (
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
                    label={metricLabels?.[code] || code}
                    metricCode={code}
                    comparison={tiered}
                    unit={metricUnits?.[code]}
                    format={metricFormats?.[code]}
                  />
                );
              }
              return list.map((c: any, i: number) => (
                <BenchmarkStandingBar
                  key={`${code}-${i}`}
                  label={metricLabels?.[code] || code}
                  metricCode={code}
                  comparison={c}
                  unit={metricUnits?.[code]}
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
        <TrendSection trends={trends} metricLabels={metricLabels} metricUnits={metricUnits} metricFormats={metricFormats} metricGroups={reportData.metricGroups} />
      )}

      {sel.distribution && distributions && Object.keys(distributions).length > 0 && (
        <DistributionSection
          metricGroups={reportData.metricGroups}
          athleteName={athlete.userName}
          distributions={distributions}
          metricLabels={metricLabels}
          metricUnits={metricUnits}
          metricFormats={metricFormats}
          percentiles={athlete.percentiles}
          comparisonLabel={reportData.comparisonLabel}
          unrankedMetrics={reportData.unrankedMetrics}
        />
      )}

      {sel.fvProfile && reportData.fvProfileUnverified && (
        <p className="text-sm text-muted-foreground">No force-velocity profile from verified results</p>
      )}

      {sel.fvProfile && reportData.fvProfile && (
        <FvProfileSection athleteName={athlete.userName} fvProfile={reportData.fvProfile} />
      )}

      {runDetail.sprintRuns !== 'off' && reportData.sprintRunMeasurements && reportData.sprintRunMeasurements.length > 0 && (
        <SprintRunsCard
          measurements={reportData.sprintRunMeasurements}
          reportMode
          detail={runDetail.sprintRuns}
          cappedFrom={reportData.sprintRunsFrom}
          showBestFlies={!hasFlyRunInTiles(reportData.flyRunMeasurements)}
        />
      )}

      {runDetail.flyRuns !== 'off' && reportData.flyRunMeasurements && reportData.flyRunMeasurements.length > 0 && (
        <FlyingRunsCard flyRows={reportData.flyRunMeasurements} reportMode cappedFrom={reportData.flyRunsFrom} />
      )}

      {(sel.sprintRuns || sel.flyRuns) && reportData.runMedia && reportData.runMedia.length > 0 && (
        <RunMediaReportCard items={reportData.runMedia} />
      )}

      {metricExplanations && measurementCodes.length > 0 && (
        <ReportMetricsGlossary
          explanations={metricExplanations}
          metricOrder={measurementCodes}
        />
      )}

      {showShareDialog && (
        <ShareReportDialog
          reportId={report.id}
          open={showShareDialog}
          onClose={() => setShowShareDialog(false)}
          athleteShareBlockedUnder13={athlete?.shareBlockedUnder13}
        />
      )}

      {!readOnly && athleteId && athlete && (
        <SendReportToAthleteDialog
          open={showSendDialog}
          onOpenChange={setShowSendDialog}
          reportId={report.id}
          reportName={report.name}
          athleteId={athleteId}
          athleteName={athlete.userName || 'Athlete'}
          athleteEmail={athlete.email}
          shareBlockedUnder13={athlete.shareBlockedUnder13}
        />
      )}
    </div>
  );
}
