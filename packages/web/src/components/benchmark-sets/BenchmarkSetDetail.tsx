/**
 * BenchmarkSetDetail - Detail view for managing benchmark set items
 * Allows viewing, adding, removing, and reordering benchmarks in a set
 * Site-level sets can only contain site benchmarks (not custom org benchmarks)
 */

import { useState, useMemo } from "react";
import { useLocation } from "wouter";
import {
  useBenchmarkSet,
  useSiteBenchmarkSet,
  useAddBenchmarkToSet,
  useAddBenchmarkToSiteSet,
  useRemoveBenchmarkFromSet,
  useRemoveBenchmarkFromSiteSet,
  useReorderBenchmarkSetItems,
  useReorderSiteBenchmarkSetItems,
  useDeleteBenchmarkSet,
  useDeleteSiteBenchmarkSet,
  useUpdateBenchmarkSet,
  useUpdateSiteBenchmarkSet,
} from "@/lib/benchmark-sets-api";
import { Switch } from "@/components/ui/switch";
import { useOrganizationBenchmarks, useSiteBenchmarks } from "@/lib/benchmarks-api";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  ArrowLeft,
  Plus,
  Trash,
  GripVertical,
  ChevronUp,
  ChevronDown,
  Target,
  Pencil,
  Layers,
  Loader2,
  Info,
  Globe,
} from "lucide-react";
import { BenchmarkChecklist } from "@/components/benchmarks/BenchmarkChecklist";
import { useToast } from "@/hooks/use-toast";
import { BenchmarkSetForm } from "./BenchmarkSetForm";
import type { BenchmarkScope } from "@/components/benchmarks/benchmark-scope";

/** A benchmark that can be added to the set: a site benchmark, or one enabled for the organization */
interface AddableBenchmark {
  id: string;
  type: "site" | "custom";
  label: string;
  metricCode: string;
  gender: string | null;
  level: string | null;
  /** Site scope only */
  source?: string | null;
  benchmarkValue?: string | null;
  comparisonOperator?: string;
}

const operatorSymbol = (operator?: string) => (operator === "lte" ? "≤" : operator === "gte" ? "≥" : "=");

// Module-level so BenchmarkChecklist's memos keep stable accessor props across renders
const getBenchmarkKey = (b: AddableBenchmark) => b.id;
const getBenchmarkLabel = (b: AddableBenchmark) => b.label;
const getBenchmarkMeta = (b: AddableBenchmark) => ({ metricCode: b.metricCode, gender: b.gender, level: b.level, source: b.source });
const noGroup = () => "";

