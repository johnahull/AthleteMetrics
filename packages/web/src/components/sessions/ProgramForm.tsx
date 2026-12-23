import { useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Plus } from "lucide-react";
import { PROGRAM_WEEKLY_TIMES_MAX, programFormSchema, type ProgramFormInput, type ProgramView } from "@shared/training-programs";
import { SESSION_NAME_MAX, SESSION_WEEKS_MAX } from "@shared/training-sessions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { zoneName } from "@/lib/session-format";
import { useCreateProgram, useUpdateProgram } from "@/lib/training-programs-api";
import { useSessionLocations, useSessionWeek } from "@/lib/training-sessions-api";
import { DayField, InputField, PlaceFields, RadioField } from "./form-fields";
import { LocationsDialog } from "./LocationsDialog";

type FormInput = z.input<typeof programFormSchema>;

/** Creates or edits a program (AM-FEAT-038). Give it a key per program: it is filled once. */
export function ProgramForm({ organizationId, program, onSaved }: { organizationId: string; program?: ProgramView; onSaved: (program: ProgramView) => void }) {
  const { toast } = useToast();
  const { data: locations, isError: locationsFailed } = useSessionLocations(organizationId);
  const organizationZone = useSessionWeek(organizationId, undefined).data?.timeZone;
  const create = useCreateProgram(organizationId);
  const update = useUpdateProgram();
  const [error, setError] = useState<string | null>(null);
  const [loadedUpdatedAt] = useState(program?.updatedAt ?? ""); // see SessionForm
  const pending = create.isPending || update.isPending;
  const draft = !program || program.status === "draft";
  const fixed = !!program?.everEnrolled;
  const form = useForm<FormInput, unknown, ProgramFormInput>({
    // After a change the old and the new weekly time are both listed and may overlap; here they are not edited then
    resolver: zodResolver(fixed ? programFormSchema.extend({ weeklyTimes: z.any() }) : programFormSchema),
    defaultValues: program
      ? {
          name: program.name, weeks: program.weeks, ageGroup: program.ageGroup, shownPublicly: program.shownPublicly,
          weeklyTimes: program.weeklyTimes.map(({ dayOfWeek, startTime, endTime, spots, location }) => ({ dayOfWeek, startTime, endTime, spots, locationId: location.id })),
        }
      // No default for youth or adult: a wrong one would put children and adults together
      : { name: "", shownPublicly: false, weeklyTimes: [{ startTime: "", endTime: "", locationId: "" }] },
  });
  const { control } = form;
  const times = useFieldArray({ control, name: "weeklyTimes" });
  const used = (program?.weeklyTimes ?? []).map((t) => t.location).filter((l, i, all) => l.retired && all.findIndex((o) => o.id === l.id) === i);
  const options = [...used, ...(locations ?? [])];

  const submit = (publish: boolean) => form.handleSubmit(async (values) => {
    setError(null);
    try {
      const saved = program
        ? await update.mutateAsync({ ...values, weeklyTimes: fixed ? undefined : values.weeklyTimes, id: program.id, updatedAt: loadedUpdatedAt, publish })
        : await create.mutateAsync({ ...values, publish });
      toast({ title: publish ? "Program published" : draft ? "Draft saved" : "Program saved" });
      onSaved(saved);
    } catch (err) {
      setError((err as Error).message);
    }
  });
  const addTime = () => {
    const { locationId = "", spots } = form.getValues("weeklyTimes").slice(-1)[0] ?? {};
    times.append({ startTime: "", endTime: "", locationId, spots } as FormInput["weeklyTimes"][number]);
  };

  return (
    <Form {...form}>
      <form onSubmit={submit(false)} noValidate>
        <fieldset disabled={pending} className="min-w-0 space-y-6">
          <InputField control={control} name="name" label="Name" maxLength={SESSION_NAME_MAX} description="Every date gets this name. It can be public: leave out school and team names." />
          {fixed && <Alert><AlertDescription>An athlete was enrolled, so the length and youth or adult cannot change. Change a weekly time on the program page.</AlertDescription></Alert>}
          <InputField control={control} name="weeks" label="Length in weeks" type="number" min={1} max={SESSION_WEEKS_MAX} disabled={fixed} description="Each athlete gets the full length from their own start date." />
          <RadioField
            control={control} name="ageGroup" label="Youth or adult"
            options={[{ value: "youth", label: "Youth (under 18)", disabled: fixed }, { value: "adult", label: "Adult (18 and over)", disabled: fixed }]}
          />

          {!fixed && <section aria-labelledby="weekly-times" className="space-y-4">
            <h2 id="weekly-times" className="text-base font-semibold">Weekly times</h2>
            {times.fields.map((item, i) => (
              <div key={item.id} role="group" aria-label={`Weekly time ${i + 1}`} className="space-y-4 rounded-lg border bg-white p-4">
                <DayField control={control} name={`weeklyTimes.${i}.dayOfWeek`} disabled={pending} />
                <PlaceFields control={control} prefix={`weeklyTimes.${i}.`} options={options} disabled={pending} failed={locationsFailed} />
                {times.fields.length > 1 && <Button type="button" variant="outline" className="h-11" aria-label={`Remove weekly time ${i + 1}`} onClick={() => times.remove(i)}>Remove</Button>}
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              {times.fields.length < PROGRAM_WEEKLY_TIMES_MAX && (
                <Button type="button" variant="outline" className="h-11" onClick={addTime}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add weekly time</Button>
              )}
              <LocationsDialog
                organizationId={organizationId}
                onAdded={(location) => form.getValues("weeklyTimes").forEach((t, i) => {
                  if (!t.locationId) form.setValue(`weeklyTimes.${i}.locationId`, location.id, { shouldDirty: true, shouldValidate: true });
                })}
              />
            </div>
            {organizationZone && <p className="text-sm text-muted-foreground">Times are in {zoneName(organizationZone)}.</p>}
          </section>}

          <FormField control={control} name="shownPublicly" render={({ field }) => (
            <FormItem className="flex flex-row items-center justify-between gap-4 rounded-lg border p-4">
              <div className="grid gap-y-0.5">
                <FormLabel>Show on the public page</FormLabel>
                <FormDescription>The dates show as "Coach placement". Families cannot book them.</FormDescription>
              </div>
              <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl>
            </FormItem>
          )} />

          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}

          <div className="flex flex-col gap-2 sm:flex-row">
            {draft && <Button type="button" onClick={submit(true)}>Publish</Button>}
            <Button type="submit" variant={draft ? "outline" : "default"}>{draft ? "Save as draft" : "Save changes"}</Button>
          </div>
        </fieldset>
      </form>
    </Form>
  );
}
