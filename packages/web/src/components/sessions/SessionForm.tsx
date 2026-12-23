import { useState, type ReactNode } from "react";
import { useForm, type Control } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import {
  SESSION_FOCUS_MAX, SESSION_NAME_MAX, SESSION_SPOTS_MAX, SESSION_WEEKS_MAX, sessionFormSchema, type CoachSessionView, type SessionFormInput,
} from "@shared/training-sessions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { zoneName } from "@/lib/session-format";
import { useCreateSessions, useSessionLocations, useSessionWeek, useUpdateSession } from "@/lib/training-sessions-api";
import { LocationsDialog } from "./LocationsDialog";

type FormInput = z.input<typeof sessionFormSchema>;
type FormControlType = Control<FormInput, unknown, SessionFormInput>;

function InputField({ control, name, label, description, ...input }: {
  control: FormControlType; name: "name" | "focus" | "sessionDate" | "startTime" | "endTime" | "spots" | "weeks"; label: string; description?: string;
} & Pick<React.ComponentProps<"input">, "type" | "maxLength" | "min" | "max">) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>{label}</FormLabel>
        <FormControl>
          <Input
            {...field}
            {...input}
            value={field.value ?? ""}
            onChange={(e) => field.onChange(input.type !== "number" ? e : e.target.value === "" ? undefined : Number(e.target.value))}
          />
        </FormControl>
        {description && <FormDescription>{description}</FormDescription>}
        <FormMessage />
      </FormItem>
    )} />
  );
}

function RadioField({ control, name, label, description, options, onChange }: {
  control: FormControlType; name: "ageGroup" | "bookingMode"; label: string; description?: ReactNode; onChange?: (value: string) => void;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
}) {
  return (
    <FormField control={control} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>{label}</FormLabel>
        <FormControl>
          <RadioGroup value={field.value ?? ""} onValueChange={(value) => { field.onChange(value); onChange?.(value); }} aria-label={label}>
            {options.map((option) => (
              <label key={option.value} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm">
                <RadioGroupItem value={option.value} disabled={option.disabled} />
                {option.label}
              </label>
            ))}
          </RadioGroup>
        </FormControl>
        {description && <FormDescription>{description}</FormDescription>}
        <FormMessage />
      </FormItem>
    )} />
  );
}

