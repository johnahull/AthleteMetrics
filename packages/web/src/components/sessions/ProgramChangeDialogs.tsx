import { useState } from "react";
import { useForm, type FieldValues, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { todayIn } from "@shared/session-athletes";
import { addDays, mondayOf, sessionDateSchema, type SessionLocationView } from "@shared/training-sessions";
import {
  makeupFormSchema, weeklyTimeChangeFormSchema, type EnrollmentView, type MakeupPlan, type ProgramDetail, type WeeklyTimeChangePlan, type WeeklyTimeView,
} from "@shared/training-programs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { clock, day } from "@/lib/session-format";
import { useConfirmedChange, useRemoveFromProgram } from "@/lib/training-programs-api";
import { useSessionLocations } from "@/lib/training-sessions-api";
import { WARNING } from "./AddAthleteDialog";
import { DayField, InputField, PlaceFields } from "./form-fields";
import { timeText } from "./program-parts";

/** Changes to a program with athletes in it (AM-FEAT-038, G9, G10, G14). Each is mounted while it is open. */

const long = (date: string) => day(date, "EEE, MMM d");
const EMAIL = "Families get one email, if their address is verified.";

function ChangeDialog({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

const Refusal = ({ message }: { message: string | null | undefined }) => (message ? <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert> : null);

/** The locations to choose from; the one in use stays possible after it was retired */
function useLocationOptions(organizationId: string, used: SessionLocationView) {
  const { data, isError } = useSessionLocations(organizationId);
  return { options: data?.some((l) => l.id === used.id) ? data : [used, ...(data ?? [])], failed: isError };
}

function FormSteps<T extends FieldValues>({ form, onSubmit, isPending, children }: { form: UseFormReturn<T, unknown, any>; onSubmit: () => void; isPending: boolean; children: React.ReactNode }) {
  return (
    <Form {...form}>
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        {children}
        <div className="flex justify-end"><Button type="submit" className="h-11" disabled={isPending}>Check</Button></div>
      </form>
    </Form>
  );
}

/** G10 */
export function RemoveFromProgramDialog({ program, enrollment: e, onClose }: { program: ProgramDetail; enrollment: EnrollmentView; onClose: () => void }) {
  const { toast } = useToast();
  const remove = useRemoveFromProgram(program.id, e.id);
  const [fromDate, setFromDate] = useState([todayIn(program.timeZone), e.startDate].sort()[1]);
  return (
    <ChangeDialog title={`Remove ${e.name} from ${program.name}?`} description="Their program dates from this day are removed, make-up dates too. Past dates and other sessions stay. It does not count as an absence." onClose={onClose}>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        remove.mutate(fromDate, { onSuccess: () => { toast({ title: `${e.name} removed from the program` }); onClose(); } });
      }}>
        <div className="space-y-2">
          <Label htmlFor="remove-from">First day without the athlete</Label>
          <Input id="remove-from" type="date" className="h-11" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
        </div>
        <Refusal message={remove.error?.message} />
        <p className="text-sm text-muted-foreground">{EMAIL}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" className="h-11" onClick={onClose}>Keep athlete</Button>
          <Button type="submit" variant="destructive" className="h-11" disabled={remove.isPending || !sessionDateSchema.safeParse(fromDate).success}>Remove athlete</Button>
        </div>
      </form>
    </ChangeDialog>
  );
}

/** G9 */
export function MakeupDialog({ program, cancelled: c, onClose }: { program: ProgramDetail; cancelled: ProgramDetail["cancelledDates"][number]; onClose: () => void }) {
  const { toast } = useToast();
  const locations = useLocationOptions(program.organizationId, c.location);
  const change = useConfirmedChange<z.output<typeof makeupFormSchema> & { sessionId: string }, MakeupPlan>(`/programs/${program.id}/make-ups`);
  const form = useForm<z.input<typeof makeupFormSchema>, unknown, z.output<typeof makeupFormSchema>>({
    resolver: zodResolver(makeupFormSchema),
    defaultValues: { sessionDate: "", startTime: c.startTime, endTime: c.endTime, locationId: c.location.id, spots: c.spots },
  });
  const { plan } = change;
  const { sessionDate, startTime, spots } = form.getValues();
  return (
    <ChangeDialog title={`Make-up date for ${long(c.sessionDate)}`} description="Athletes who were booked on the cancelled date and are still in the program are placed on it, also after their last day." onClose={onClose}>
      {!plan ? (
        <FormSteps form={form} isPending={change.isPending} onSubmit={form.handleSubmit((values) => change.check({ ...values, sessionId: c.sessionId }))}>
          <InputField control={form.control} name="sessionDate" label="Date" type="date" />
          <PlaceFields control={form.control} {...locations} disabled={change.isPending} />
          <Refusal message={change.error} />
        </FormSteps>
      ) : (
        <div className="space-y-4">
          <p className="font-medium">{long(sessionDate)}, {clock(startTime)}</p>
          <Refusal message={change.error} />
          {plan.placed.length > spots && <Alert><AlertDescription>There are more athletes than spots.</AlertDescription></Alert>}
          <NameList title="Placed on it" rows={plan.placed.map((a) => ({ name: a.name, note: a.warnings.filter((w) => w !== "over_capacity").map((w) => WARNING[w]).join(" ") }))} />
          <NameList title="Not placed" rows={plan.notPlaced.map((a) => ({ name: a.name, note: a.reason }))} />
          <p className="text-sm text-muted-foreground">{plan.placed.length === 0 ? "Nobody is placed on it. You can add athletes on its roster." : EMAIL}</p>
          <Confirm change={change} label="Add make-up date" onSaved={() => { toast({ title: "Make-up date added" }); onClose(); }} />
        </div>
      )}
    </ChangeDialog>
  );
}

function NameList({ title, rows }: { title: string; rows: Array<{ name: string; note: string }> }) {
  if (rows.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1 text-sm font-semibold">{title} ({rows.length})</h3>
      <ul className="space-y-1 text-sm">{rows.map((r) => <li key={`${r.name} ${r.note}`} className="break-words">{r.name}{r.note && <span className="text-muted-foreground">: {r.note}</span>}</li>)}</ul>
    </section>
  );
}

function Confirm({ change, label, destructive, onSaved }: { change: { isPending: boolean; back: () => void; save: (onSaved: () => void) => void }; label: string; destructive?: boolean; onSaved: () => void }) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" className="h-11" disabled={change.isPending} onClick={change.back}>Back</Button>
      <Button variant={destructive ? "destructive" : "default"} className="h-11" disabled={change.isPending} onClick={() => change.save(onSaved)}>{label}</Button>
    </div>
  );
}

