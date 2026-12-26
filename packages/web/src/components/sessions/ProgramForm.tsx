import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { programFormSchema, type ProgramFormInput, type ProgramView } from "@shared/training-programs";
import { SESSION_NAME_MAX, SESSION_WEEKS_MAX } from "@shared/training-sessions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { zoneName } from "@/lib/session-format";
import { useCreateProgram, useUpdateProgram } from "@/lib/training-programs-api";
import { useSessionLocations, useSessionWeek } from "@/lib/training-sessions-api";
import { InputField, RadioField } from "./form-fields";
import { WeeklyTimesFields } from "./WeeklyTimesFields";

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
            <WeeklyTimesFields form={form} organizationId={organizationId} options={options} disabled={pending} failed={locationsFailed} />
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
