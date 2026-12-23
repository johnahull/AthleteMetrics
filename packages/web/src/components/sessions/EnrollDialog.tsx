import { useState } from "react";
import { Link } from "wouter";
import { addDays, sessionDateSchema } from "@shared/training-sessions";
import type { EnrollmentCreateInput, EnrollmentPlan, PlannedDate, PlannedDateStatus, ProgramDetail } from "@shared/training-programs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { clock, day, weekday } from "@/lib/session-format";
import { useEnroll, usePreviewEnrollment } from "@/lib/training-programs-api";
import { WARNING } from "./AddAthleteDialog";
import { AthleteList, type ChosenAthlete } from "./AthleteList";

const SKIPPED: Partial<Record<PlannedDateStatus, string>> = { past: "past", cancelled: "cancelled", moved: "moved to", wrong_age_group: "other age group on that date" };
const when = (d: PlannedDate) => `${day(d.sessionDate, "EEE, MMM d")}, ${clock(d.startTime)}`;

type Refusal = Pick<ApiError, "message"> & { code?: string };
const refusalOf = (error: Error): Refusal => ({ message: error.message, code: (error as ApiError).details?.code });

function DateList({ title, dates, note }: { title: string; dates: PlannedDate[]; note?: (d: PlannedDate) => string | undefined }) {
  if (dates.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1 text-sm font-semibold">{title} ({dates.length})</h3>
      <ul className="space-y-1 text-sm">
        {dates.map((d) => <li key={d.key}>{when(d)}{note?.(d) && <span className="text-muted-foreground">: {note(d)}</span>}</li>)}
      </ul>
    </section>
  );
}