/** G14: another time from a chosen week, or none (ends) */
export function WeeklyTimeDialog({ program, time: t, ends, onClose }: { program: ProgramDetail; time: WeeklyTimeView; ends: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const locations = useLocationOptions(program.organizationId, t.location);
  const change = useConfirmedChange<{ fromWeek: string; weeklyTime: object | null }, WeeklyTimeChangePlan>(`/programs/${program.id}/weekly-times/${t.id}`);
  // Next Monday: this week's date may be over
  const form = useForm<z.input<typeof weeklyTimeChangeFormSchema>, unknown, z.output<typeof weeklyTimeChangeFormSchema>>({
    resolver: zodResolver(weeklyTimeChangeFormSchema),
    defaultValues: { fromWeek: addDays(mondayOf(todayIn(program.timeZone)), 7), dayOfWeek: t.dayOfWeek, startTime: t.startTime, endTime: t.endTime, locationId: t.location.id, spots: t.spots },
  });
  const { plan } = change;
  const week = plan && mondayOf(form.getValues("fromWeek"));
  return (
    <ChangeDialog
      title={ends ? "End weekly time" : "Change weekly time"}
      description={`${timeText(t, program.timeZone)}. ${ends ? "Its dates from the chosen week are cancelled." : "Enrolled athletes move with it. Dates a family cancelled or a coach removed stay that way."}`}
      onClose={onClose}
    >
      {!plan ? (
        <FormSteps form={form} isPending={change.isPending} onSubmit={form.handleSubmit(({ fromWeek, ...weeklyTime }) => change.check({ fromWeek, weeklyTime: ends ? null : weeklyTime }))}>
          <InputField control={form.control} name="fromWeek" label="From the week of" type="date" description="Any day in that week. A week runs from Monday to Sunday." />
          {!ends && (
            <>
              <DayField control={form.control} name="dayOfWeek" disabled={change.isPending} />
              <PlaceFields control={form.control} {...locations} disabled={change.isPending} />
            </>
          )}
          <Refusal message={change.error} />
        </FormSteps>
      ) : (
        <div className="space-y-4">
          <p className="font-medium">From the week of {day(week!, "MMM d, yyyy")}</p>
          <Refusal message={change.error} />
          {plan.dates.length > 0 ? (
            <section>
              <h3 className="mb-1 text-sm font-semibold">{ends ? "Dates to cancel" : "Dates that change"} ({plan.dates.length})</h3>
              <ul className="space-y-1 text-sm">{plan.dates.map((d) => <li key={d.from}>{long(d.from)}{d.to && d.to !== d.from && ` moves to ${long(d.to)}`}</li>)}</ul>
            </section>
          ) : <p className="text-sm">No date exists yet from that week on.</p>}
          {plan.stays.length > 0 && (
            <section>
              <h3 className="mb-1 text-sm font-semibold">Not changed: moved by a coach before ({plan.stays.length})</h3>
              <ul className="space-y-1 text-sm">{plan.stays.map((d) => <li key={d}>{long(d)}</li>)}</ul>
            </section>
          )}
          <NameList title="No longer booked: other age group on the new date" rows={plan.notMoved.map((a) => ({ name: a.name, note: long(a.sessionDate) }))} />
          <p className="text-sm text-muted-foreground">{plan.athletes} {plan.athletes === 1 ? "athlete is" : "athletes are"} booked on these dates.{plan.athletes > 0 && ` ${EMAIL}`} This cannot be undone.</p>
          <Confirm change={change} label={ends ? "End weekly time" : "Change weekly time"} destructive={ends} onSaved={() => { toast({ title: ends ? "Weekly time ended" : "Weekly time changed" }); onClose(); }} />
        </div>
      )}
    </ChangeDialog>
  );
}
