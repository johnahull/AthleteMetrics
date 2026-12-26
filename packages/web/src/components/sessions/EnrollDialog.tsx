import { useState } from "react";
import { Link } from "wouter";
import { todayIn } from "@shared/session-athletes";
import { addDays, sessionDateSchema } from "@shared/training-sessions";
import type { EnrollmentCreateInput, EnrollmentPlan, EnrollmentView, PlannedDate, PlannedDateStatus, ProgramDetail, TimesPlan } from "@shared/training-programs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { clock, day } from "@/lib/session-format";
import { useChangeTimes, useEnroll, usePreviewEnrollment, usePreviewTimes } from "@/lib/training-programs-api";
import { WARNING } from "./AddAthleteDialog";
import { AthleteList, type ChosenAthlete } from "./AthleteList";
import { comingTimes, timeText } from "./program-parts";

const SKIPPED: Partial<Record<PlannedDateStatus, string>> = {
  past: "past", cancelled: "cancelled", moved: "moved to",
  cancelled_by_family: "cancelled by the family", removed_by_coach: "removed by a coach",
};
type ListedDate = Omit<PlannedDate, "status">;
const OTHER_LEVEL = "other level";
const when = (d: ListedDate) => `${day(d.sessionDate, "EEE, MMM d")}, ${clock(d.startTime)}`;

type Refusal = Pick<ApiError, "message"> & { code?: string };
const refusalOf = (error: Error): Refusal => ({ message: error.message, code: (error as ApiError).details?.code });

