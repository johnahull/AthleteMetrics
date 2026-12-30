import { useState, useEffect, useMemo, useCallback } from "react";
import { format } from "date-fns";
import { toCalendarDate } from "@/utils/date-utils";
import { useQuery, useQueries, useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Download, RotateCcw, Trash2, AlertTriangle, ArrowUpDown, ArrowUp, ArrowDown, X } from "lucide-react";
import { formatValueWithUnit } from "@/lib/metrics";
import { Gender } from "@shared/schema";
import { isLowerBetterType } from "@shared/analytics-types";
import { isRankableMetric } from "@shared/peer-comparison-exclusions";
import { DATE_CONSTANTS } from "@shared/constants";
import jsPDF from "jspdf";
import { useToast } from "@/hooks/use-toast";
import { useAvailableMetrics } from "@/hooks/use-available-metrics";
import { useMetricLabels } from "@/hooks/use-metric-labels";
import { formatMeasurement } from "@shared/duration-format";
import { StatisticsSummaryCard, type DistributionMode } from "@/components/analytics/StatisticsSummaryCard";
import { useContextualLabels } from "@/hooks/useContextualLabels";
import { useAuth } from "@/lib/auth";
import { selectedMeasurementOrg } from "@/lib/measurement-scope";
import { groupMetricCodes } from "@shared/metric-order";
import { MetricGrid, buildGridRows, sortGridRows, exportGridPdf, GRID_LEGEND, type GridColumn } from "@/components/publish/metric-grid";
import { invalidateMeasurementQueries } from '@/lib/invalidate-measurement-queries';

// More columns than this do not fit a landscape PDF page
const MAX_GRID_METRICS = 8;
// The server never returns more rows than this for one request, newest first
const ROW_LIMIT = 1000;

const isYear = (value: string) => parseInt(value) >= 1900 && parseInt(value) <= 2100;
// A date input reports years such as 0002 while the year is being typed
const isDate = (value: string) => value >= DATE_CONSTANTS.MIN_MEASUREMENT_DATE;

async function fetchMeasurements(params: string): Promise<any[]> {
  const response = await fetch(`/api/measurements?${params}`, {
    credentials: 'include',
    headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' },
  });
  // A gateway error page is not JSON
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.message || 'Failed to load measurements');
  return body;
}

