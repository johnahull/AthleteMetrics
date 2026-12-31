import { useEffect, useState, useRef } from "react";
import { useForm, FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
} from "@/components/ui/form";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import {
  useCreateCustomBenchmark,
  useCreateSiteBenchmark,
  useUpdateCustomBenchmark,
  useUpdateSiteBenchmark,
} from "@/lib/benchmarks-api";
import {
  insertSiteBenchmarkSchema,
  type CustomBenchmark,
  type InsertSiteBenchmark,
  type SiteBenchmark,
  type SiteSport,
  type SitePosition,
} from "@shared/schema";
import type { z } from "zod";
import { OrganizationTypeMultiSelect } from "@/components/organization-type-multi-select";
import { useSports, usePositions } from "@/lib/sports-api";
import { useContextualLabels } from "@/hooks/useContextualLabels";
import type { BenchmarkScope } from "./benchmark-scope";

// Tier color options
const TIER_COLORS = [
  { value: "gold", label: "Gold", className: "bg-amber-500" },
  { value: "emerald", label: "Emerald", className: "bg-emerald-500" },
  { value: "silver", label: "Silver", className: "bg-slate-400" },
  { value: "blue", label: "Blue", className: "bg-blue-500" },
  { value: "bronze", label: "Bronze", className: "bg-orange-600" },
  { value: "amber", label: "Amber", className: "bg-amber-600" },
  { value: "slate", label: "Slate", className: "bg-slate-500" },
];

type BenchmarkFormProps = BenchmarkScope & {
  open: boolean;
  onClose: () => void;
  benchmark: SiteBenchmark | CustomBenchmark | null;
};