function DateList<T extends ListedDate>({ title, dates, note }: { title: string; dates: T[]; note?: (d: T) => string | false | undefined }) {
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

/** Without enrollment: athlete, start date and weekly times. With one: other weekly times for that athlete from a chosen day (G8). */
function EnrollSteps({ program, enrollment, onDone }: { program: ProgramDetail; enrollment?: EnrollmentView; onDone: () => void }) {
  const { toast } = useToast();
  const previewNew = usePreviewEnrollment(program.id);
  const enroll = useEnroll(program.id);
  const previewTimes = usePreviewTimes(program.id, enrollment?.id ?? "");
  const changeTimes = useChangeTimes(program.id, enrollment?.id ?? "");
  // A time and the one that replaces it are one choice (G14)
  const coming = comingTimes(program);
  const choices = coming.filter((t, i) => coming.findIndex((o) => o.groupId === t.groupId) === i).map((t) => ({ id: t.id, all: coming.filter((o) => o.groupId === t.groupId) }));
  const [athlete, setAthlete] = useState<ChosenAthlete | null>(enrollment ?? null);
  const [startDate, setStartDate] = useState(enrollment ? todayIn(program.timeZone) : "");
  const [timeIds, setTimeIds] = useState<string[]>(() => (enrollment
    ? choices.filter((c) => c.all.some((t) => enrollment.weeklyTimes.some((w) => w.id === t.id && !w.until))) : choices.length === 1 ? choices : []).map((c) => c.id));
  const [plan, setPlan] = useState<EnrollmentPlan | TimesPlan | null>(null);
  const [answers, setAnswers] = useState<EnrollmentCreateInput["fullDates"]>({});
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  if (!athlete) return <AthleteList organizationId={program.organizationId} onChoose={setAthlete} />;

  const input = { athleteId: athlete.athleteId, startDate, weeklyTimeIds: timeIds };
  const show = (next: EnrollmentPlan | null) => { setPlan(next); setAnswers({}); };
  const check = () => {
    setRefusal(null);
    const done = { onSuccess: (next: EnrollmentPlan) => show(next), onError: (error: Error) => setRefusal(refusalOf(error)) };
    if (enrollment) previewTimes.mutate({ fromDate: startDate, weeklyTimeIds: timeIds }, done);
    else previewNew.mutate(input, done);
  };
  const save = () => {
    setRefusal(null);
    const confirmed = { planId: plan!.planId, fullDates: answers };
    const done = {
      onSuccess: () => { toast({ title: enrollment ? `New weekly times for ${athlete.name}` : `${athlete.name} enrolled` }); onDone(); },
      onError: (error: Error) => {
        const changed = (error as ApiError).details?.plan as EnrollmentPlan | undefined;
        setRefusal(refusalOf(error));
        if (changed) show(changed);
      },
    };
    if (enrollment) changeTimes.mutate({ fromDate: startDate, weeklyTimeIds: timeIds, ...confirmed }, done);
    else enroll.mutate({ ...input, ...confirmed }, done);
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
          {!enrollment && <Button type="button" variant="ghost" className="h-11" onClick={() => { setAthlete(null); setRefusal(null); }}>Change athlete</Button>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="enroll-start">{enrollment ? "First day of the change" : "Start date"}</Label>
          <Input id="enroll-start" type="date" className="h-11" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">Weekly times</legend>
          {choices.map(({ id, all }) => (
            <label key={id} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm">
              <Checkbox checked={timeIds.includes(id)} onCheckedChange={(on) => setTimeIds((ids) => (on ? [...ids, id] : ids.filter((o) => o !== id)))} />
              <span>{all.map((t) => `${timeText(t, program.timeZone)}, ${t.location.publicArea}`).join("; then ")}</span>
            </label>
          ))}
        </fieldset>
        {alert}
        <div className="flex justify-end">
          <Button type="submit" className="h-11" disabled={previewNew.isPending || previewTimes.isPending || timeIds.length === 0 || !sessionDateSchema.safeParse(startDate).success}>Check dates</Button>
        </div>
      </form>
    );
  }

  const full = plan.dates.filter((d) => d.status === "full");
  const otherLevel = plan.dates.some((d) => d.wrongLevel || d.alternatives.some((a) => a.wrongLevel));
  const warnings = [...(otherLevel ? [`The athlete fits none of the levels of this program on the dates marked "${OTHER_LEVEL}".`] : []), ...plan.warnings.map((w) => WARNING[w]), ...plan.otherPrograms.map((name) => `The athlete is also in ${name} during these weeks.`)];
  return (
    <div className="space-y-4">
      <p><span className="font-medium">{athlete.name}</span>, {day(enrollment && enrollment.startDate > startDate ? enrollment.startDate : startDate, "MMM d")} to {day(addDays(plan.endDate, -1), "MMM d, yyyy")}</p>
      {alert}
      {warnings.length > 0 && <Alert><AlertDescription>{warnings.map((w) => <p key={w}>{w}</p>)}</AlertDescription></Alert>}
      {full.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Full dates ({full.length}): choose what to do with each</h3>
          {full.map((d) => (
            <div key={d.key} className="space-y-2 rounded-lg border p-3">
              <p id={`full-${d.key}`} className="text-sm font-medium">{when(d)}{d.wrongLevel && `: ${OTHER_LEVEL}`}</p>
              <RadioGroup value={answers[d.key] ?? ""} onValueChange={(value) => setAnswers((all) => ({ ...all, [d.key]: value }))} aria-labelledby={`full-${d.key}`}>
                {[
                  { value: "add", label: "Add past the limit" }, { value: "skip", label: "Skip this date" },
                  ...d.alternatives.map((a) => ({ value: a.weeklyTimeId, label: `Use ${when(a)}${a.wrongLevel ? `: ${OTHER_LEVEL}` : ""}` })),
                ].map((option) => (
                  <label key={option.value} className="flex min-h-11 items-center gap-3 text-sm"><RadioGroupItem value={option.value} />{option.label}</label>
                ))}
              </RadioGroup>
            </div>
          ))}
        </section>
      )}
      <DateList title={enrollment ? "Dates from then" : "Dates to book"} dates={plan.dates.filter((d) => d.status === "book" || d.status === "already_booked")} note={(d) => (d.status === "already_booked" ? (enrollment ? "stays" : "already booked") : d.wrongLevel && OTHER_LEVEL)} />
      {"removed" in plan && <DateList title="No longer booked" dates={plan.removed} />}
      <DateList title="Skipped, not made up" dates={plan.dates.filter((d) => SKIPPED[d.status])} note={(d) => (d.movedTo ? `${SKIPPED.moved} ${day(d.movedTo, "EEE, MMM d")}` : SKIPPED[d.status])} />
      <p className="text-sm text-muted-foreground">
        {plan.missingWaiver && "No waiver is on file. "}The family gets one email with the {enrollment && "new "}dates, if their address is verified.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" className="h-11" onClick={() => { show(null); setRefusal(null); }}>Back</Button>
        <Button className="h-11" disabled={enroll.isPending || changeTimes.isPending || full.some((d) => !answers[d.key])} onClick={save}>{`${enrollment ? "Save new times" : "Enroll"}${warnings.length > 0 ? " anyway" : ""}`}</Button>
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

/** Other weekly times for one enrolled athlete (G8) */
export function ChangeTimesDialog({ program, enrollment, onClose }: { program: ProgramDetail; enrollment: EnrollmentView; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Change weekly times</DialogTitle>
          <DialogDescription>Past dates, make-up dates and the last day stay the same. Nothing is saved until you confirm the dates.</DialogDescription>
        </DialogHeader>
        <EnrollSteps program={program} enrollment={enrollment} onDone={onClose} />
      </DialogContent>
    </Dialog>
  );
}
