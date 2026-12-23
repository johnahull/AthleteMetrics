/**
 * Edit a saved team or individual report: name, description, timeframe, metrics, benchmarks and charts.
 * Report data is computed on every view, so saving the config is enough. Eval reports are frozen.
 */
import { useMemo, useState } from "react";
import { Link, Redirect, useLocation, useParams } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, X } from "lucide-react";
import type { OrganizationBenchmarkWithDetails } from "@shared/schema";
import { isGroupComparisonOn, withRunLevel } from "@shared/report-charts";
import type { Report } from "@/types/report-types";
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";
import { canManageEvent } from "@/lib/event-permissions";
import { useOrganizationMetrics } from "@/lib/metrics-api";
import { useOrganizationBenchmarks, useSiteBenchmarksForOrg } from "@/lib/benchmarks-api";
import { benchmarkSetKeys, fetchBenchmarkSet, useBenchmarkSets } from "@/lib/benchmark-sets-api";
import { useReport, useUpdateReport } from "@/hooks/use-reports";
import { useContextualLabels } from "@/hooks/useContextualLabels";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { MetricPicker } from "@/components/reports/template-fields/MetricPicker";
import { BenchmarkFields } from "@/components/reports/template-fields/BenchmarkFields";
import { ChartChoices } from "@/components/reports/template-fields/ChartChoices";
import { TimeframeFields } from "@/components/reports/template-fields/TimeframeFields";
import { chartItems } from "@/components/reports/template-fields/chart-items";
import { resolveBenchmarkSelection } from "@/components/reports/benchmark-selection";
import {
  buildReportUpdate,
  isTimeframeValid,
  reportToForm,
  type EditCharts,
  type ReportEditForm,
} from "@/components/reports/report-edit";

export default function ReportEdit() {
  const { id } = useParams<{ id: string }>();
  const { user, userOrganizations } = useAuth();
  // Always refetch: a save replaces the whole config, so a cached copy could undo a newer change
  const { data: report, isLoading, isFetchedAfterMount, isError, refetch } = useReport(id ?? "", { refetchOnMount: "always" });

  if (isLoading || !isFetchedAfterMount) return <div className="p-4 sm:p-6"><Skeleton className="h-64" /></div>;
  if (isError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 p-4 sm:p-6">
        <p className="text-destructive">Could not load the report.</p>
        <Button variant="outline" onClick={() => void refetch()}>Retry</Button>
      </div>
    );
  }
  if (!report || report.reportType === "eval" || !canManageEvent(user, userOrganizations, report)) {
    return <Redirect to={`/reports/${id}`} />;
  }
  return <EditForm key={report.id} report={report} />;
}