function EnrollSteps({ program, onDone }: { program: ProgramDetail; onDone: () => void }) {
  const { toast } = useToast();
  const preview = usePreviewEnrollment(program.id);
  const enroll = useEnroll(program.id);
  const [athlete, setAthlete] = useState<ChosenAthlete | null>(null);
  const [startDate, setStartDate] = useState("");
  const [timeIds, setTimeIds] = useState<string[]>(program.weeklyTimes.length === 1 ? [program.weeklyTimes[0].id] : []);
  const [plan, setPlan] = useState<EnrollmentPlan | null>(null);
  const [answers, setAnswers] = useState<EnrollmentCreateInput["fullDates"]>({});
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  if (!athlete) return <AthleteList organizationId={program.organizationId} onChoose={setAthlete} />;

  const input = { athleteId: athlete.athleteId, startDate, weeklyTimeIds: timeIds };
  const show = (next: EnrollmentPlan | null) => { setPlan(next); setAnswers({}); };
  const check = () => {
    setRefusal(null);
    preview.mutate(input, { onSuccess: show, onError: (error) => setRefusal(refusalOf(error)) });
  };
  const save = () => {
    setRefusal(null);
    enroll.mutate({ ...input, planId: plan!.planId, fullDates: answers }, {
      onSuccess: () => { toast({ title: `${athlete.name} enrolled` }); onDone(); },
      onError: (error) => {
        const changed = (error as ApiError).details?.plan as EnrollmentPlan | undefined;
        setRefusal(refusalOf(error));
        if (changed) show(changed);
      },
    });
  };
  const alert = refusal && (
    <Alert variant="destructive">
      <AlertDescription>
        <p>{refusal.message}</p>
        {refusal.code === "needs_age_group" && <Link href={`/athletes/${athlete.athleteId}`} className="inline-flex min-h-11 items-center underline underline-offset-4">Open profile</Link>}
      </AlertDescription>
    </Alert>
  );

  if (!plan) {
    return (
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); check(); }}>
        <div className="flex items-center justify-between gap-2">
          <p className="min-w-0 break-words font-medium">{athlete.name}</p>
          <Button type="button" variant="ghost" className="h-11" onClick={() => { setAthlete(null); setRefusal(null); }}>Change athlete</Button>
        </div>
        <div className="space-y-2">
          <Label htmlFor="enroll-start">Start date</Label>
          <Input id="enroll-start" type="date" className="h-11" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">Weekly times</legend>
          {program.weeklyTimes.map((t) => (
            <label key={t.id} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm">
              <Checkbox checked={timeIds.includes(t.id)} onCheckedChange={(on) => setTimeIds((ids) => (on ? [...ids, t.id] : ids.filter((id) => id !== t.id)))} />
              {weekday(t.dayOfWeek)}, {clock(t.startTime)} – {clock(t.endTime)}, {t.location.publicArea}
            </label>
          ))}
        </fieldset>
        {alert}
        <div className="flex justify-end">
          <Button type="submit" className="h-11" disabled={preview.isPending || timeIds.length === 0 || !sessionDateSchema.safeParse(startDate).success}>Check dates</Button>
        </div>
      </form>
    );
  }

  const full = plan.dates.filter((d) => d.status === "full");
  const warnings = [...plan.warnings.map((w) => WARNING[w]), ...plan.otherPrograms.map((name) => `The athlete is also in ${name} during these weeks.`)];
  return (
    <div className="space-y-4">
      <p><span className="font-medium">{athlete.name}</span>, {day(startDate, "MMM d")} to {day(addDays(plan.endDate, -1), "MMM d, yyyy")}</p>
      {alert}
      {warnings.length > 0 && <Alert><AlertDescription>{warnings.map((w) => <p key={w}>{w}</p>)}</AlertDescription></Alert>}
      {full.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Full dates ({full.length}): choose what to do with each</h3>
          {full.map((d) => (
            <div key={d.key} className="space-y-2 rounded-lg border p-3">
              <p id={`full-${d.key}`} className="text-sm font-medium">{when(d)}</p>
              <RadioGroup value={answers[d.key] ?? ""} onValueChange={(value) => setAnswers((all) => ({ ...all, [d.key]: value }))} aria-labelledby={`full-${d.key}`}>
                {[
                  { value: "add", label: "Add past the limit" }, { value: "skip", label: "Skip this date" },
                  ...d.alternatives.map((a) => ({ value: a.weeklyTimeId, label: `Use ${when(a)}` })),
                ].map((option) => (
                  <label key={option.value} className="flex min-h-11 items-center gap-3 text-sm"><RadioGroupItem value={option.value} />{option.label}</label>
                ))}
              </RadioGroup>
            </div>
          ))}
        </section>
      )}
      <DateList title="Dates to book" dates={plan.dates.filter((d) => d.status === "book" || d.status === "already_booked")} note={(d) => (d.status === "already_booked" ? "already booked" : undefined)} />
      <DateList title="Skipped, not made up" dates={plan.dates.filter((d) => SKIPPED[d.status])} note={(d) => (d.movedTo ? `${SKIPPED.moved} ${day(d.movedTo, "EEE, MMM d")}` : SKIPPED[d.status])} />
      <p className="text-sm text-muted-foreground">
        {plan.missingWaiver && "No waiver is on file. "}The family gets one email with the dates, if their address is verified.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" className="h-11" onClick={() => { show(null); setRefusal(null); }}>Back</Button>
        <Button className="h-11" disabled={enroll.isPending || full.some((d) => !answers[d.key])} onClick={save}>{warnings.length > 0 ? "Enroll anyway" : "Enroll"}</Button>
      </div>
    </div>
  );
}

/** Adds one athlete to a program: athlete, start date and weekly times, then the dates to confirm (G2-G5) */
export function EnrollDialog({ program }: { program: ProgramDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button className="h-11">Add athlete</Button></DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add athlete to {program.name}</DialogTitle>
          <DialogDescription>{program.weeks} {program.weeks === 1 ? "week" : "weeks"} from the start date. Nothing is saved until you confirm the dates.</DialogDescription>
        </DialogHeader>
        <EnrollSteps program={program} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