export default function Publish() {
  const labels = useContextualLabels();
  const queryClient = useQueryClient();
  const { user, organizationContext, userOrganizations } = useAuth();
  // A site admin without a chosen organization sees all of them; others only read rows where they coach
  const organizationId = user?.isSiteAdmin
    ? organizationContext || undefined
    : selectedMeasurementOrg(user, organizationContext, userOrganizations);
  const { toast } = useToast();
  const { getLabel: getMetricLabel, formats: metricFormats, types: metricTypes } = useMetricLabels();

  // Get available metrics using centralized hook (filters by active+enabled); results are ranked,
  // so only metrics athletes can be ranked on (no tracking or Movement Quality, issue #805)
  const availableMetrics = useAvailableMetrics().metrics.filter((m) => isRankableMetric(m.code, m.metricType));

  const [filters, setFilters] = useState({
    teamIds: [] as string[],
    birthYearFrom: "",
    birthYearTo: "",
    metric: "",
    sport: "",
    dateFrom: "",
    dateTo: "",
    gender: "all",  // Default to show all genders, user can filter as needed
  });

  // Metrics shown next to filters.metric; any entry switches the results to one row per athlete
  const [extraMetrics, setExtraMetrics] = useState<string[]>([]);
  const isGrid = extraMetrics.length > 0;

  const [selectedMeasurements, setSelectedMeasurements] = useState<Set<string>>(new Set());
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [showView, setShowView] = useState<"best_by_athlete" | "best_by_measurement" | "all">("best_by_athlete");
  const [itemsPerPage, setItemsPerPage] = useState<number>(25);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [distributionMode, setDistributionMode] = useState<DistributionMode>(
    () => (localStorage.getItem('distributionMode') as DistributionMode) || 'quartiles'
  );

  const { data: teams = [], isError: teamsFailed } = useQuery<any[]>({
    queryKey: organizationId ? ["/api/teams", organizationId] : ["/api/teams"],
    // With no organization chosen, the app's default query function reads the key as the URL
    ...(organizationId && {
      queryFn: async () => {
        const response = await fetch(`/api/teams?organizationId=${organizationId}`, { credentials: 'include' });
        if (!response.ok) throw new Error('Could not load teams');
        return response.json();
      },
    }),
  });

  const paramsFor = (metric: string) => {
    const params = new URLSearchParams({ metric });
    if (organizationId) params.append('organizationId', organizationId);
    if (filters.teamIds.length > 0) params.append('teamIds', filters.teamIds.join(','));
    if (isYear(filters.birthYearFrom)) params.append('birthYearFrom', filters.birthYearFrom);
    if (isYear(filters.birthYearTo)) params.append('birthYearTo', filters.birthYearTo);
    if (filters.sport && filters.sport !== "all") params.append('sport', filters.sport);
    // Calendar dates go as typed: converting local midnight to UTC moved them by a day
    if (isDate(filters.dateFrom)) params.append('dateFrom', filters.dateFrom);
    if (isDate(filters.dateTo)) params.append('dateTo', filters.dateTo);
    if (filters.gender && filters.gender !== "all") params.append('gender', filters.gender);
    return params.toString();
  };

  const combine = useCallback((results: UseQueryResult<any[]>[]) => {
    const isCapped = results.some((r) => (r.data?.length ?? 0) >= ROW_LIMIT);
    const error = results.find((r) => r.error)?.error as Error | undefined;
    const isLoading = results.some((r) => r.isLoading);
    const measurements = isCapped || error || isLoading ? [] : results.flatMap((r) => r.data ?? []);
    return { isCapped, error, isLoading, measurements };
  }, []);

  const { measurements, isCapped, error: loadError, isLoading } = useQueries({
    queries: (filters.metric ? [filters.metric, ...extraMetrics] : []).map((metric) => {
      const params = paramsFor(metric);
      return { queryKey: ["/api/measurements", params], queryFn: () => fetchMeasurements(params) };
    }),
    combine,
  });

  // Bulk delete mutation
  const bulkDeleteMutation = useMutation({
    mutationFn: async (measurementIds: string[]) => {
      // Fetch CSRF token first
      const csrfResponse = await fetch('/api/csrf-token', {
        credentials: 'include',
      });

      if (!csrfResponse.ok) {
        throw new Error('Failed to fetch CSRF token');
      }

      const { csrfToken } = await csrfResponse.json();

      const response = await fetch('/api/measurements/bulk-delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        credentials: 'include',
        body: JSON.stringify({ measurementIds }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to delete measurements');
      }

      return response.json();
    },
    onSuccess: (data) => {
      toast({
        title: "Measurements Deleted",
        description: data.message,
      });
      // Refresh measurements
      invalidateMeasurementQueries(queryClient);
      // Clear selection and close dialog
      setSelectedMeasurements(new Set());
      setDeleteDialogOpen(false);
    },
    onError: (error: Error) => {
      toast({
        title: "Delete Failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Reset to page 1 when filters, view, or sort changes
  useEffect(() => {
    setCurrentPage(1);
  }, [filters, showView, sortColumn, sortDirection]);

  // Selected rows may not be in the new results, and Delete would still remove them
  useEffect(() => {
    setSelectedMeasurements(new Set());
  }, [filters, organizationId]);

  const addMetric = (code: string) => {
    // Sort keys and row selection belong to one layout
    if (!isGrid) setSortColumn(null);
    setSelectedMeasurements(new Set());
    setExtraMetrics([...extraMetrics, code]);
  };

  const removeMetric = (code: string) => {
    if (extraMetrics.length === 1 || sortColumn === code) setSortColumn(null);
    setExtraMetrics(extraMetrics.filter((c) => c !== code));
  };

  const gridCodes = isGrid ? [filters.metric, ...extraMetrics] : [];
  const gridColumns: GridColumn[] = groupMetricCodes(
    gridCodes,
    Object.fromEntries(availableMetrics.map((m) => [m.code, m.category])),
  )
    .flatMap((g) => g.codes)
    .map((code) => ({
      code,
      label: getMetricLabel(code),
      lowerIsBetter: isLowerBetterType(code, metricTypes[code]),
      format: metricFormats[code],
    }));
  const gridRows = isGrid
    ? sortGridRows(buildGridRows(measurements, gridColumns), gridColumns, sortColumn, sortDirection)
    : [];

  // PERFORMANCE: Memoize expensive calculation to prevent recomputation on every render
  // Get each athlete's best performance for the selected metric
  const bestMeasurements = useMemo(() => {
    if (!measurements) return [];

    const athleteBest = new Map();
    const isTimeBased = isLowerBetterType(filters.metric, metricTypes[filters.metric]);

    measurements.forEach((measurement: any) => {
      const athleteId = measurement.user.id;
      const value = parseFloat(measurement.value);

      if (!athleteBest.has(athleteId)) {
        athleteBest.set(athleteId, measurement);
      } else {
        const current = athleteBest.get(athleteId);
        const currentValue = parseFloat(current.value);

        // For time-based metrics, lower is better; for others, higher is better
        const isBetter = isTimeBased ? value < currentValue : value > currentValue;

        if (isBetter) {
          athleteBest.set(athleteId, measurement);
        }
      }
    });

    // Convert to array and sort from best to worst
    return Array.from(athleteBest.values()).sort((a: any, b: any) => {
      const aValue = parseFloat(a.value);
      const bValue = parseFloat(b.value);

      if (isTimeBased) {
        return aValue - bValue; // ascending for time (lower is better)
      } else {
        return bValue - aValue; // descending for others (higher is better)
      }
    });
  }, [measurements, filters.metric, metricTypes]);

  // PERFORMANCE: Memoize expensive sorting to prevent recomputation on every render
  // All measurements sorted (for both "best by measurement" and "all" views)
  const allMeasurementsSorted = useMemo(() => {
    if (!measurements) return [];

    const isTimeBased = isLowerBetterType(filters.metric, metricTypes[filters.metric]);
    return [...measurements].sort((a: any, b: any) => {
      const aValue = parseFloat(a.value);
      const bValue = parseFloat(b.value);

      if (isTimeBased) {
        return aValue - bValue; // ascending for time (lower is better)
      } else {
        return bValue - aValue; // descending for others (higher is better)
      }
    });
  }, [measurements, filters.metric, metricTypes]);

  // Sort handler
  const handleSort = (column: string) => {
    if (sortColumn === column) {
      // Toggle direction if same column
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      // New column - set to ascending
      setSortColumn(column);
      setSortDirection('asc');
    }
  };

  // Get base measurements based on view
  const baseMeasurements = showView === "best_by_athlete"
    ? bestMeasurements
    : allMeasurementsSorted;

  // Apply user sorting on top of base measurements
  const sortedMeasurements = useMemo(() => {
    if (!sortColumn || !baseMeasurements) return baseMeasurements;

    // Add original rank to each measurement for sorting
    const measurementsWithRank = baseMeasurements.map((m: any, index: number) => ({
      ...m,
      originalRank: index + 1,
    }));

    return [...measurementsWithRank].sort((a: any, b: any) => {
      let aValue: string | number;
      let bValue: string | number;

      switch (sortColumn) {
        case 'rank':
          // Use original rank for sorting
          aValue = a.originalRank;
          bValue = b.originalRank;
          break;
        case 'athlete':
          aValue = a.user.fullName?.toLowerCase() || '';
          bValue = b.user.fullName?.toLowerCase() || '';
          break;
        case 'team':
          aValue = a.user.teams && a.user.teams.length > 0
            ? a.user.teams[0].name.toLowerCase()
            : 'independent athlete';
          bValue = b.user.teams && b.user.teams.length > 0
            ? b.user.teams[0].name.toLowerCase()
            : 'independent athlete';
          break;
        case 'sport':
          aValue = a.user.sports && a.user.sports.length > 0
            ? a.user.sports[0].toLowerCase()
            : 'zzz'; // N/A goes to end
          bValue = b.user.sports && b.user.sports.length > 0
            ? b.user.sports[0].toLowerCase()
            : 'zzz';
          break;
        case 'value':
          aValue = parseFloat(a.value) || 0;
          bValue = parseFloat(b.value) || 0;
          break;
        case 'date':
          aValue = new Date(a.date).getTime();
          bValue = new Date(b.date).getTime();
          break;
        default:
          return 0;
      }

      // Handle null/undefined values
      if (aValue === null || aValue === undefined) return 1;
      if (bValue === null || bValue === undefined) return -1;

      // Compare values
      let comparison = 0;
      if (typeof aValue === 'string' && typeof bValue === 'string') {
        comparison = aValue.localeCompare(bValue);
      } else if (typeof aValue === 'number' && typeof bValue === 'number') {
        comparison = aValue - bValue;
      }

      return sortDirection === 'asc' ? comparison : -comparison;
    });
  }, [baseMeasurements, sortColumn, sortDirection]);

  const resultCount = isGrid ? gridRows.length : sortedMeasurements.length;

  // Pagination logic
  const totalPages = itemsPerPage === -1 ? 1 : Math.ceil(sortedMeasurements.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = itemsPerPage === -1 ? sortedMeasurements.length : startIndex + itemsPerPage;
  const paginatedMeasurements = sortedMeasurements.slice(startIndex, endIndex);

  const resetFilters = () => {
    setFilters({
      teamIds: [],
      birthYearFrom: "",
      birthYearTo: "",
      metric: "",
      sport: "",
      dateFrom: "",
      dateTo: "",
      gender: "all",  // Keep default to show all genders
    });
    setExtraMetrics([]);
    setSortColumn(null);
  };

  // Selection handlers (works with current page only)
  const handleSelectAll = (checked: boolean) => {
    const newSelected = new Set(selectedMeasurements);
    if (checked) {
      // Add all IDs from current page
      paginatedMeasurements.forEach((m: any) => newSelected.add(m.id));
    } else {
      // Remove all IDs from current page
      paginatedMeasurements.forEach((m: any) => newSelected.delete(m.id));
    }
    setSelectedMeasurements(newSelected);
  };

  const handleSelectOne = (id: string, checked: boolean) => {
    const newSelected = new Set(selectedMeasurements);
    if (checked) {
      newSelected.add(id);
    } else {
      newSelected.delete(id);
    }
    setSelectedMeasurements(newSelected);
  };

  // Check if all items on current page are selected
  const currentPageIds = paginatedMeasurements.map((m: any) => m.id);
  const isAllSelected = currentPageIds.length > 0 && currentPageIds.every(id => selectedMeasurements.has(id));
  const isSomeSelected = currentPageIds.some(id => selectedMeasurements.has(id)) && !isAllSelected;

  const filterLines = () => {
    // Only what was sent to the server: a half-typed year or date filtered nothing
    const day = (value: string) => (isDate(value) ? toCalendarDate(value)?.toLocaleDateString() : "Any");
    const year = (value: string) => (isYear(value) ? value : "Any");
    const lines: string[] = [];
    if (isDate(filters.dateFrom) || isDate(filters.dateTo)) lines.push(`Date Range: ${day(filters.dateFrom)} - ${day(filters.dateTo)}`);
    if (filters.teamIds.length > 0) {
      lines.push(`Teams: ${teams.filter((t: any) => filters.teamIds.includes(t.id)).map((t: any) => t.name).join(", ")}`);
    }
    if (isYear(filters.birthYearFrom) || isYear(filters.birthYearTo)) {
      lines.push(`Birth Years: ${year(filters.birthYearFrom)} - ${year(filters.birthYearTo)}`);
    }
    if (filters.sport && filters.sport !== "all") lines.push(`Sport: ${filters.sport}`);
    if (filters.gender !== "all") lines.push(`Gender: ${filters.gender}`);
    return lines;
  };

  const isOneDay = !!filters.dateFrom && filters.dateFrom === filters.dateTo;
  const gridNote = `${isOneDay ? "Best of the day" : "Best in date range"} for each metric. Sprint times are measured from the start. Bests may come from different runs, so do not add or subtract columns.`;

  const exportToPDF = () => {
    if (resultCount === 0) {
      alert("No data to export");
      return;
    }

    if (isGrid) {
      const lines = filterLines();
      if (!isDate(filters.dateFrom) && !isDate(filters.dateTo)) lines.unshift("All dates");
      const sorted = sortColumn === "athlete" ? "Athlete" : sortColumn === "team" ? labels.teams
        : gridColumns.find((c) => c.code === sortColumn)?.label;
      const isText = sortColumn === "athlete" || sortColumn === "team";
      const order = isText ? (sortDirection === "asc" ? "A-Z" : "Z-A") : sortDirection === "asc" ? "best first" : "worst first";
      if (sorted) lines.push(`Sorted by ${sorted}, ${order}`);
      lines.push(gridNote, GRID_LEGEND);
      exportGridPdf(gridRows, gridColumns, labels.teams, lines, `Results_${isDate(filters.dateFrom) ? filters.dateFrom : format(new Date(), 'yyyy-MM-dd')}.pdf`);
      return;
    }

    const pdf = new jsPDF();
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();

    // Title
    pdf.setFontSize(16);
    pdf.text(`${getMetricLabel(filters.metric)} Results`, pageWidth / 2, 20, { align: "center" });

    // Date and filters info
    pdf.setFontSize(10);
    let yPos = 35;
    for (const line of filterLines()) {
      pdf.text(line, 20, yPos);
      yPos += 10;
    }

    yPos += 10;

    // Table headers
    pdf.setFontSize(12);
    pdf.text("Rank", 20, yPos);
    pdf.text("Athlete", 40, yPos);
    pdf.text(labels.teams, 100, yPos);
    pdf.text("Value", 140, yPos);
    pdf.text("Date", 170, yPos);

    yPos += 15;

    // Table data
    pdf.setFontSize(10);
    sortedMeasurements.forEach((measurement: any, index: number) => {
      if (yPos > pageHeight - 20) {
        pdf.addPage();
        yPos = 30;
      }

      const teamNames = measurement.user.teams && measurement.user.teams.length > 0 
        ? measurement.user.teams.map((team: any) => team.name).join(", ")
        : "Independent";

      pdf.text(`${index + 1}`, 20, yPos);
      pdf.text(measurement.user.fullName, 40, yPos);
      pdf.text(teamNames, 100, yPos);
      pdf.text(
        metricFormats[filters.metric]
          ? formatMeasurement(parseFloat(measurement.value), metricFormats[filters.metric])
          : formatValueWithUnit(measurement.value, measurement.units),
        140,
        yPos,
      );
      pdf.text(toCalendarDate(measurement.date)?.toLocaleDateString() ?? '', 170, yPos);

      yPos += 12;
    });

    // Save the PDF. Sanitize the label before using it in the filename:
    // custom org metric labels can contain `/`, `:`, `*`, `?`, `|`, `\`, `<`,
    // `>`, `"` which are invalid filename characters on Windows/macOS.
    const dateStr = filters.dateFrom ? filters.dateFrom : format(new Date(), 'yyyy-MM-dd');
    const safeLabel = getMetricLabel(filters.metric).replace(/[/\\:*?"<>|]/g, '-');
    const fileName = `${safeLabel}_Results_${dateStr}.pdf`;
    pdf.save(fileName);
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Publish Results</h1>
          <p className="text-sm text-muted-foreground">
            {filters.teamIds.length > 0 ? "Current roster, verified results" : "Verified results only"}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button 
            onClick={resetFilters}
            variant="outline"
            className="flex items-center gap-2"
            data-testid="reset-filters-button"
          >
            <RotateCcw className="h-4 w-4" />
            Reset Filters
          </Button>
          <Button 
            onClick={exportToPDF}
            disabled={resultCount === 0}
            className="flex items-center gap-2"
            data-testid="export-pdf-button"
          >
            <Download className="h-4 w-4" />
            Export PDF
          </Button>
        </div>
      </div>

      {/* Filters */}
      <Card className="bg-white">
        <CardContent className="p-6">
          <h3 className="text-lg font-semibold text-gray-900 mb-4">Filters</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-7 gap-4">
            {/* Metric - Required */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Metric <span className="text-red-500">*</span>
              </label>
              <Select
                value={filters.metric}
                onValueChange={(value) => {
                  if (sortColumn === filters.metric) setSortColumn(null);
                  setExtraMetrics(extraMetrics.filter((c) => c !== value));
                  setFilters(prev => ({ ...prev, metric: value }));
                }}
              >
                <SelectTrigger data-testid="select-metric">
                  <SelectValue placeholder="Select metric..." />
                </SelectTrigger>
                <SelectContent>
                  {availableMetrics.length === 0 ? (
                    <div className="px-2 py-1.5 text-sm text-muted-foreground">
                      No metrics available
                    </div>
                  ) : (
                    availableMetrics.map((m) => (
                      <SelectItem key={m.code} value={m.code}>
                        {m.label}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              {filters.metric && extraMetrics.length < MAX_GRID_METRICS - 1 && (
                <Select value="" onValueChange={addMetric}>
                  <SelectTrigger className="mt-2" data-testid="select-add-metric" aria-label="Add another metric">
                    <SelectValue placeholder="Add metric..." />
                  </SelectTrigger>
                  <SelectContent>
                    {availableMetrics
                      .filter((m) => m.code !== filters.metric && !extraMetrics.includes(m.code))
                      .map((m) => (
                        <SelectItem key={m.code} value={m.code}>
                          {m.label}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {/* Date From */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Date From</label>
              <Input
                type="date"
                min={DATE_CONSTANTS.MIN_MEASUREMENT_DATE}
                value={filters.dateFrom}
                onChange={(e) => setFilters(prev => ({ ...prev, dateFrom: e.target.value }))}
                data-testid="input-date-from"
              />
            </div>

            {/* Date To */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Date To</label>
              <Input
                type="date"
                min={DATE_CONSTANTS.MIN_MEASUREMENT_DATE}
                value={filters.dateTo}
                onChange={(e) => setFilters(prev => ({ ...prev, dateTo: e.target.value }))}
                data-testid="input-date-to"
              />
            </div>

            {/* Team */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">{labels.team}</label>
              <Select
                value={filters.teamIds[0] || "all"}
                onValueChange={(value) => setFilters(prev => ({
                  ...prev,
                  teamIds: value === "all" ? [] : [value]
                }))}
              >
                <SelectTrigger data-testid="select-team">
                  <SelectValue placeholder={`All ${labels.teams}`} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All {labels.teams}</SelectItem>
                  {teams?.map((team: any) => (
                    <SelectItem key={team.id} value={team.id}>
                      {team.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {/* The server refuses a site admin who has no organization selected; that is not a failure to report */}
              {teamsFailed && (organizationId || !user?.isSiteAdmin) && <p role="alert" className="mt-1 text-xs text-red-600">Could not load teams</p>}
            </div>

            {/* Birth Year From */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Birth Year From</label>
              <Input
                type="number"
                min="1970"
                max={new Date().getFullYear()}
                placeholder={`e.g., ${new Date().getFullYear() - 25}`}
                value={filters.birthYearFrom}
                onChange={(e) => setFilters(prev => ({ ...prev, birthYearFrom: e.target.value }))}
                onFocus={(e) => {
                  // If empty, don't let browser default to min value
                  if (!e.target.value) {
                    e.target.removeAttribute('min');
                  }
                }}
                onBlur={(e) => {
                  // Restore min after blur
                  e.target.setAttribute('min', '1970');
                }}
                data-testid="input-birth-year-from"
              />
            </div>

            {/* Birth Year To */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Birth Year To</label>
              <Input
                type="number"
                min="1970"
                max={new Date().getFullYear()}
                placeholder={`e.g., ${new Date().getFullYear() - 15}`}
                value={filters.birthYearTo}
                onChange={(e) => setFilters(prev => ({ ...prev, birthYearTo: e.target.value }))}
                onFocus={(e) => {
                  // If empty, don't let browser default to min value
                  if (!e.target.value) {
                    e.target.removeAttribute('min');
                  }
                }}
                onBlur={(e) => {
                  // Restore min after blur
                  e.target.setAttribute('min', '1970');
                }}
                data-testid="input-birth-year-to"
              />
            </div>

            {/* Sport */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Sport</label>
              <Select 
                value={filters.sport || "all"} 
                onValueChange={(value) => setFilters(prev => ({ ...prev, sport: value }))}
              >
                <SelectTrigger data-testid="select-sport">
                  <SelectValue placeholder="All Sports" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Sports</SelectItem>
                  <SelectItem value="Football">Football</SelectItem>
                  <SelectItem value="Basketball">Basketball</SelectItem>
                  <SelectItem value="Soccer">Soccer</SelectItem>
                  <SelectItem value="Baseball">Baseball</SelectItem>
                  <SelectItem value="Track">Track</SelectItem>
                  <SelectItem value="Other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Gender */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Gender</label>
              <Select 
                value={filters.gender || "all"} 
                onValueChange={(value) => setFilters(prev => ({ ...prev, gender: value }))}
              >
                <SelectTrigger data-testid="select-gender" aria-label="Filter results by gender">
                  <SelectValue placeholder="All Genders" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Genders</SelectItem>
                  <SelectItem value={Gender.MALE}>{Gender.MALE}</SelectItem>
                  <SelectItem value={Gender.FEMALE}>{Gender.FEMALE}</SelectItem>
                  <SelectItem value={Gender.NOT_SPECIFIED}>{Gender.NOT_SPECIFIED}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {isGrid && (
            <div className="mt-4 flex flex-wrap gap-2">
              {extraMetrics.map((code) => (
                <Button
                  key={code}
                  variant="secondary"
                  size="sm"
                  onClick={() => removeMetric(code)}
                  aria-label={`Remove ${getMetricLabel(code)}`}
                >
                  {getMetricLabel(code)}
                  <X className="ml-1 h-3 w-3" aria-hidden />
                </Button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Statistics Summary */}
      {!isGrid && filters.metric && sortedMeasurements && sortedMeasurements.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <label className="text-sm font-medium text-muted-foreground">Distribution:</label>
            <Select value={distributionMode} onValueChange={(v) => {
              const mode = v as DistributionMode;
              setDistributionMode(mode);
              localStorage.setItem('distributionMode', mode);
            }}>
              <SelectTrigger className="w-[160px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="quartiles">Quartiles</SelectItem>
                <SelectItem value="quintiles">Quintiles</SelectItem>
                <SelectItem value="deciles">Deciles</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <StatisticsSummaryCard
            key={`stats-${filters.metric}-${sortedMeasurements.length}-${distributionMode}`}
            measurements={sortedMeasurements}
            metric={filters.metric}
            distributionMode={distributionMode}
          />
        </div>
      )}

      {/* Bulk Actions Toolbar */}
      {selectedMeasurements.size > 0 && (
        <Card className="bg-blue-50 border-blue-200">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium text-blue-900">
                  {selectedMeasurements.size} measurement{selectedMeasurements.size !== 1 ? 's' : ''} selected
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedMeasurements(new Set())}
                  className="text-blue-700 hover:text-blue-900 hover:bg-blue-100"
                >
                  Clear Selection
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => setDeleteDialogOpen(true)}
                  className="flex items-center gap-2"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete Selected
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Results */}
      <Card className="bg-white">
        <CardContent className="p-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <h3 className="text-lg font-semibold text-gray-900">
                Results {filters.metric && !isGrid ? `- ${getMetricLabel(filters.metric)}` : ""}
              </h3>
              {isGrid && (
                <span className="text-sm text-gray-500">For one session, set both dates to that day.</span>
              )}
              {filters.metric && !isGrid && (
                <Select
                  value={showView}
                  onValueChange={(value: "best_by_athlete" | "best_by_measurement" | "all") => {
                    setShowView(value);
                    setSelectedMeasurements(new Set()); // Clear selection when changing view
                  }}
                >
                  <SelectTrigger className="w-48 h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="best_by_athlete">Best by Athlete</SelectItem>
                    <SelectItem value="best_by_measurement">Best by Measurement</SelectItem>
                    <SelectItem value="all">All Measurements</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="flex items-center gap-3">
              {isGrid && (
                <span className="text-sm text-gray-500">
                  {resultCount} athlete{resultCount !== 1 ? 's' : ''}
                </span>
              )}
              {!isGrid && sortedMeasurements && sortedMeasurements.length > 0 && (
                <>
                  <Select
                    value={itemsPerPage.toString()}
                    onValueChange={(value) => {
                      const newValue = value === "-1" ? -1 : parseInt(value);
                      setItemsPerPage(newValue);
                      setCurrentPage(1); // Reset to page 1 when changing items per page
                    }}
                  >
                    <SelectTrigger className="w-24 h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="10">10</SelectItem>
                      <SelectItem value="25">25</SelectItem>
                      <SelectItem value="50">50</SelectItem>
                      <SelectItem value="100">100</SelectItem>
                      <SelectItem value="-1">All</SelectItem>
                    </SelectContent>
                  </Select>
                  <span className="text-sm text-gray-500">
                    {sortedMeasurements.length} result{sortedMeasurements.length !== 1 ? 's' : ''}
                  </span>
                </>
              )}
            </div>
          </div>

          {!filters.metric ? (
            <div className="text-center py-8 text-gray-500">
              <p>Please select a metric to view results.</p>
            </div>
          ) : loadError ? (
            <div role="alert" className="text-center py-8 text-red-600">{loadError.message}</div>
          ) : isLoading ? (
            <div className="text-center py-8 text-gray-500">Loading results...</div>
          ) : isCapped ? (
            <div role="alert" className="text-center py-8 text-gray-700">
              Too many results, narrow the dates.
            </div>
          ) : isGrid && resultCount > 0 ? (
            <>
            <p className="mb-3 text-sm text-gray-600">{gridNote} {GRID_LEGEND}</p>
            <MetricGrid
              rows={gridRows}
              columns={gridColumns}
              teamsLabel={labels.teams}
              sortColumn={sortColumn}
              sortDirection={sortDirection}
              onSort={handleSort}
            />
            </>
          ) : !isGrid && sortedMeasurements && sortedMeasurements.length > 0 ? (
            <>
              <div className="overflow-x-auto">
                <table className="min-w-full border-collapse">
                <thead>
                  <tr className="text-left text-sm font-medium text-gray-500 border-b">
                    <th className="px-4 py-3 w-12">
                      <Checkbox
                        checked={isAllSelected}
                        onCheckedChange={handleSelectAll}
                        aria-label="Select all measurements"
                      />
                    </th>
                    <th
                      className="px-4 py-3 cursor-pointer hover:bg-gray-100"
                      onClick={() => handleSort('rank')}
                      data-testid="sort-header-rank"
                      aria-sort={sortColumn === 'rank' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <div className="flex items-center gap-2">
                        Rank
                        {sortColumn === 'rank' ? (
                          sortDirection === 'asc' ? (
                            <ArrowUp className="h-4 w-4" data-testid="icon-sort-asc" />
                          ) : (
                            <ArrowDown className="h-4 w-4" data-testid="icon-sort-desc" />
                          )
                        ) : (
                          <ArrowUpDown className="h-4 w-4" data-testid="icon-sort-unsorted" />
                        )}
                      </div>
                    </th>
                    <th
                      className="px-4 py-3 cursor-pointer hover:bg-gray-100"
                      onClick={() => handleSort('athlete')}
                      data-testid="sort-header-athlete"
                      aria-sort={sortColumn === 'athlete' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <div className="flex items-center gap-2">
                        Athlete
                        {sortColumn === 'athlete' ? (
                          sortDirection === 'asc' ? (
                            <ArrowUp className="h-4 w-4" data-testid="icon-sort-asc" />
                          ) : (
                            <ArrowDown className="h-4 w-4" data-testid="icon-sort-desc" />
                          )
                        ) : (
                          <ArrowUpDown className="h-4 w-4" data-testid="icon-sort-unsorted" />
                        )}
                      </div>
                    </th>
                    <th
                      className="px-4 py-3 cursor-pointer hover:bg-gray-100"
                      onClick={() => handleSort('team')}
                      data-testid="sort-header-team"
                      aria-sort={sortColumn === 'team' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <div className="flex items-center gap-2">
                        {labels.teams}
                        {sortColumn === 'team' ? (
                          sortDirection === 'asc' ? (
                            <ArrowUp className="h-4 w-4" data-testid="icon-sort-asc" />
                          ) : (
                            <ArrowDown className="h-4 w-4" data-testid="icon-sort-desc" />
                          )
                        ) : (
                          <ArrowUpDown className="h-4 w-4" data-testid="icon-sort-unsorted" />
                        )}
                      </div>
                    </th>
                    <th
                      className="px-4 py-3 cursor-pointer hover:bg-gray-100"
                      onClick={() => handleSort('sport')}
                      data-testid="sort-header-sport"
                      aria-sort={sortColumn === 'sport' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <div className="flex items-center gap-2">
                        Sport
                        {sortColumn === 'sport' ? (
                          sortDirection === 'asc' ? (
                            <ArrowUp className="h-4 w-4" data-testid="icon-sort-asc" />
                          ) : (
                            <ArrowDown className="h-4 w-4" data-testid="icon-sort-desc" />
                          )
                        ) : (
                          <ArrowUpDown className="h-4 w-4" data-testid="icon-sort-unsorted" />
                        )}
                      </div>
                    </th>
                    <th
                      className="px-4 py-3 cursor-pointer hover:bg-gray-100"
                      onClick={() => handleSort('value')}
                      data-testid="sort-header-value"
                      aria-sort={sortColumn === 'value' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <div className="flex items-center gap-2">
                        Value
                        {sortColumn === 'value' ? (
                          sortDirection === 'asc' ? (
                            <ArrowUp className="h-4 w-4" data-testid="icon-sort-asc" />
                          ) : (
                            <ArrowDown className="h-4 w-4" data-testid="icon-sort-desc" />
                          )
                        ) : (
                          <ArrowUpDown className="h-4 w-4" data-testid="icon-sort-unsorted" />
                        )}
                      </div>
                    </th>
                    <th
                      className="px-4 py-3 cursor-pointer hover:bg-gray-100"
                      onClick={() => handleSort('date')}
                      data-testid="sort-header-date"
                      aria-sort={sortColumn === 'date' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <div className="flex items-center gap-2">
                        Date
                        {sortColumn === 'date' ? (
                          sortDirection === 'asc' ? (
                            <ArrowUp className="h-4 w-4" data-testid="icon-sort-asc" />
                          ) : (
                            <ArrowDown className="h-4 w-4" data-testid="icon-sort-desc" />
                          )
                        ) : (
                          <ArrowUpDown className="h-4 w-4" data-testid="icon-sort-unsorted" />
                        )}
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody className="text-sm divide-y divide-gray-100">
                  {paginatedMeasurements.map((measurement: any, index: number) => {
                    // Use original rank if available, otherwise calculate from position
                    const rank = measurement.originalRank || (startIndex + index + 1);
                    return (
                      <tr key={`${measurement.id}-${index}`} className="hover:bg-gray-50">
                        <td className="px-4 py-3">
                          <Checkbox
                            checked={selectedMeasurements.has(measurement.id)}
                            onCheckedChange={(checked) => handleSelectOne(measurement.id, checked as boolean)}
                            aria-label={`Select measurement for ${measurement.user.fullName}`}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center">
                            <span className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-medium ${
                              rank === 1 ? 'bg-yellow-100 text-yellow-800' :
                              rank === 2 ? 'bg-gray-100 text-gray-600' :
                              rank === 3 ? 'bg-orange-100 text-orange-800' :
                              'bg-gray-50 text-gray-500'
                            }`}>
                              {rank}
                            </span>
                          </div>
                        </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-gray-900">
                          {measurement.user.fullName}
                        </div>
                        <p className="text-gray-500 text-xs">Birth Year: {measurement.user.birthYear}</p>
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        {measurement.user.teams && measurement.user.teams.length > 0 
                          ? measurement.user.teams.map((team: any) => team.name).join(", ")
                          : "Independent Athlete"
                        }
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        {measurement.user.sports && measurement.user.sports.length > 0
                          ? measurement.user.sports.join(", ")
                          : "N/A"
                        }
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-gray-900">
                            {metricFormats[filters.metric]
                              ? formatMeasurement(parseFloat(measurement.value), metricFormats[filters.metric])
                              : formatValueWithUnit(measurement.value, measurement.units)}
                          </span>
                          <span className={`px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-800`}>
                            {getMetricLabel(filters.metric)}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        {toCalendarDate(measurement.date)?.toLocaleDateString()}
                      </td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            {itemsPerPage !== -1 && totalPages > 1 && (
              <div className="mt-4 flex items-center justify-between border-t pt-4">
                <div className="text-sm text-gray-600">
                  Showing {startIndex + 1}-{Math.min(endIndex, sortedMeasurements.length)} of {sortedMeasurements.length} results
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(currentPage - 1)}
                    disabled={currentPage === 1}
                  >
                    ← Previous
                  </Button>
                  <span className="text-sm text-gray-600">
                    Page {currentPage} of {totalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(currentPage + 1)}
                    disabled={currentPage === totalPages}
                  >
                    Next →
                  </Button>
                </div>
              </div>
            )}
            </>
          ) : (
            <div className="text-center py-8 text-gray-500">
              <p>No measurements found matching the current filters.</p>
              <p className="text-sm mt-1">Try adjusting your filters to see more results.</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Delete Confirmation Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" />
              Delete {selectedMeasurements.size} Measurement{selectedMeasurements.size !== 1 ? 's' : ''}?
            </DialogTitle>
            <DialogDescription className="space-y-3">
              <p>This action cannot be undone. The following measurements will be permanently deleted everywhere, not only from this list:</p>

              <div className="bg-gray-50 rounded-md p-3 max-h-60 overflow-y-auto">
                <ul className="space-y-2 text-sm">
                  {sortedMeasurements
                    .filter((m: any) => selectedMeasurements.has(m.id))
                    .map((m: any) => (
                      <li key={m.id} className="flex items-center justify-between py-1 border-b border-gray-200 last:border-0">
                        <span className="text-left">
                          <span className="block font-medium text-gray-900">{m.user.fullName}</span>
                          <span className="block text-xs text-gray-600">
                            {m.teamNameSnapshot ? `Recorded for: ${m.teamNameSnapshot}` : "No team recorded"}
                          </span>
                        </span>
                        <span className="text-gray-600">
                          {metricFormats[filters.metric]
                            ? formatMeasurement(parseFloat(m.value), metricFormats[filters.metric])
                            : formatValueWithUnit(m.value, m.units)}{" "}
                          • {toCalendarDate(m.date)?.toLocaleDateString()}
                        </span>
                      </li>
                    ))
                  }
                </ul>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                bulkDeleteMutation.mutate(Array.from(selectedMeasurements));
              }}
              disabled={bulkDeleteMutation.isPending}
            >
              {bulkDeleteMutation.isPending ? 'Deleting...' : `Delete ${selectedMeasurements.size} Measurement${selectedMeasurements.size !== 1 ? 's' : ''}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}