export function BenchmarkSetDetail({ setId, ...scopeProps }: BenchmarkScope & { setId: string }) {
  const isSite = scopeProps.scope === "site";
  const organizationId = scopeProps.organizationId ?? "";
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  // State for dialogs
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showEditForm, setShowEditForm] = useState(false);
  const [itemToRemove, setItemToRemove] = useState<string | null>(null);
  const [selectedBenchmarkIds, setSelectedBenchmarkIds] = useState<Set<string>>(new Set());

  // Fetch the benchmark set with items (only the query of this scope is enabled)
  const siteSetQuery = useSiteBenchmarkSet(isSite ? setId : "");
  const orgSetQuery = useBenchmarkSet(organizationId, setId);
  const { data: benchmarkSet, isLoading, error, refetch } = isSite ? siteSetQuery : orgSetQuery;

  // Site-level sets are read-only for organizations
  const isReadOnly = !isSite && benchmarkSet?.organizationId === null;

  // Benchmarks for the add dialog: all site benchmarks, or the organization's enabled ones
  const { data: siteBenchmarks } = useSiteBenchmarks(false, isSite);
  const { data: enabledBenchmarks } = useOrganizationBenchmarks(organizationId, false);

  // Mutations
  const siteMutations = {
    add: useAddBenchmarkToSiteSet(setId),
    remove: useRemoveBenchmarkFromSiteSet(setId),
    reorder: useReorderSiteBenchmarkSetItems(setId),
    delete: useDeleteSiteBenchmarkSet(),
    update: useUpdateSiteBenchmarkSet(setId),
  };
  const orgMutations = {
    add: useAddBenchmarkToSet(organizationId, setId),
    remove: useRemoveBenchmarkFromSet(organizationId, setId),
    reorder: useReorderBenchmarkSetItems(organizationId, setId),
    delete: useDeleteBenchmarkSet(organizationId),
    update: useUpdateBenchmarkSet(organizationId, setId),
  };
  const {
    add: addMutation,
    remove: removeMutation,
    reorder: reorderMutation,
    delete: deleteMutation,
    update: updateMutation,
  } = isSite ? siteMutations : orgMutations;

  const listPath = isSite ? "/benchmarks" : `/organizations/${organizationId}/benchmark-sets`;
  const backLabel = isSite ? "Back to Benchmarks" : "Back to Benchmark Sets";

  // Handle toggling active status
  const handleToggleActive = async () => {
    if (!benchmarkSet) return;
    try {
      await updateMutation.mutateAsync({ isActive: !benchmarkSet.isActive });
      toast({
        title: benchmarkSet.isActive ? "Set Deactivated" : "Set Activated",
        description: `"${benchmarkSet.name}" is now ${benchmarkSet.isActive ? "inactive" : "active"}.`,
      });
      refetch();
    } catch (err) {
      toast({
        title: "Update Failed",
        description: err instanceof Error ? err.message : "An error occurred",
        variant: "destructive",
      });
    }
  };

  // Filter out benchmarks already in the set
  const availableBenchmarks = useMemo(() => {
    if (!benchmarkSet?.items) return [];
    const existingIds = new Set(benchmarkSet.items.map((item) => item.benchmarkId));
    const candidates: AddableBenchmark[] = isSite
      ? (siteBenchmarks ?? []).map((b) => ({
          id: b.id,
          type: "site", // Site sets only allow site benchmarks
          label: b.name,
          metricCode: b.metricCode,
          gender: b.gender,
          level: b.level,
          source: b.benchmarkSource,
          benchmarkValue: b.benchmarkValue,
          comparisonOperator: b.comparisonOperator,
        }))
      : (enabledBenchmarks ?? []).map((b) => ({
          id: b.benchmarkId,
          type: b.benchmarkType as "site" | "custom",
          label: b.customName || b.name || "Unknown",
          metricCode: b.metricCode,
          gender: b.gender,
          level: b.level,
        }));
    return candidates.filter((b) => !existingIds.has(b.id));
  }, [isSite, siteBenchmarks, enabledBenchmarks, benchmarkSet]);

  // Handle adding selected benchmarks to the set (batch add)
  const handleAddSelected = async () => {
    const benchmarksToAdd = availableBenchmarks.filter(b =>
      selectedBenchmarkIds.has(b.id)
    );

    const results = await Promise.allSettled(
      benchmarksToAdd.map(async (benchmark, index) => {
        try {
          return await addMutation.mutateAsync({
            benchmarkId: benchmark.id,
            benchmarkType: benchmark.type,
          });
        } catch (error) {
          // Re-throw with benchmark context for better error reporting
          throw { benchmark, error, index };
        }
      })
    );

    const successCount = results.filter(r => r.status === 'fulfilled').length;
    const failures = results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map(r => r.reason as { benchmark: typeof benchmarksToAdd[0]; error: Error });

    if (failures.length === 0) {
      toast({
        title: "Benchmarks Added",
        description: `Added ${successCount} benchmark${successCount !== 1 ? 's' : ''} to the set.`,
      });
    } else {
      // Log detailed failure information for debugging
      console.error('Failed to add benchmarks:', failures.map(f => ({
        benchmarkId: f.benchmark.id,
        name: f.benchmark.label,
        error: f.error instanceof Error ? f.error.message : String(f.error),
      })));

      // Get names of failed benchmarks for user feedback
      const failedNames = failures
        .map(f => f.benchmark.label)
        .slice(0, 3);
      const moreCount = failures.length > 3 ? failures.length - 3 : 0;
      const failedDescription = moreCount > 0
        ? `Failed: ${failedNames.join(', ')} and ${moreCount} more`
        : `Failed: ${failedNames.join(', ')}`;

      if (successCount > 0) {
        toast({
          title: "Partially Added",
          description: `Added ${successCount}, but ${failures.length} failed. ${failedDescription}`,
          variant: "destructive",
        });
      } else {
        toast({
          title: "Failed to Add Benchmarks",
          description: failedDescription,
          variant: "destructive",
        });
      }
    }

    setSelectedBenchmarkIds(new Set());
    setShowAddDialog(false);
    refetch();
  };

  // Handle removing a benchmark from the set
  const handleRemoveBenchmark = async () => {
    if (!itemToRemove) return;
    try {
      await removeMutation.mutateAsync(itemToRemove);
      toast({
        title: "Benchmark Removed",
        description: "The benchmark has been removed from this set.",
      });
      setItemToRemove(null);
      refetch();
    } catch (err) {
      toast({
        title: "Failed to Remove Benchmark",
        description: err instanceof Error ? err.message : "An error occurred",
        variant: "destructive",
      });
    }
  };

  // Handle reordering items
  const handleMoveItem = async (itemId: string, direction: "up" | "down") => {
    if (!benchmarkSet?.items) return;

    const items = [...benchmarkSet.items].sort((a, b) => a.displayOrder - b.displayOrder);
    const currentIndex = items.findIndex((item) => item.id === itemId);

    if (direction === "up" && currentIndex <= 0) return;
    if (direction === "down" && currentIndex >= items.length - 1) return;

    const newIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;

    // Swap the items
    [items[currentIndex], items[newIndex]] = [items[newIndex], items[currentIndex]];

    // Update display orders
    const reorderedItems = items.map((item, index) => ({
      id: item.id,
      displayOrder: index,
    }));

    try {
      await reorderMutation.mutateAsync({ items: reorderedItems });
      toast({
        title: "Order Updated",
        description: "Benchmark order has been updated.",
      });
      refetch();
    } catch (err) {
      toast({
        title: "Failed to Reorder",
        description: err instanceof Error ? err.message : "An error occurred",
        variant: "destructive",
      });
    }
  };

  // Handle deleting the entire set
  const handleDeleteSet = async () => {
    try {
      await deleteMutation.mutateAsync(setId);
      toast({
        title: "Benchmark Set Deleted",
        description: "The benchmark set has been deleted.",
      });
      setLocation(listPath);
    } catch (err) {
      toast({
        title: "Failed to Delete Set",
        description: err instanceof Error ? err.message : "An error occurred",
        variant: "destructive",
      });
    }
  };

  // Handle going back to the list
  const handleBack = () => {
    setLocation(listPath);
  };

  if (isLoading) {
    return <LoadingSpinner text="Loading benchmark set..." />;
  }

  if (error || !benchmarkSet) {
    return (
      <div className="container mx-auto p-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-destructive">Error Loading Benchmark Set</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground">
              {error instanceof Error ? error.message : "Benchmark set not found."}
            </p>
            <Button variant="outline" onClick={handleBack} className="mt-4">
              <ArrowLeft className="mr-2 h-4 w-4" />
              {backLabel}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const sortedItems = [...(benchmarkSet.items || [])].sort(
    (a, b) => a.displayOrder - b.displayOrder
  );

  return (
    <div className="container mx-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <Button variant="ghost" onClick={handleBack} className="mb-2 -ml-3">
            <ArrowLeft className="mr-2 h-4 w-4" />
            {backLabel}
          </Button>
          <div className="flex items-center gap-3">
            <Layers className="h-8 w-8 text-primary" />
            <div>
              <h1 className="text-3xl font-bold">{benchmarkSet.name}</h1>
              {benchmarkSet.description && (
                <p className="text-muted-foreground mt-1">{benchmarkSet.description}</p>
              )}
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            {isSite && (
              <Badge variant="default" className="flex items-center gap-1">
                <Globe className="h-3 w-3" />
                Site-Level
              </Badge>
            )}
            {isReadOnly && <Badge variant="default" className="bg-blue-600">Site</Badge>}
            {!benchmarkSet.isActive && <Badge variant="secondary">Inactive</Badge>}
            {benchmarkSet.sport && <Badge variant="outline">{benchmarkSet.sport}</Badge>}
            {benchmarkSet.level && <Badge variant="outline">{benchmarkSet.level}</Badge>}
            {benchmarkSet.gender && <Badge variant="outline">{benchmarkSet.gender}</Badge>}
            {benchmarkSet.isTemplate && <Badge variant="secondary">Template</Badge>}
          </div>
        </div>
        {/* Hide controls for site-level sets (read-only) */}
        {!isReadOnly && (
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <label
                htmlFor="active-toggle-detail"
                className="text-sm font-medium cursor-pointer"
              >
                Active
              </label>
              <Switch
                id="active-toggle-detail"
                checked={benchmarkSet.isActive}
                onCheckedChange={handleToggleActive}
                disabled={updateMutation.isPending}
              />
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setShowEditForm(true)}>
                <Pencil className="mr-2 h-4 w-4" />
                Edit Set
              </Button>
              <Button variant="destructive" onClick={() => setShowDeleteDialog(true)}>
                <Trash className="mr-2 h-4 w-4" />
                Delete Set
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Site-level set info banner */}
      {(isSite || isReadOnly) && (
        <Card className="bg-blue-50 border-blue-200">
          <CardContent className="flex items-center gap-3 py-4">
            <Info className="h-5 w-5 text-blue-600 shrink-0" />
            <p className="text-sm text-blue-800">
              {isSite
                ? "This is a site-level benchmark set. It can only contain site benchmarks (not organization-specific custom benchmarks)."
                : "This is a site-level benchmark set managed by site administrators. You can view the benchmarks in this set, but editing is not available."}
            </p>
          </CardContent>
        </Card>
      )}

      {/* Benchmarks in Set */}
      <Card>
        <CardHeader>
          <div className="flex justify-between items-center">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Target className="h-5 w-5" />
                Benchmarks in Set
              </CardTitle>
              <CardDescription>
                {sortedItems.length === 0
                  ? isSite
                    ? "No benchmarks added yet. Add site benchmarks to use this set."
                    : "No benchmarks added yet. Add benchmarks to use this set in reports and analytics."
                  : `${sortedItems.length} benchmark${sortedItems.length !== 1 ? "s" : ""} in this set`}
              </CardDescription>
            </div>
            {/* Hide add button for site-level sets (read-only) */}
            {!isReadOnly && (
              <Button onClick={() => setShowAddDialog(true)} disabled={availableBenchmarks.length === 0}>
                <Plus className="mr-2 h-4 w-4" />
                Add Benchmark
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {sortedItems.length === 0 ? (
            <div className="text-center py-12 border-2 border-dashed rounded-lg">
              <Target className="mx-auto h-12 w-12 text-muted-foreground mb-4" />
              <h3 className="text-lg font-semibold mb-2">No Benchmarks Yet</h3>
              <p className="text-muted-foreground mb-4">
                {isReadOnly
                  ? "This site-level set has no benchmarks. Contact a site administrator to add benchmarks."
                  : isSite
                    ? "Add site benchmarks to this set."
                    : "Add benchmarks from your organization's enabled benchmarks."}
              </p>
              {!isReadOnly && (
                <Button onClick={() => setShowAddDialog(true)} disabled={availableBenchmarks.length === 0}>
                  <Plus className="mr-2 h-4 w-4" />
                  Add First Benchmark
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {sortedItems.map((item, index) => (
                <div
                  key={item.id}
                  data-benchmark-item
                  className="flex items-center gap-3 p-3 border rounded-lg hover:bg-muted/50 transition-colors"
                >
                  {/* Hide reorder controls for site-level sets (read-only) */}
                  {!isReadOnly && (
                    <>
                      <div className="flex flex-col gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => handleMoveItem(item.id, "up")}
                          disabled={index === 0 || reorderMutation.isPending}
                          aria-label="Move up"
                        >
                          <ChevronUp className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => handleMoveItem(item.id, "down")}
                          disabled={index === sortedItems.length - 1 || reorderMutation.isPending}
                          aria-label="Move down"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </Button>
                      </div>
                      <GripVertical className="h-5 w-5 text-muted-foreground" />
                    </>
                  )}
                  <div className="flex-1">
                    <div className="font-medium">
                      {item.customLabel || item.benchmark?.name || "Unknown Benchmark"}
                    </div>
                    <div className="text-sm text-muted-foreground flex items-center gap-2">
                      <Badge variant="outline" className="text-xs">
                        {item.benchmarkType === "site" ? "Site" : "Custom"}
                      </Badge>
                      {item.benchmark?.metricCode && (
                        <span>{item.benchmark.metricCode}</span>
                      )}
                      {item.benchmark?.benchmarkValue && (
                        <span>
                          {operatorSymbol(item.benchmark.comparisonOperator)} {item.benchmark.benchmarkValue}
                        </span>
                      )}
                    </div>
                  </div>
                  {/* Hide remove button for site-level sets (read-only) */}
                  {!isReadOnly && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-destructive hover:text-destructive hover:bg-destructive/10"
                      onClick={() => setItemToRemove(item.id)}
                      aria-label="Remove benchmark"
                    >
                      <Trash className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Add Benchmark Dialog */}
      <Dialog open={showAddDialog} onOpenChange={(open) => {
        setShowAddDialog(open);
        if (!open) setSelectedBenchmarkIds(new Set());
      }}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle>Add {isSite ? "Site Benchmarks" : "Benchmarks"} to Set</DialogTitle>
            <DialogDescription>
              {isSite
                ? "Select benchmarks to add to this set."
                : "Select benchmarks from your organization's enabled benchmarks."}
              {selectedBenchmarkIds.size > 0 && ` (${selectedBenchmarkIds.size} selected)`}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-hidden py-4">
            {availableBenchmarks.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">
                All {isSite ? "site" : "enabled"} benchmarks are already in this set.
              </p>
            ) : (
              <BenchmarkChecklist
                items={availableBenchmarks}
                getKey={getBenchmarkKey}
                getLabel={getBenchmarkLabel}
                getMeta={getBenchmarkMeta}
                groupBy={noGroup}
                selected={[...selectedBenchmarkIds]}
                onChange={(ids) => setSelectedBenchmarkIds(new Set(ids))}
                listClassName="max-h-[45vh]"
                renderDetail={(b) => (
                  <div className="text-sm text-muted-foreground flex items-center gap-2">
                    <Badge variant="outline" className="text-xs">
                      {b.type === "site" ? "Site" : "Custom"}
                    </Badge>
                    {b.metricCode && <span>{b.metricCode}</span>}
                    {b.benchmarkValue && (
                      <span>{operatorSymbol(b.comparisonOperator)} {b.benchmarkValue}</span>
                    )}
                  </div>
                )}
              />
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleAddSelected}
              disabled={selectedBenchmarkIds.size === 0 || addMutation.isPending}
            >
              {addMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Add{selectedBenchmarkIds.size > 0 ? ` (${selectedBenchmarkIds.size})` : " Selected"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Remove Benchmark Confirmation */}
      <AlertDialog open={!!itemToRemove} onOpenChange={(open) => !open && setItemToRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Benchmark?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to remove this benchmark from the set? You can add it back later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleRemoveBenchmark}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Set Confirmation */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Benchmark Set?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{benchmarkSet.name}"? This action cannot be undone
              and will remove all benchmarks from this set.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteSet}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Edit Form Dialog */}
      <BenchmarkSetForm
        {...scopeProps}
        open={showEditForm}
        onClose={() => {
          setShowEditForm(false);
          refetch();
        }}
        benchmarkSet={benchmarkSet}
      />
    </div>
  );
}
