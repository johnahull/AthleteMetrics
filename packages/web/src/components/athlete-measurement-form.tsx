import { useForm } from "react-hook-form";
import { format } from "date-fns";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { insertMeasurementSchema, type InsertMeasurement } from "@shared/schema";
import { Save } from "lucide-react";
import { useAvailableMetrics } from "@/hooks/use-available-metrics";
import { DurationInput } from "@/components/duration-input";
import { useAuth } from "@/lib/auth";
import { useEntryOrganization } from "@/hooks/use-entry-organization";
import { EntryOrganizationSelect } from "@/components/EntryOrganizationSelect";
import { isMovementQualityMetric } from "@shared/peer-comparison-exclusions";
import { PairedInputFields } from "@/components/measurement/PairedInputFields";
import { LastSetContextLine } from "@/components/measurement/LastSetContextLine";
import { parseFieldError } from "@/lib/parse-field-error";
import { z } from "zod";
import { invalidateMeasurementQueries } from '@/lib/invalidate-measurement-queries';

interface AthleteMeasurementFormProps {
  athleteId: string;
  athleteName: string;
  onSuccess?: () => void;
}

// Create dynamic measurement schema that accepts any metric string
// Backend will validate against org-enabled metrics
export const dynamicMeasurementSchema = insertMeasurementSchema.omit({ metric: true }).extend({
  metric: z.string().min(1, "Metric is required"),
  // The shared schema allows 0 for MQ 0-3 scores (entered via the event MQ panel);
  // this general form keeps the positive() rule so its default 0 is never submitted.
  value: z.number().positive("Value must be positive"),
});

type DynamicInsertMeasurement = z.infer<typeof dynamicMeasurementSchema>;

