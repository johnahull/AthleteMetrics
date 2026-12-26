import { useFieldArray, type UseFormReturn } from "react-hook-form";
import { Plus } from "lucide-react";
import { PROGRAM_WEEKLY_TIMES_MAX } from "@shared/training-programs";
import type { SessionLocationView } from "@shared/training-sessions";
import { Button } from "@/components/ui/button";
import { DayField, PlaceFields } from "./form-fields";
import { LocationsDialog } from "./LocationsDialog";

/** The `weeklyTimes` of a program or a repeating session: a day, times, a location and spots each (AM-FEAT-038) */
export function WeeklyTimesFields({ form, organizationId, options, disabled, failed, onRemove }: {
  form: UseFormReturn<any, unknown, any>; organizationId: string; options: SessionLocationView[]; disabled: boolean; failed: boolean; onRemove?: (index: number) => void;
}) {
  const { control } = form;
  const times = useFieldArray({ control, name: "weeklyTimes" });
  const addTime = () => {
    const { locationId = "", spots } = form.getValues("weeklyTimes").slice(-1)[0] ?? {};
    times.append({ startTime: "", endTime: "", locationId, spots });
  };
  return (
    <>
      {times.fields.map((item, i) => (
        <div key={item.id} role="group" aria-label={`Weekly time ${i + 1}`} className="space-y-4 rounded-lg border bg-white p-4">
          <DayField control={control} name={`weeklyTimes.${i}.dayOfWeek`} disabled={disabled} />
          <PlaceFields control={control} prefix={`weeklyTimes.${i}.`} options={options} disabled={disabled} failed={failed} />
          {times.fields.length > 1 && <Button type="button" variant="outline" className="h-11" aria-label={`Remove weekly time ${i + 1}`} onClick={() => { times.remove(i); onRemove?.(i); }}>Remove</Button>}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {times.fields.length < PROGRAM_WEEKLY_TIMES_MAX && (
          <Button type="button" variant="outline" className="h-11" onClick={addTime}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add weekly time</Button>
        )}
        <LocationsDialog
          organizationId={organizationId}
          onAdded={(location) => form.getValues("weeklyTimes").forEach((t: { locationId?: string }, i: number) => {
            if (!t.locationId) form.setValue(`weeklyTimes.${i}.locationId`, location.id, { shouldDirty: true, shouldValidate: true });
          })}
        />
      </div>
    </>
  );
}
