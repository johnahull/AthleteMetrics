import type { Control, FieldPath, FieldValues } from "react-hook-form";
import { MAX_METRIC_MEANING_LENGTH } from "@shared/metric-meaning";
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Textarea } from "@/components/ui/textarea";

/** The "Meaning for families" row of the site metric form and the custom metric form */
export function MetricMeaningField<T extends FieldValues>({ control, name }: { control: Control<T, unknown, any>; name: FieldPath<T> }) {
  return (
    <FormField
      control={control as Control<T>}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>Meaning for families</FormLabel>
          <FormControl>
            <Textarea
              {...field}
              placeholder="What a good or slow result says about the athlete..."
              rows={3}
              maxLength={MAX_METRIC_MEANING_LENGTH}
              data-testid="metric-meaning-input"
            />
          </FormControl>
          <FormDescription>
            Written for parents, no numbers, no medical claims ({field.value?.length ?? 0}/{MAX_METRIC_MEANING_LENGTH})
          </FormDescription>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