/** Creates sessions, or edits one date (AM-FEAT-038). Give it a key per session: it is filled once. */
export function SessionForm({ organizationId, session, onSaved }: {
  organizationId: string; session?: CoachSessionView; onSaved: (session: CoachSessionView) => void;
}) {
  const { toast } = useToast();
  const { data: locations, isError: locationsFailed } = useSessionLocations(organizationId);
  const organizationZone = useSessionWeek(organizationId, undefined).data?.timeZone;
  const create = useCreateSessions(organizationId);
  const update = useUpdateSession();
  const [error, setError] = useState<string | null>(null);
  // What the form was filled from. A refetch can bring a newer session, and saving with its updatedAt would overwrite
  // changes this form never showed.
  const [loadedUpdatedAt] = useState(session?.updatedAt ?? "");
  const pending = create.isPending || update.isPending;
  const form = useForm<FormInput, unknown, SessionFormInput>({
    resolver: zodResolver(sessionFormSchema),
    defaultValues: session
      ? {
          name: session.name, focus: session.focus, ageGroup: session.ageGroup, locationId: session.location.id, sessionDate: session.sessionDate,
          startTime: session.startTime, endTime: session.endTime, spots: session.spots, bookingMode: session.bookingMode, hidden: session.hidden, weeks: 1,
        }
      // No default for youth or adult: a wrong one would put children and adults together
      : { name: "", focus: "", locationId: "", sessionDate: "", startTime: "", endTime: "", bookingMode: "open", hidden: false, weeks: 1 },
  });
  const { control } = form;
  const [bookingMode, weeks] = form.watch(["bookingMode", "weeks"]);
  const draft = !session || session.status === "draft";
  const groupFixed = !!session && (session.everBooked || !!session.programId);
  const copies = !session && weeks > 1 ? ` ${weeks} sessions` : "";
  // A retired location is not in the list, but stays on its sessions
  const options = [...(session?.location.retired ? [session.location] : []), ...(locations ?? [])];

  const submit = (publish: boolean) => form.handleSubmit(async ({ weeks: count, ...values }) => {
    setError(null);
    try {
      const saved = session
        ? await update.mutateAsync({ ...values, id: session.id, updatedAt: loadedUpdatedAt, publish })
        : (await create.mutateAsync({ ...values, weeks: count, publish }))[0];
      toast({ title: publish ? `Published${copies}` : draft ? "Draft saved" : "Session saved" });
      onSaved(saved);
    } catch (err) {
      setError((err as Error).message);
    }
  });

  return (
    <Form {...form}>
      <form onSubmit={submit(false)} noValidate>
        <fieldset disabled={pending} className="min-w-0 space-y-6">
          <InputField control={control} name="name" label="Name" maxLength={SESSION_NAME_MAX} description="Names and focus lines can be public. Leave out school and team names." />
          <InputField control={control} name="focus" label="Focus and who it suits (optional)" maxLength={SESSION_FOCUS_MAX} />
          <RadioField
            control={control} name="ageGroup" label="Youth or adult"
            options={[{ value: "youth", label: "Youth (under 18)", disabled: groupFixed }, { value: "adult", label: "Adult (18 and over)", disabled: groupFixed }]}
            description={groupFixed && (session.programId ? "The program sets this." : "This cannot change, because an athlete was booked.")}
          />

          <div className="space-y-2">
            <FormField control={control} name="locationId" render={({ field }) => (
              <FormItem>
                <FormLabel>Location</FormLabel>
                {/* Radix sends "" when the chosen option is not in the list yet */}
                <Select value={field.value} onValueChange={(value) => value && field.onChange(value)} disabled={pending}>
                  <FormControl>
                    <SelectTrigger ref={field.ref} onBlur={field.onBlur}><SelectValue placeholder="Select a location" /></SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {options.map((l) => <SelectItem key={l.id} value={l.id}>{l.publicArea}, {l.address}{l.retired && " (retired)"}</SelectItem>)}
                  </SelectContent>
                </Select>
                {locations?.length === 0 && !session && <FormDescription>There are no locations yet. Add the first one.</FormDescription>}
                {locationsFailed && <p role="alert" className="text-sm text-destructive">The locations could not be loaded. Reload the page.</p>}
                <FormMessage />
              </FormItem>
            )} />
            <LocationsDialog organizationId={organizationId} onAdded={(location) => form.setValue("locationId", location.id, { shouldDirty: true, shouldValidate: true })} />
          </div>

          <InputField control={control} name="sessionDate" label="Date" type="date" />
          <div className="grid grid-cols-2 gap-4">
            <InputField control={control} name="startTime" label="Start time" type="time" />
            <InputField control={control} name="endTime" label="End time" type="time" />
          </div>
          {session && organizationZone && organizationZone !== session.timeZone ? (
            <Alert>
              <AlertDescription>
                These times are in {zoneName(session.timeZone)}, but your organization now uses {zoneName(organizationZone)}. If you change the date or a time,
                all of them are read as {zoneName(organizationZone)}: check the start and the end time.
              </AlertDescription>
            </Alert>
          ) : (session?.timeZone ?? organizationZone) && (
            <p className="text-sm text-muted-foreground">Times are in {zoneName(session?.timeZone ?? organizationZone!)}.</p>
          )}
          <InputField control={control} name="spots" label="Spots" type="number" min={1} max={SESSION_SPOTS_MAX} description={session && session.bookedCount > 0 ? `${session.bookedCount} booked. Fewer spots removes no one.` : undefined} />
          {!session && (
            <InputField control={control} name="weeks" label="Number of weeks" type="number" min={1} max={SESSION_WEEKS_MAX} description="Makes one session a week on the same day. Each one is separate: you edit or cancel them one at a time." />
          )}

          <RadioField
            control={control} name="bookingMode" label="Who books"
            options={[
              { value: "open", label: "Open: cleared athletes book themselves", disabled: !!session?.programId },
              { value: "coach_assigned", label: "Coach-assigned: only coaches add athletes" },
            ]}
            onChange={(value) => { if (value === "open") form.setValue("hidden", false); }}
          />
          {bookingMode === "coach_assigned" && (
            <FormField control={control} name="hidden" render={({ field }) => (
              <FormItem className="flex flex-row items-center justify-between gap-4 rounded-lg border p-4">
                <div className="grid gap-y-0.5">
                  <FormLabel>Hide from the public page</FormLabel>
                  <FormDescription>Only coaches and its athletes see it.</FormDescription>
                </div>
                <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl>
              </FormItem>
            )} />
          )}

          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}

          <div className="flex flex-col gap-2 sm:flex-row">
            {draft && <Button type="button" onClick={submit(true)}>Publish{copies}</Button>}
            <Button type="submit" variant={draft ? "outline" : "default"}>{draft ? "Save as draft" : "Save changes"}</Button>
          </div>
        </fieldset>
      </form>
    </Form>
  );
}