export default function AthleteMeasurementForm({ athleteId, athleteName, onSuccess }: AthleteMeasurementFormProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { user } = useAuth();
  const { organizationId, required } = useEntryOrganization(athleteId);
  // Your own result stays personal, so it needs no organization
  const needsOrganization = required && athleteId !== user?.id;

  // Get available metrics using centralized hook (filters by active+enabled).
  // Movement Quality scores are coach-entered: athletes are not offered them.
  const { metrics: enabledMetrics } = useAvailableMetrics(organizationId);
  const availableMetrics = user?.role === "athlete"
    ? enabledMetrics.filter((m) => !isMovementQualityMetric(m.code))
    : enabledMetrics;

  const firstMetricCode = "FLY10_TIME";

  const form = useForm<z.input<typeof dynamicMeasurementSchema>, unknown, DynamicInsertMeasurement>({
    resolver: zodResolver(dynamicMeasurementSchema),
    defaultValues: {
      userId: athleteId,
      date: format(new Date(), 'yyyy-MM-dd'),
      metric: firstMetricCode,
      value: 0,
      notes: "",
    },
  });

  const createMeasurementMutation = useMutation({
    mutationFn: async (data: DynamicInsertMeasurement) => {
      const response = await apiRequest("POST", "/api/measurements", { ...data, organizationId });
      return response.json();
    },
    onSuccess: () => {
      invalidateMeasurementQueries(queryClient);
      toast({
        title: "Success",
        description: "Measurement added successfully",
      });
      // Batch-entry preservation: keep metric + date so the athlete can log a
      // second working set without re-picking the metric. Clear only the
      // values, then return focus to the primary input field.
      form.resetField("value", { defaultValue: 0 });
      form.resetField("auxiliaryValue", { defaultValue: undefined });
      form.resetField("notes", { defaultValue: "" });
      form.clearErrors();
      setTimeout(() => form.setFocus("value"), 0);
      onSuccess?.();
    },
    onError: (error: Error) => {
      const fieldErr = parseFieldError(error);
      if (fieldErr && fieldErr.field === 'auxiliaryValue') {
        form.setError('auxiliaryValue', { type: 'server', message: fieldErr.message });
      } else if (fieldErr && fieldErr.field === 'primaryValue') {
        form.setError('value', { type: 'server', message: fieldErr.message });
      }
      toast({
        title: "Error",
        description: fieldErr?.message ?? "Failed to add measurement",
        variant: "destructive",
      });
    },
  });

  const metric = form.watch("metric");
  const selectedMetric = availableMetrics.find((m) => m.code === metric);
  const isDuration = selectedMetric?.displayFormat === "duration";
  // Get unit from metric config dynamically
  const units = availableMetrics.find(m => m.code === metric)?.unit || "";

  const onSubmit = (data: DynamicInsertMeasurement) => {
    createMeasurementMutation.mutate({
      ...data,
      userId: athleteId,
    });
  };

  return (
    <div className="space-y-6">
      <div className="text-sm text-gray-600 mb-4">
        Adding measurement for: <span className="font-medium">{athleteName}</span>
      </div>

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          {needsOrganization && <EntryOrganizationSelect athleteId={athleteId} />}
          {/* Last-set context: shown when a metric is selected and the athlete
              has prior measurements for it. Click-to-copy seeds the form with
              the previous values, useful for matching/beating a prior set. */}
          {selectedMetric && (
            <LastSetContextLine athleteId={athleteId} metric={selectedMetric} />
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Date */}
            <FormField
              control={form.control}
              name="date"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Test Date <span className="text-red-500">*</span>
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type="date"
                      min="1970-01-01"
                      disabled={createMeasurementMutation.isPending}
                      data-testid="input-measurement-date"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Metric Type */}
            <FormField
              control={form.control}
              name="metric"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Metric <span className="text-red-500">*</span>
                  </FormLabel>
                  <Select
                    value={field.value}
                    onValueChange={field.onChange}
                    disabled={createMeasurementMutation.isPending}
                  >
                    <FormControl>
                      <SelectTrigger data-testid="select-measurement-metric">
                        <SelectValue placeholder="Select metric..." />
                      </SelectTrigger>
                    </FormControl>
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
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Paired-input metrics (e.g. 1RM-est) take over the Value slot
                with a richer (load + reps + live preview) component. */}
            {selectedMetric?.auxiliaryInputConfig ? (
              <PairedInputFields
                metricCode={selectedMetric.code}
                config={selectedMetric.auxiliaryInputConfig}
                disabled={createMeasurementMutation.isPending}
                onMetricSwitch={(newCode) => {
                  form.setValue("metric", newCode, { shouldValidate: true });
                  form.setValue("auxiliaryValue", undefined, { shouldValidate: false });
                }}
              />
            ) : (
              <FormField
                control={form.control}
                name="value"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      Value <span className="text-red-500">*</span>
                    </FormLabel>
                    <div className="flex">
                      <FormControl>
                        {isDuration ? (
                          <DurationInput
                            name={field.name}
                            ref={field.ref}
                            onBlur={field.onBlur}
                            value={field.value}
                            onValueChange={field.onChange}
                            disabled={createMeasurementMutation.isPending}
                            data-testid="input-measurement-value"
                          />
                        ) : (
                        <Input
                          {...field}
                          type="number"
                          step="0.001"
                          placeholder="Enter value"
                          disabled={createMeasurementMutation.isPending}
                          className={units ? "rounded-r-none" : ""}
                          data-testid="input-measurement-value"
                          onChange={(e) => field.onChange(parseFloat(e.target.value) || 0)}
                          value={field.value || ''}
                        />
                        )}
                      </FormControl>
                      {units && !isDuration && (
                        <div className="px-4 py-2 bg-gray-100 border border-l-0 border-gray-300 rounded-r-lg text-gray-600 text-sm">
                          {units}
                        </div>
                      )}
                    </div>
                    <p className="text-xs text-gray-500">Units auto-selected based on metric</p>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
          </div>

          {/* Notes */}
          <FormField
            control={form.control}
            name="notes"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Notes</FormLabel>
                <FormControl>
                  <Textarea 
                    {...field}
                    value={field.value || ""}
                    placeholder="Optional notes about this measurement..."
                    disabled={createMeasurementMutation.isPending}
                    rows={3}
                    data-testid="textarea-measurement-notes"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          {/* Submit Button */}
          <div className="flex justify-end gap-x-3 pt-4">
            <Button 
              type="submit" 
              disabled={createMeasurementMutation.isPending || (needsOrganization && !organizationId)}
              data-testid="button-save-measurement"
            >
              <Save className="h-4 w-4 mr-2" />
              {createMeasurementMutation.isPending ? "Saving..." : "Save Measurement"}
            </Button>
          </div>
        </form>
      </Form>
    </div>
  );
}