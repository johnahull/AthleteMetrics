import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import {
  SESSION_FOCUS_MAX, SESSION_NAME_MAX, SESSION_SPOTS_MAX, SESSION_WEEKS_MAX, sessionFormSchema, type CoachSessionView, type SessionFormInput,
} from "@shared/training-sessions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel } from "@/components/ui/form";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { zoneName } from "@/lib/session-format";
import { useCreateSessions, useSessionLocations, useSessionWeek, useUpdateSession } from "@/lib/training-sessions-api";
import { InputField, LocationField, RadioField } from "./form-fields";
import { LocationsDialog } from "./LocationsDialog";

type FormInput = z.input<typeof sessionFormSchema>;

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
            <LocationField
              control={control} name="locationId" options={options} disabled={pending} failed={locationsFailed}
              description={locations?.length === 0 && !session && "There are no locations yet. Add the first one."}
            />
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
              { value: "request", label: "By request: new families ask for an evaluation on the public page", disabled: !!session?.programId },
            ]}
            description={bookingMode === "request" && "An evaluation usually needs 65 minutes and 1 spot."}
            onChange={(value) => { if (value !== "coach_assigned") form.setValue("hidden", false); }}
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
