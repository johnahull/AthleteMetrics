import { Link, useLocation, useParams } from "wouter";
import { ArrowLeft } from "lucide-react";
import { addDays } from "@shared/training-sessions";
import type { EnrollmentView, ProgramDetail } from "@shared/training-programs";
import { EnrollDialog } from "@/components/sessions/EnrollDialog";
import { ProgramBadges, WeeklyTimes } from "@/components/sessions/program-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { clock, day, weekday, zoneName } from "@/lib/session-format";
import { useDeleteProgram, useProgram, useRetireProgram } from "@/lib/training-programs-api";

const END_REASON: Record<NonNullable<EnrollmentView["endReason"]>, string> = {
  removed_by_coach: "removed by a coach", left_organization: "left the organization", consent_revoked: "no parental consent",
};

function EnrollmentRow({ enrollment: e, program }: { enrollment: EnrollmentView; program: ProgramDetail }) {
  const date = (d: string) => day(d, "MMM d, yyyy");
  const times = program.weeklyTimes.filter((t) => e.weeklyTimeIds.includes(t.id));
  const early = e.endedOn && e.endReason && (e.endedOn > e.startDate ? `Stopped ${date(e.endedOn)}` : "Stopped before the start");
  return (
    <li className="space-y-1 rounded-lg border bg-white p-4">
      <p className="break-words font-medium"><Link href={`/athletes/${e.athleteId}`} className="underline underline-offset-4">{e.name}</Link></p>
      <p className="text-sm">{date(e.startDate)} – {date(addDays(e.endDate, -1))}</p>
      <p className="break-words text-sm text-muted-foreground">{times.map((t) => `${weekday(t.dayOfWeek)} ${clock(t.startTime)}`).join(", ")}</p>
      {early && <p className="text-sm text-muted-foreground">{early}: {END_REASON[e.endReason!]}</p>}
    </li>
  );
}

function Program({ program: p }: { program: ProgramDetail }) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const retire = useRetireProgram();
  const remove = useDeleteProgram();
  const { confirm, ConfirmationComponent } = useConfirmation();
  const failed = (title: string) => (error: Error) => toast({ title, description: error.message, variant: "destructive" });
  const [current, past] = [p.enrollments.filter((e) => e.current), p.enrollments.filter((e) => !e.current)];

  const askRetire = () => confirm({
    title: `Retire ${p.name}?`, description: "It takes no new athletes. Enrolled athletes keep their dates. This cannot be undone.", confirmText: "Retire program", cancelText: "Keep program",
    onConfirm: () => retire.mutate(p.id, { onSuccess: () => toast({ title: "Program retired" }), onError: failed("Program not retired") }),
  });
  const askDelete = () => confirm({
    title: `Delete ${p.name}?`, description: "No athlete was ever enrolled in it. This cannot be undone.", confirmText: "Delete program", cancelText: "Keep program",
    onConfirm: () => remove.mutate(p.id, { onSuccess: () => { toast({ title: "Program deleted" }); navigate("/programs"); }, onError: failed("Program not deleted") }),
  });

  return (
    <>
      <div className="mb-4 mt-2 space-y-2">
        <h1 className="break-words text-2xl font-semibold text-gray-900">{p.name}</h1>
        <p>{p.weeks} {p.weeks === 1 ? "week" : "weeks"} from each athlete's start date</p>
        <WeeklyTimes program={p} />
        <p className="text-sm text-muted-foreground">Times are in {zoneName(p.timeZone)}.</p>
        <ProgramBadges program={p} />
      </div>
      {p.status === "draft" && <p className="mb-3 text-sm text-muted-foreground">This is a draft. Edit and publish it before you add athletes.</p>}
      <div className="mb-6 flex flex-wrap gap-2">
        {p.status === "published" && <EnrollDialog program={p} />}
        <Button asChild variant="outline" className="h-11"><Link href={`/programs/${p.id}/edit`}>Edit</Link></Button>
        {p.everEnrolled ? p.status === "published" && <Button variant="outline" className="h-11" disabled={retire.isPending} onClick={askRetire}>Retire</Button>
          : <Button variant="outline" className="h-11" disabled={remove.isPending} onClick={askDelete}>Delete</Button>}
      </div>
      <section className="mb-6">
        <h2 className="mb-2 text-base font-semibold">Enrolled ({current.length})</h2>
        {current.length === 0 ? <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No athletes are enrolled.</p>
          : <ul className="space-y-2">{current.map((e) => <EnrollmentRow key={e.id} enrollment={e} program={p} />)}</ul>}
      </section>
      {past.length > 0 && (
        <section>
          <h2 className="mb-2 text-base font-semibold">Finished or stopped ({past.length})</h2>
          <ul className="space-y-2">{past.map((e) => <EnrollmentRow key={e.id} enrollment={e} program={p} />)}</ul>
        </section>
      )}
      {ConfirmationComponent}
    </>
  );
}

/** One program and who is in it (AM-FEAT-038, G11). The API decides who may see it. */
export default function ProgramPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useProgram(id);
  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <Link href="/programs" className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to programs
      </Link>
      {data && error && <Alert variant="destructive" className="my-2"><AlertDescription>The latest changes could not be loaded. This page may be out of date.</AlertDescription></Alert>}
      {data ? <Program program={data} />
        : error ? (
          <Alert variant="destructive" className="mt-2">
            <AlertDescription>{(error as ApiError).status === 404 ? "This program was not found." : "This program could not be loaded. Reload the page to try again."}</AlertDescription>
          </Alert>
        ) : <p role="status" className="text-muted-foreground">Loading program...</p>}
    </div>
  );
}
