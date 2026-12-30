import { useCallback, useMemo, useState } from "react";
import { useCustomBenchmarks, useSiteBenchmarks } from "@/lib/benchmarks-api";
import { useSiteMetrics } from "@/lib/metrics-api";
import { useMetricCategoryLookup } from "@/hooks/use-metric-category-lookup";
import { useMetricLabels } from "@/hooks/use-metric-labels";
import { CategoryGroup } from "@/components/ui/category-group";
import { groupByCategoryThenMetric } from "@/lib/category-grouping";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Plus, Search, Filter, Layers, AlertCircle } from "lucide-react";
import { BenchmarkCard } from "./BenchmarkCard";
import { CategoriesUnavailableNotice } from "./CategoriesUnavailableNotice";
import { BenchmarkForm } from "./BenchmarkForm";
import { TierGroupWizard } from "./TierGroupWizard";
import type { CustomBenchmark, SiteBenchmark } from "@shared/schema";
import type { BenchmarkScope } from "./benchmark-scope";

type Benchmark = SiteBenchmark | CustomBenchmark;

export function BenchmarkList(props: BenchmarkScope) {
  const { organizationId } = props;
  const isSite = props.scope === "site";
  const [showForm, setShowForm] = useState(false);
  const [showTierGroupWizard, setShowTierGroupWizard] = useState(false);
  const [editingBenchmark, setEditingBenchmark] = useState<Benchmark | null>(null);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  // Fetch benchmarks with includeInactive filter (only the query of this scope is enabled)
  const siteQuery = useSiteBenchmarks(includeInactive, isSite);
  const customQuery = useCustomBenchmarks(organizationId ?? "", includeInactive);
  const { isLoading: benchmarksLoading, error } = isSite ? siteQuery : customQuery;
  const benchmarks: Benchmark[] | undefined = isSite ? siteQuery.data : customQuery.data;
  const { getCategory, isLoading: categoriesLoading, isError: categoriesError } = useMetricCategoryLookup(organizationId);
  const isLoading = benchmarksLoading || categoriesLoading;

  // An organization sees its own metric labels; the site list shows the site's, inactive metrics included
  const { getLabel } = useMetricLabels();
  const { data: siteMetrics } = useSiteMetrics(true, organizationId);
  const siteLabels = useMemo(() => new Map((siteMetrics ?? []).map((m) => [m.code, m.label])), [siteMetrics]);
  const metricLabel = (code: string) => (isSite ? siteLabels.get(code) ?? code : getLabel(code));

  // Filter benchmarks by search query
  const filteredBenchmarks = benchmarks?.filter((benchmark) => {
    if (!searchQuery) return true;
    const query = searchQuery.toLowerCase();
    return (
      benchmark.name.toLowerCase().includes(query) ||
      benchmark.metricCode.toLowerCase().includes(query) ||
      benchmark.description?.toLowerCase().includes(query)
    );
  });

  const categoryGroups = useMemo(
    () => groupByCategoryThenMetric(filteredBenchmarks ?? [], (b) => b.metricCode, getCategory),
    [filteredBenchmarks, getCategory],
  );

  const setGroupOpen = useCallback((id: string, open: boolean) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleEdit = (benchmark: Benchmark) => {
    setEditingBenchmark(benchmark);
    setShowForm(true);
  };

  const handleCloseForm = () => {
    setShowForm(false);
    setEditingBenchmark(null);
  };

  const handleNewBenchmark = () => {
    setEditingBenchmark(null);
    setShowForm(true);
  };

  const includeInactiveId = isSite ? "include-inactive" : "include-inactive-custom";

  if (error) {
    return (
      <div className="container mx-auto p-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-destructive">Error Loading {isSite ? "Benchmarks" : "Custom Benchmarks"}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground">
              {error instanceof Error ? error.message : `Failed to load ${isSite ? "" : "custom "}benchmarks. Please try again.`}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6">
      {/* Header */}
      <div className="flex justify-between items-center mb-6">
        <div>
          <h1 className="text-3xl font-bold">{isSite ? "Site Benchmarks" : "Custom Benchmarks"}</h1>
          <p className="text-muted-foreground mt-1">
            {isSite
              ? "Manage global benchmark catalog for all organizations"
              : "Create organization-specific benchmarks tailored to your needs"}
          </p>
        </div>
        <div className="flex gap-2">
          {isSite && (
            <Button
              variant="outline"
              onClick={() => setShowTierGroupWizard(true)}
              data-testid="tier-group-wizard-button"
            >
              <Layers className="mr-2 h-4 w-4" />
              Create Tier Group
            </Button>
          )}
          <Button
            onClick={handleNewBenchmark}
            data-testid={isSite ? "new-benchmark-button" : "new-custom-benchmark-button"}
          >
            <Plus className="mr-2 h-4 w-4" />
            {isSite ? "New Benchmark" : "New Custom Benchmark"}
          </Button>
        </div>
      </div>

      {/* Info Banner */}
      {!isSite && (
        <Card className="mb-6 bg-blue-50 border-blue-200">
          <CardContent className="pt-6">
            <div className="flex gap-3">
              <AlertCircle className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-blue-900">Organization-Specific Benchmarks</p>
                <p className="text-sm text-blue-700 mt-1">
                  Custom benchmarks are only visible to your organization and can be tailored to your specific
                  performance goals and athlete groups.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Filters */}
      <Card className="mb-6">
        <CardContent className="pt-6">
          <div className="flex flex-col sm:flex-row gap-4">
            {/* Search */}
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                type="text"
                placeholder={isSite ? "Search benchmarks by name, metric, or description..." : "Search custom benchmarks..."}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>

            {/* Include Inactive Toggle */}
            <div className="flex items-center gap-2">
              <Switch
                id={includeInactiveId}
                checked={includeInactive}
                onCheckedChange={setIncludeInactive}
              />
              <label
                htmlFor={includeInactiveId}
                className="text-sm font-medium cursor-pointer"
              >
                Show Inactive
              </label>
            </div>
          </div>
        </CardContent>
      </Card>

      {categoriesError && <CategoriesUnavailableNotice />}

      {/* Benchmarks List */}
      {isLoading ? (
        <LoadingSpinner text={`Loading ${isSite ? "" : "custom "}benchmarks...`} />
      ) : !filteredBenchmarks || filteredBenchmarks.length === 0 ? (
        <Card>
          <CardContent className="pt-6">
            <div className="text-center py-12">
              <Filter className="mx-auto h-12 w-12 text-muted-foreground mb-4" />
              <h3 className="text-lg font-semibold mb-2">No {isSite ? "Benchmarks" : "Custom Benchmarks"} Found</h3>
              <p className="text-muted-foreground mb-4">
                {searchQuery
                  ? isSite
                    ? "No benchmarks match your search criteria. Try a different search term."
                    : "No custom benchmarks match your search criteria."
                  : isSite
                    ? "Get started by creating your first benchmark."
                    : "Create your first custom benchmark to get started."}
              </p>
              {!searchQuery && (
                <Button onClick={handleNewBenchmark}>
                  <Plus className="mr-2 h-4 w-4" />
                  Create First {isSite ? "Benchmark" : "Custom Benchmark"}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      ) : (
        <div>
          {categoryGroups.map((group) => (
            <CategoryGroup
              key={group.id}
              id={group.id}
              title={group.label}
              count={group.count}
              unit="benchmark"
              open={!collapsedGroups.has(group.id)}
              onOpenChange={(open) => setGroupOpen(group.id, open)}
            >
              {group.items.map((metricGroup) => (
                <section key={metricGroup.metricCode} className="mb-6">
                  <p className="mb-2 text-sm font-medium text-muted-foreground">
                    {metricLabel(metricGroup.metricCode)}
                    <span className="ml-2 font-normal" aria-hidden>{metricGroup.items.length}</span>
                  </p>
                  <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                    {metricGroup.items.map((benchmark) => (
                      <BenchmarkCard key={benchmark.id} {...props} benchmark={benchmark} onEdit={handleEdit} />
                    ))}
                  </div>
                </section>
              ))}
            </CategoryGroup>
          ))}
        </div>
      )}

      {/* Benchmark Form Modal */}
      {showForm && (
        <BenchmarkForm {...props} open={showForm} onClose={handleCloseForm} benchmark={editingBenchmark} />
      )}

      {/* Tier Group Wizard Modal */}
      {isSite && (
        <TierGroupWizard
          open={showTierGroupWizard}
          onClose={() => setShowTierGroupWizard(false)}
        />
      )}
    </div>
  );
}
