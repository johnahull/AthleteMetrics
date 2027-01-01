import React, { useState } from 'react';
import { useFormContext, Controller } from 'react-hook-form';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useAvailableMetrics } from '@/hooks/use-available-metrics';
import { useEntryOrganization, athletesKey } from '@/hooks/use-entry-organization';
import { DurationInput } from '@/components/duration-input';

interface BatchEntryCardProps {
  fields: any[];
  deleteRow: (index: number) => void;
}

export function BatchEntryCard({ fields, deleteRow }: BatchEntryCardProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const { register, control, watch } = useFormContext();

  const { organizationId, required } = useEntryOrganization();
  const { data: athletes = [], isLoading: athletesLoading } = useQuery<any[]>({
    queryKey: athletesKey(organizationId),
    ...(required && !organizationId && { enabled: false }),
  });

  const { metrics: availableMetrics, isLoading: metricsLoading } = useAvailableMetrics(organizationId);

  // A select filled before its options exist stays empty, so a restored draft waits for them
  if (fields.length === 0 || athletesLoading || metricsLoading) {
    return null;
  }

  const currentField = fields[currentIndex];
  const currentMetric = watch(`measurements.${currentIndex}.metric`);
  const isDuration = availableMetrics.find((m) => m.code === currentMetric)?.displayFormat === 'duration';
  const canGoPrevious = currentIndex > 0;
  const canGoNext = currentIndex < fields.length - 1;

  const handlePrevious = () => {
    if (canGoPrevious) {
      setCurrentIndex(currentIndex - 1);
    }
  };

  const handleNext = () => {
    if (canGoNext) {
      setCurrentIndex(currentIndex + 1);
    }
  };

  const handleDelete = () => {
    deleteRow(currentIndex);
    if (currentIndex >= fields.length - 1 && currentIndex > 0) {
      setCurrentIndex(currentIndex - 1);
    }
  };

  return (
    <div data-testid="batch-card-view">
      <Card>
        <CardContent className="pt-6">
          <div className="flex justify-between items-center mb-4">
            <span className="text-sm text-muted-foreground">
              Entry {currentIndex + 1} of {fields.length}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleDelete}
              data-testid={`batch-delete-card-${currentIndex}`}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>

          <div
            // New inputs per entry: reused ones keep showing the previous entry's values
            key={currentField.id}
            className="space-y-4"
            data-testid={`batch-card-${currentIndex}`}
          >
            {/* Athlete Select */}
            <div>
              <label className="text-sm font-medium mb-1 block">
                Athlete
              </label>
              <select
                {...register(`measurements.${currentIndex}.athleteId`)}
                className="w-full p-2 border rounded"
              >
                <option value="">Select athlete...</option>
                {athletes?.map((athlete: any) => (
                  <option key={athlete.id} value={athlete.id}>
                    {athlete.fullName}
                  </option>
                ))}
              </select>
            </div>

            {/* Date Input */}
            <div>
              <label className="text-sm font-medium mb-1 block">Date</label>
              <Input
                type="date"
                {...register(`measurements.${currentIndex}.date`)}
              />
            </div>

            {/* Metric Select */}
            <div>
              <label className="text-sm font-medium mb-1 block">Metric</label>
              <select
                {...register(`measurements.${currentIndex}.metric`)}
                className="w-full p-2 border rounded"
              >
                {availableMetrics.map((metric) => (
                  <option key={metric.code} value={metric.code}>
                    {metric.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Value Input */}
            <div>
              <label className="text-sm font-medium mb-1 block">Value</label>
              {isDuration ? (
                <Controller
                  key={currentIndex}
                  control={control}
                  name={`measurements.${currentIndex}.value`}
                  render={({ field }) => (
                    <DurationInput
                      name={field.name}
                      ref={field.ref}
                      onBlur={field.onBlur}
                      value={field.value}
                      onValueChange={field.onChange}
                      data-testid="batch-card-value"
                    />
                  )}
                />
              ) : (
              <Input
                type="number"
                step="0.001"
                {...register(`measurements.${currentIndex}.value`, {
                  valueAsNumber: true,
                })}
                data-testid="batch-card-value"
              />
              )}
            </div>

            {/* Notes Input */}
            <div>
              <label className="text-sm font-medium mb-1 block">
                Notes (Optional)
              </label>
              <Input
                type="text"
                {...register(`measurements.${currentIndex}.notes`)}
                placeholder="Add notes..."
                maxLength={1000}
              />
            </div>
          </div>

          {/* Navigation */}
          <div className="flex justify-between mt-6">
            <Button
              type="button"
              variant="outline"
              onClick={handlePrevious}
              disabled={!canGoPrevious}
              aria-label="Go to previous measurement entry"
            >
              <ChevronLeft className="h-4 w-4 mr-1" />
              Previous
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={handleNext}
              disabled={!canGoNext}
              aria-label="Go to next measurement entry"
            >
              Next
              <ChevronRight className="h-4 w-4 ml-1" />
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