export function BenchmarkForm({ scope, organizationId = "", open, onClose, benchmark }: BenchmarkFormProps) {
  const isSite = scope === "site";
  const labels = useContextualLabels();
  const { toast } = useToast();
  const isEditing = !!benchmark;

  // Fetch available metrics: the site's, or those for the organization's type
  const { data: metrics = [] } = useQuery({
    queryKey: isSite ? ["/api/site-metrics"] : ["/api/metrics", organizationId],
    queryFn: async () => {
      const response = isSite
        ? await fetch("/api/site-metrics?includeInactive=false")
        : await fetch("/api/metrics?includeInactive=false", {
            headers: { "x-organization-id": organizationId },
          });
      if (!response.ok) throw new Error("Failed to fetch metrics");
      return response.json();
    },
    enabled: open && (isSite || !!organizationId),
  });

  const createSiteBenchmark = useCreateSiteBenchmark();
  const updateSiteBenchmark = useUpdateSiteBenchmark();
  const createCustomBenchmark = useCreateCustomBenchmark();
  const updateCustomBenchmark = useUpdateCustomBenchmark();
  const isPending =
    createSiteBenchmark.isPending ||
    updateSiteBenchmark.isPending ||
    createCustomBenchmark.isPending ||
    updateCustomBenchmark.isPending;

  // State for tier mode toggle
  const [isTierMode, setIsTierMode] = useState(false);

  // Both scopes share this schema: the custom one adds only organizationId, which is passed separately
  const form = useForm<z.input<typeof insertSiteBenchmarkSchema>, unknown, InsertSiteBenchmark>({
    resolver: zodResolver(insertSiteBenchmarkSchema),
    defaultValues: {
      metricCode: "",
      name: "",
      description: "",
      benchmarkValue: undefined,
      comparisonOperator: "lte",
      minValue: undefined,
      maxValue: undefined,
      tierGroupId: undefined,
      tierOrder: undefined,
      tierName: undefined,
      tierColor: undefined,
      gender: undefined,
      ageMin: undefined,
      ageMax: undefined,
      sport: undefined,
      position: undefined,
      level: undefined,
      applicableOrgTypes: undefined,
      isActive: true,
      displayOrder: undefined,
      color: undefined,
      icon: undefined,
    },
  });

  // Watch comparison operator to conditionally show range fields
  const comparisonOperator = form.watch("comparisonOperator");
  const selectedMetricCode = form.watch("metricCode");
  const selectedSport = form.watch("sport");

  // Fetch available sports
  const { data: sports = [] } = useSports();

  // Fetch positions for selected sport
  const { data: positions = [] } = usePositions(selectedSport || "");

  // Track previous sport to detect changes
  const previousSportRef = useRef(selectedSport);

  // Clear position when sport changes (any change, not just when becoming empty)
  useEffect(() => {
    if (previousSportRef.current !== selectedSport) {
      form.setValue("position", null);
      previousSportRef.current = selectedSport;
    }
  }, [selectedSport, form]);

  // Clear tier fields when switching away from range (the tier switch clears them itself)
  useEffect(() => {
    // getValues, not the watched value: that lags form.reset by a render and would drop a saved tier
    if (form.getValues("comparisonOperator") !== 'range') {
      form.setValue("tierGroupId", undefined);
      form.setValue("tierOrder", undefined);
      form.setValue("tierName", undefined);
      form.setValue("tierColor", undefined);
    }
  }, [comparisonOperator, form]);

  // Fetch existing tier groups for the selected metric
  const { data: tierGroups = [] } = useQuery({
    queryKey: ["/api/site-benchmarks/tier-groups", selectedMetricCode],
    queryFn: async () => {
      const url = selectedMetricCode
        ? `/api/site-benchmarks/tier-groups?metricCode=${selectedMetricCode}`
        : `/api/site-benchmarks/tier-groups`;
      const response = await fetch(url);
      if (!response.ok) return [];
      return response.json();
    },
    enabled: open && isTierMode,
  });

  useEffect(() => {
    if (benchmark) {
      // Tier fields can be edited in the site scope only; a custom benchmark keeps its own
      const tier = isSite ? benchmark : null;
      setIsTierMode(!!tier?.tierGroupId);

      form.reset({
        metricCode: benchmark.metricCode,
        name: benchmark.name,
        description: benchmark.description || "",
        benchmarkValue: benchmark.benchmarkValue ? parseFloat(benchmark.benchmarkValue) : undefined,
        comparisonOperator: benchmark.comparisonOperator as 'lte' | 'gte' | 'eq' | 'range',
        minValue: benchmark.minValue ? parseFloat(benchmark.minValue) : undefined,
        maxValue: benchmark.maxValue ? parseFloat(benchmark.maxValue) : undefined,
        tierGroupId: tier?.tierGroupId || undefined,
        tierOrder: tier?.tierOrder || undefined,
        tierName: tier?.tierName || undefined,
        tierColor: tier?.tierColor || undefined,
        gender: (benchmark.gender as 'Male' | 'Female' | 'Not Specified' | null) ?? undefined,
        ageMin: benchmark.ageMin || undefined,
        ageMax: benchmark.ageMax || undefined,
        sport: benchmark.sport || null,
        position: benchmark.position || null,
        level: benchmark.level || undefined,
        applicableOrgTypes: ("applicableOrgTypes" in benchmark && benchmark.applicableOrgTypes) || undefined,
        isActive: benchmark.isActive,
        displayOrder: benchmark.displayOrder || undefined,
        color: benchmark.color || undefined,
        icon: benchmark.icon || undefined,
      });
      // Sync ref with loaded benchmark's sport to prevent unwanted position clear
      previousSportRef.current = benchmark.sport || null;
    } else {
      setIsTierMode(false);
      form.reset({
        metricCode: "",
        name: "",
        description: "",
        benchmarkValue: undefined,
        comparisonOperator: "lte",
        minValue: undefined,
        maxValue: undefined,
        tierGroupId: undefined,
        tierOrder: undefined,
        tierName: undefined,
        tierColor: undefined,
        gender: undefined,
        ageMin: undefined,
        ageMax: undefined,
        sport: null,
        position: null,
        level: undefined,
        applicableOrgTypes: undefined,
        isActive: true,
        displayOrder: undefined,
        color: undefined,
        icon: undefined,
      });
      // Reset ref when creating new benchmark
      previousSportRef.current = null;
    }
  }, [benchmark, form, isSite]);

  const onSubmit = async (values: InsertSiteBenchmark) => {
    // A field hidden by an operator switch keeps its value: send only the mode in use
    const data = values.comparisonOperator === 'range'
      ? { ...values, benchmarkValue: undefined }
      : { ...values, minValue: undefined, maxValue: undefined };
    try {
      if (isEditing) {
        if (isSite) {
          await updateSiteBenchmark.mutateAsync({ id: benchmark.id, data });
        } else {
          await updateCustomBenchmark.mutateAsync({ organizationId, benchmarkId: benchmark.id, data });
        }
        toast({
          title: isSite ? "Benchmark Updated" : "Custom Benchmark Updated",
          description: `${isSite ? "Benchmark" : "Custom benchmark"} has been updated successfully.`,
        });
      } else {
        if (isSite) {
          await createSiteBenchmark.mutateAsync(data);
        } else {
          await createCustomBenchmark.mutateAsync({ organizationId, data });
        }
        toast({
          title: isSite ? "Benchmark Created" : "Custom Benchmark Created",
          description: `New ${isSite ? "" : "custom "}benchmark has been created successfully.`,
        });
      }
      onClose();
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : `Failed to save ${isSite ? "" : "custom "}benchmark.`,
        variant: "destructive",
      });
    }
  };

  // Show validation errors when form submission fails
  const onFormError = (errors: FieldErrors<InsertSiteBenchmark>) => {
    // Show toast with first error
    const firstError = Object.values(errors)[0];
    if (firstError?.message) {
      toast({
        title: "Validation Error",
        description: firstError.message,
        variant: "destructive",
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isSite
              ? isEditing ? "Edit Benchmark" : "Create New Benchmark"
              : isEditing ? "Edit Custom Benchmark" : "Create Custom Benchmark"}
          </DialogTitle>
          <DialogDescription>
            {isEditing
              ? `Update the ${isSite ? "" : "custom "}benchmark details below.`
              : isSite
                ? "Create a new benchmark that can be enabled by organizations."
                : "Create a custom benchmark specific to your organization."}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit, onFormError)} className="space-y-4">
            {/* Form Error Summary */}
            {Object.keys(form.formState.errors).length > 0 && (
              <div className="bg-destructive/15 border border-destructive text-destructive px-4 py-3 rounded-md">
                <p className="font-medium">Please fix the following errors:</p>
                <ul className="list-disc list-inside text-sm mt-1">
                  {Object.entries(form.formState.errors).map(([key, error]) => (
                    <li key={key}>{(error as any)?.message || `Invalid ${key}`}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="max-h-[60vh] overflow-y-auto pr-4">
              <div className="space-y-4">
                {/* Metric Code */}
                <FormField
                  control={form.control}
                  name="metricCode"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Metric *</FormLabel>
                      <Select
                        onValueChange={field.onChange}
                        value={field.value}
                        disabled={isEditing} // Cannot change metric after creation
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Select a metric" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {metrics.map((metric: any) => (
                            <SelectItem key={metric.code} value={metric.code}>
                              {metric.label} ({metric.code})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Name */}
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Benchmark Name *</FormLabel>
                      <FormControl>
                        <Input {...field} placeholder={isSite ? "Elite Performance Benchmark" : `Custom ${labels.team} Benchmark`} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Description */}
                <FormField
                  control={form.control}
                  name="description"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Description</FormLabel>
                      <FormControl>
                        <Textarea
                          {...field}
                          value={field.value || ""}
                          placeholder={`Describe what this ${isSite ? "" : "custom "}benchmark represents...`}
                          rows={3}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Comparison Operator */}
                <FormField
                  control={form.control}
                  name="comparisonOperator"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Benchmark Type</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid={isSite ? "comparison-operator-select" : undefined}>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="lte">≤ Lower is better (single value)</SelectItem>
                          <SelectItem value="gte">≥ Higher is better (single value)</SelectItem>
                          <SelectItem value="eq">= Exact match (single value)</SelectItem>
                          <SelectItem value="range">↔ Target Range (min-max)</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        {comparisonOperator === 'range'
                          ? "Athlete must fall within the specified range"
                          : "Single threshold comparison"}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Single Value (for non-range benchmarks) */}
                {comparisonOperator !== 'range' && (
                  <FormField
                    control={form.control}
                    name="benchmarkValue"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Target Value *</FormLabel>
                        <FormControl>
                          <Input
                            {...field}
                            type="number"
                            step="0.001"
                            placeholder="1.00"
                            value={field.value ?? ''}
                            onChange={(e) => field.onChange(e.target.value ? parseFloat(e.target.value) : undefined)}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                {/* Range Values (for range benchmarks) */}
                {comparisonOperator === 'range' && (
                  <div className="grid grid-cols-2 gap-4">
                    <FormField
                      control={form.control}
                      name="minValue"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Minimum Value *</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              type="number"
                              step="0.001"
                              placeholder="4.20"
                              value={field.value ?? ''}
                              onChange={(e) => field.onChange(e.target.value ? parseFloat(e.target.value) : undefined)}
                            />
                          </FormControl>
                          <FormDescription>Lower bound of acceptable range</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="maxValue"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Maximum Value *</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              type="number"
                              step="0.001"
                              placeholder="4.50"
                              value={field.value ?? ''}
                              onChange={(e) => field.onChange(e.target.value ? parseFloat(e.target.value) : undefined)}
                            />
                          </FormControl>
                          <FormDescription>Upper bound of acceptable range</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                )}

                {/* Tier Group Section (only for site range benchmarks) */}
                {isSite && comparisonOperator === 'range' && (
                  <div className="border-t pt-4 mt-4">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h3 className="text-sm font-semibold">Performance Tier</h3>
                        <p className="text-sm text-muted-foreground">
                          Group related benchmarks into tiers (e.g., Elite, Excellent, Good)
                        </p>
                      </div>
                      <Switch
                        checked={isTierMode}
                        onCheckedChange={(checked) => {
                          setIsTierMode(checked);
                          if (!checked) {
                            // Clear tier fields when disabling tier mode
                            form.setValue("tierGroupId", undefined);
                            form.setValue("tierOrder", undefined);
                            form.setValue("tierName", undefined);
                            form.setValue("tierColor", undefined);
                          } else {
                            // Generate new tier group ID when enabling
                            form.setValue("tierGroupId", crypto.randomUUID());
                          }
                        }}
                      />
                    </div>

                    {isTierMode && (
                      <div className="space-y-4 pl-4 border-l-2 border-muted">
                        {/* Tier Group Selection */}
                        {tierGroups.length > 0 && (
                          <FormField
                            control={form.control}
                            name="tierGroupId"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Tier Group</FormLabel>
                                <Select
                                  onValueChange={(value) => {
                                    if (value === "new") {
                                      field.onChange(crypto.randomUUID());
                                    } else {
                                      field.onChange(value);
                                    }
                                  }}
                                  value={field.value || "new"}
                                >
                                  <FormControl>
                                    <SelectTrigger>
                                      <SelectValue placeholder="Select or create tier group" />
                                    </SelectTrigger>
                                  </FormControl>
                                  <SelectContent>
                                    <SelectItem value="new">+ Create New Tier Group</SelectItem>
                                    {tierGroups.map((group: { tierGroupId: string; metricCode: string; tierCount: number }) => (
                                      <SelectItem key={group.tierGroupId} value={group.tierGroupId}>
                                        Existing Group ({group.tierCount} tiers)
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                <FormDescription>
                                  Add to an existing tier group or create a new one
                                </FormDescription>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        )}

                        {/* Tier Name */}
                        <FormField
                          control={form.control}
                          name="tierName"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Tier Name *</FormLabel>
                              <FormControl>
                                <Input
                                  {...field}
                                  value={field.value || ""}
                                  placeholder="e.g., Elite, Excellent, Good"
                                />
                              </FormControl>
                              <FormDescription>
                                Display name for this tier level
                              </FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        {/* Tier Order */}
                        <FormField
                          control={form.control}
                          name="tierOrder"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Tier Rank *</FormLabel>
                              <FormControl>
                                <Input
                                  {...field}
                                  type="number"
                                  min="1"
                                  step="1"
                                  placeholder="1"
                                  value={field.value ?? ""}
                                  onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : undefined)}
                                />
                              </FormControl>
                              <FormDescription>
                                1 = best tier, 2 = second best, etc.
                              </FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        {/* Tier Color */}
                        <FormField
                          control={form.control}
                          name="tierColor"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Tier Color</FormLabel>
                              <Select
                                onValueChange={field.onChange}
                                value={field.value || ""}
                              >
                                <FormControl>
                                  <SelectTrigger>
                                    <SelectValue placeholder="Select a color" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                  {TIER_COLORS.map((color) => (
                                    <SelectItem key={color.value} value={color.value}>
                                      <div className="flex items-center gap-2">
                                        <div className={`w-4 h-4 rounded ${color.className}`} />
                                        {color.label}
                                      </div>
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <FormDescription>
                                Color for the tier badge display
                              </FormDescription>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Athlete Filters Section */}
                <div className="border-t pt-4 mt-4">
                  <h3 className="text-sm font-semibold mb-3">Athlete Filters (Optional)</h3>
                  <p className="text-sm text-muted-foreground mb-4">
                    {isSite
                      ? "Leave blank to apply to all athletes. Specify filters to target specific athlete groups."
                      : "Target specific athlete groups within your organization."}
                  </p>

                  {/* Gender */}
                  <FormField
                    control={form.control}
                    name="gender"
                    render={({ field }) => (
                      <FormItem className="mb-4">
                        <FormLabel>Gender</FormLabel>
                        <Select
                          onValueChange={(value) =>
                            field.onChange(value === "all" ? undefined : value)
                          }
                          value={field.value || "all"}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="All genders" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="all">All Genders</SelectItem>
                            <SelectItem value="Male">Male</SelectItem>
                            <SelectItem value="Female">Female</SelectItem>
                            <SelectItem value="Not Specified">Not Specified</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Age Range */}
                  <div className="grid grid-cols-2 gap-4 mb-4">
                    <FormField
                      control={form.control}
                      name="ageMin"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Min Age</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              type="number"
                              placeholder="e.g., 18"
                              value={field.value ?? ""}
                              onChange={(e) =>
                                field.onChange(e.target.value ? parseInt(e.target.value) : undefined)
                              }
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name="ageMax"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Max Age</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              type="number"
                              placeholder="e.g., 22"
                              value={field.value ?? ""}
                              onChange={(e) =>
                                field.onChange(e.target.value ? parseInt(e.target.value) : undefined)
                              }
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  {/* Sport */}
                  <FormField
                    control={form.control}
                    name="sport"
                    render={({ field }) => (
                      <FormItem className="mb-4">
                        <FormLabel>Sport</FormLabel>
                        <Select
                          onValueChange={(value) =>
                            field.onChange(value === "all" ? null : value)
                          }
                          value={field.value || "all"}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="All sports" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="all">All Sports</SelectItem>
                            {sports.map((sport: SiteSport) => (
                              <SelectItem key={sport.code} value={sport.code}>
                                {sport.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormDescription>
                          Leave as "All Sports" to apply to athletes in any sport
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Position */}
                  <FormField
                    control={form.control}
                    name="position"
                    render={({ field }) => (
                      <FormItem className="mb-4">
                        <FormLabel>Position</FormLabel>
                        <Select
                          onValueChange={(value) =>
                            field.onChange(value === "all" ? null : value)
                          }
                          value={field.value || "all"}
                          disabled={!selectedSport}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder={selectedSport ? "All positions" : "Select sport first"} />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="all">All Positions</SelectItem>
                            {positions.map((position: SitePosition) => (
                              <SelectItem key={position.id} value={position.name}>
                                {position.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormDescription>
                          {selectedSport
                            ? "Leave as \"All Positions\" to apply to athletes in any position"
                            : "Select a sport first to filter by position"}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Level */}
                  <FormField
                    control={form.control}
                    name="level"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Level</FormLabel>
                        <FormControl>
                          <Input
                            {...field}
                            value={field.value || ""}
                            placeholder={isSite ? "e.g., College, High School, Club" : "e.g., Varsity, JV"}
                          />
                        </FormControl>
                        <FormDescription>Skill or competitive level</FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Organization Types */}
                  {isSite && (
                    <FormField
                      control={form.control}
                      name="applicableOrgTypes"
                      render={({ field }) => (
                        <FormItem className="mt-4">
                          <FormLabel>Applicable to Organization Types</FormLabel>
                          <FormControl>
                            <OrganizationTypeMultiSelect
                              value={field.value}
                              onChange={field.onChange}
                              placeholder="All organizations (default)"
                            />
                          </FormControl>
                          <FormDescription>
                            Leave empty to apply this benchmark to all organization types.
                            Select specific types to restrict applicability.
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  )}
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isPending}
              >
                {isPending
                  ? "Saving..."
                  : isEditing
                    ? "Update Benchmark"
                    : "Create Benchmark"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