function EditForm({ report }: { report: Report }) {
  const organizationId = report.organizationId;
  const reportPath = `/reports/${report.id}`;
  const [, navigate] = useLocation();
  const labels = useContextualLabels();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const update = useUpdateReport(report.id);

  const [form, setForm] = useState<ReportEditForm>(() => reportToForm(report));
  const patch = (changes: Partial<ReportEditForm>) => setForm((cur) => ({ ...cur, ...changes }));
  // Site benchmarks that reached the report through a set may not be enabled for the org; keep their rows listed
  const [listedSiteIds, setListedSiteIds] = useState<string[]>(form.site);

  const metricsQuery = useOrganizationMetrics(organizationId, true);
  // Switched-off rows too, so they are not listed as active
  const benchmarksQuery = useOrganizationBenchmarks(organizationId, true);
  const siteQuery = useSiteBenchmarksForOrg(organizationId);
  const setsQuery = useBenchmarkSets(organizationId);

  // Same source of truth the wizard uses: the Force-Velocity chart needs the site AND the org module on
  const { data: siteSettings } = useQuery<{ sprintFvEnabled?: boolean }>({
    queryKey: ["/api/site-settings/public"],
    queryFn: async () => (await apiRequest("GET", "/api/site-settings/public")).json(),
    staleTime: 5 * 60 * 1000,
  });
  const { data: org } = useQuery<{ sprintFvEnabled?: boolean }>({
    queryKey: [`/api/organizations/${organizationId}`],
    queryFn: async () => (await apiRequest("GET", `/api/organizations/${organizationId}`)).json(),
    staleTime: 5 * 60 * 1000,
  });
  const fvEnabled = (siteSettings?.sprintFvEnabled ?? false) && (org?.sprintFvEnabled ?? false);

  const allBenchmarks = useMemo(() => {
    const rows = benchmarksQuery.data ?? [];
    const enabled = rows.filter((b) => b.isEnabled !== false);
    const known = new Set(rows.map((b) => b.benchmarkId));
    const extra = (siteQuery.data ?? [])
      .filter((b) => listedSiteIds.includes(b.id) && !known.has(b.id))
      .map((b) => ({ ...b, benchmarkId: b.id, benchmarkType: "site" }) as unknown as OrganizationBenchmarkWithDetails);
    return [...enabled, ...extra];
  }, [benchmarksQuery.data, siteQuery.data, listedSiteIds]);

  const listsReady = !metricsQuery.isLoading && !benchmarksQuery.isLoading && !siteQuery.isLoading;
  const listsFailed = !!(metricsQuery.error || benchmarksQuery.error || siteQuery.error);
  const enabledMetricCodes = new Set((metricsQuery.data ?? []).map((m) => m.metricCode));
  const knownIds = new Set(allBenchmarks.map((b) => b.benchmarkId));
  const checkLists = listsReady && !listsFailed;
  const unavailableMetrics = checkLists ? form.metrics.filter((c) => !enabledMetricCodes.has(c)) : [];
  const unavailableBenchmarks = checkLists ? [...form.site, ...form.custom].filter((b) => !knownIds.has(b)) : [];

  const toggleMetric = (code: string) =>
    patch({ metrics: form.metrics.includes(code) ? form.metrics.filter((c) => c !== code) : [...form.metrics, code] });
  const removeBenchmark = (id: string) =>
    patch({ site: form.site.filter((x) => x !== id), custom: form.custom.filter((x) => x !== id) });

  const [loadingSets, setLoadingSets] = useState(0);
  // A set is expanded into single picks at once, so any of its benchmarks can be removed again before saving
  const addSet = async (setId: string) => {
    setLoadingSets((n) => n + 1);
    try {
      const set = await queryClient.fetchQuery({
        queryKey: benchmarkSetKeys.detail(organizationId, setId),
        queryFn: () => fetchBenchmarkSet(organizationId, setId),
      });
      setForm((cur) => ({ ...cur, ...resolveBenchmarkSelection([set], cur.site, cur.custom) }));
      setListedSiteIds((cur) => resolveBenchmarkSelection([set], cur, []).site);
    } catch {
      toast({ title: "Could not add the benchmark set", description: "Please try again.", variant: "destructive" });
    } finally {
      setLoadingSets((n) => n - 1);
    }
  };

  const setCharts = (change: (charts: EditCharts) => EditCharts) =>
    setForm((cur) => ({ ...cur, charts: change(cur.charts), chartsTouched: true }));

  const config = report.config as { eventId?: string; compositeIndex?: { enabled: boolean; weights?: Record<string, number> } };
  const unweighted = config.compositeIndex?.enabled
    ? form.metrics.filter((c) => config.compositeIndex?.weights?.[c] === undefined)
    : [];
  const hasResultNotes = Object.keys((report as { resultNotes?: object | null }).resultNotes ?? {}).length > 0;
  const comparisonOff = !isGroupComparisonOn(report.config as { groupComparison?: boolean });
  const canSave =
    !!form.name.trim() && form.metrics.length > 0 && (!!config.eventId || isTimeframeValid(form.timeframe)) &&
    listsReady && !loadingSets && !update.isPending;

  const save = async () => {
    try {
      await update.mutateAsync(buildReportUpdate(report, form, fvEnabled));
      navigate(reportPath);
    } catch {
      // the hook shows the error
    }
  };

  return (
    <div className="p-4 sm:p-6">
      <Link href={reportPath} className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to report
      </Link>
      <h1 className="mb-6 mt-2 text-2xl font-semibold">Edit report</h1>

      <div className="grid max-w-3xl gap-y-6">
        <Card className="border-yellow-200 bg-yellow-50">
          <CardContent className="space-y-1 pt-6 text-sm text-yellow-900">
            <p>Athletes you sent this report to will see the changes.</p>
            <p>
              Existing public links keep the old results, metrics and benchmarks. Name, description, coaching insights and
              result notes update on them too. Revoke old links and create new ones to share the changes.
            </p>
            {report.coachingInsights && <p>The coaching insights were written for the previous settings. Review or regenerate them after saving.</p>}
            {hasResultNotes && <p>Check your edited result notes after saving.</p>}
          </CardContent>
        </Card>

        <div className="grid gap-y-4">
          <div>
            <Label htmlFor="report-name">Report name *</Label>
            <Input id="report-name" value={form.name} maxLength={200} onChange={(e) => patch({ name: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="report-description">Description</Label>
            <Textarea id="report-description" value={form.description} onChange={(e) => patch({ description: e.target.value })} />
          </div>
        </div>

        <section className="grid gap-y-3" aria-labelledby="timeframe-heading">
          <h2 id="timeframe-heading" className="text-lg font-semibold">Timeframe</h2>
          {config.eventId ? (
            <p className="text-sm text-muted-foreground">This is an event report, so its timeframe cannot be changed.</p>
          ) : (
            <>
              <TimeframeFields value={form.timeframe} onChange={(timeframe) => patch({ timeframe })} />
              {!isTimeframeValid(form.timeframe) && (
                <p role="alert" className="text-sm text-destructive">Choose a start date on or before the end date.</p>
              )}
            </>
          )}
        </section>

        <section className="grid gap-y-3" aria-labelledby="metrics-heading">
          <h2 id="metrics-heading" className="text-lg font-semibold">Metrics *</h2>
          <MetricPicker
            metrics={metricsQuery.data}
            isLoading={metricsQuery.isLoading}
            error={metricsQuery.error}
            selected={form.metrics}
            onToggle={toggleMetric}
          />
          {unavailableMetrics.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {unavailableMetrics.map((code) => (
                <Badge key={code} variant="outline" className="gap-1">
                  Unavailable: {code}
                  <button type="button" className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Remove ${code}`} onClick={() => toggleMetric(code)}>
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
            </div>
          )}
          {unweighted.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {unweighted.join(", ")} has no composite index weight, so it does not count toward the ranking.
            </p>
          )}
        </section>

        <section className="grid gap-y-3" aria-labelledby="benchmarks-heading">
          <h2 id="benchmarks-heading" className="text-lg font-semibold">Benchmarks</h2>
          <p className="text-sm text-muted-foreground">
            To remove some, press Selected only and uncheck them. Clear visible removes everything shown.
          </p>
          <BenchmarkFields
            organizationId={organizationId}
            benchmarkSets={setsQuery.data}
            benchmarkSetsLoading={setsQuery.isLoading}
            setIds={[]}
            onAddSet={(id) => void addSet(id)}
            onRemoveSet={() => {}}
            setQueries={[]}
            setsReady
            allBenchmarks={allBenchmarks}
            benchmarksLoading={benchmarksQuery.isLoading || siteQuery.isLoading}
            benchmarksError={benchmarksQuery.error || siteQuery.error}
            siteIds={form.site}
            customIds={form.custom}
            onBenchmarksChange={({ site, custom }) => patch({ site, custom })}
            setContext={{}}
            listContext={{}}
          />
          {unavailableBenchmarks.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {unavailableBenchmarks.map((id) => (
                <Badge key={id} variant="outline" className="gap-1">
                  Unavailable benchmark {id.slice(-6)}
                  <button type="button" className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Remove unavailable benchmark ${id.slice(-6)}`} onClick={() => removeBenchmark(id)}>
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
            </div>
          )}
        </section>

        <section className="grid gap-y-3" aria-labelledby="charts-heading">
          <h2 id="charts-heading" className="text-lg font-semibold">Charts</h2>
          <div className="grid gap-y-3 rounded-lg border bg-muted/30 p-4">
            <ChartChoices
              items={chartItems(report.reportType === "team" ? "team" : "individual", labels, fvEnabled)}
              value={form.charts}
              isDisabled={(key) => report.reportType === "individual" && comparisonOff && (key === "radar" || key === "distribution")}
              onChange={(key, checked) => setCharts((charts) => ({ ...charts, [key]: checked }))}
              onLevelChange={(key, level) => setCharts((charts) => withRunLevel(charts, key, level))}
            />
          </div>
        </section>

        {loadingSets > 0 && <p role="status" className="text-sm text-muted-foreground">Adding the benchmark set...</p>}
        <div className="flex gap-x-2 border-t pt-4">
          <Button type="button" onClick={save} disabled={!canSave}>
            {update.isPending ? "Saving..." : "Save changes"}
          </Button>
          <Button asChild variant="outline">
            <Link href={reportPath}>Cancel</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
