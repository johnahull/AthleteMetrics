import { useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { ArrowLeft, Check, X } from "lucide-react";
import type { RosterAthlete, RosterFlag, SessionRoster } from "@shared/session-bookings";
import { AddAthleteDialog } from "@/components/sessions/AddAthleteDialog";
import { AthleteCardDialog } from "@/components/sessions/AthleteCardDialog";
import { InviteFamilyDialog } from "@/components/sessions/InviteFamilyDialog";
import { MapLink } from "@/components/sessions/MapLink";
import { MessageRosterDialog } from "@/components/sessions/MessageRosterDialog";
import { SessionActionsMenu } from "@/components/sessions/SessionActionsMenu";
import { ASK_ANOTHER_COACH, WaiverTick } from "@/components/sessions/WaiverSection";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { clock, day, instantIn, levelsText, repliesText, zoneName } from "@/lib/session-format";
import { useRoster, useRosterMutations } from "@/lib/session-roster-api";

const FLAG: Record<RosterFlag, string> = {
  no_waiver: "No waiver", paused: "Paused", no_emergency_contact: "No emergency contact", needs_consent: "Needs parental consent",
  needs_age_group: "Needs age group", wrong_level: "Other level", not_a_member: "Left the organization",
};

const REPLY = { yes: "Yes", no: "No", none: "No reply" };

function AthleteRow({ athlete: a, roster, mutations, onOpen, onRemove }: {
  athlete: RosterAthlete; roster: SessionRoster; mutations: ReturnType<typeof useRosterMutations>; onOpen: () => void; onRemove: () => void;
}) {
  const { toast } = useToast();
  const { checkIn } = mutations;
  const busy = checkIn.isPending && checkIn.variables.bookingId === a.bookingId;
  const change = (checkedIn: boolean) => checkIn.mutate({ bookingId: a.bookingId, checkedIn }, {
    onError: (error) => toast({ title: checkedIn ? `${a.name} is not checked in` : "Check-in not undone", description: error.message, variant: "destructive" }),
  });
  const big = "h-14 w-full text-base sm:w-40";

  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-white p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
        <div className="min-w-0">
          <button type="button" onClick={onOpen} aria-label={`Open card of ${a.name}`} className="min-h-11 break-words text-left text-lg font-medium underline underline-offset-4">
            {a.name}
          </button>
          <Badge variant={a.reply === "yes" ? "default" : a.reply === "no" ? "secondary" : "outline"} className="ml-2 align-middle">{a.reply && <span className="sr-only">Reply: </span>}{REPLY[a.reply ?? "none"]}</Badge>
          {a.levels.length > 0 && <p className="pb-1 text-sm text-muted-foreground">{levelsText(a.levels)}</p>}
          <div className="flex flex-wrap gap-1">
            {a.checkedInAt && <Badge>Checked in {instantIn(a.checkedInAt, roster.session.timeZone)}</Badge>}
            {a.flags.map((flag) => <Badge key={flag} variant={flag === "no_waiver" && roster.waiverRequired ? "destructive" : "secondary"}>{FLAG[flag]}</Badge>)}
          </div>
          {a.flags.includes("no_waiver") && !a.flags.includes("not_a_member") && (a.canMarkWaiver
            ? <WaiverTick organizationId={roster.session.organizationId} athleteId={a.athleteId} version={roster.waiverVersion} onFile={false} name={a.name} />
            : <p className="py-2 text-sm">{ASK_ANOTHER_COACH}</p>)}
        </div>
        {!a.checkedInAt && (
          <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`Remove ${a.name}`} onClick={onRemove}><X className="h-5 w-5" /></Button>
        )}
      </div>
      {roster.checkInOpen && (a.checkedInAt ? (
        <Button variant="outline" className={big} disabled={busy} aria-label={`Undo check-in of ${a.name}`} onClick={() => change(false)}>Undo</Button>
      ) : roster.waiverRequired && a.flags.includes("no_waiver") ? (
        <Button variant="outline" className={big} aria-label={`Waiver needed for ${a.name}`} onClick={onOpen}>Waiver needed</Button>
      ) : (
        <Button className={big} disabled={busy} aria-label={`Check in ${a.name}`} onClick={() => change(true)}><Check className="mr-2 h-5 w-5" aria-hidden="true" />Check in</Button>
      ))}
    </li>
  );
}

function Roster({ roster }: { roster: SessionRoster }) {
  const { session: s, athletes } = roster;
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const mutations = useRosterMutations(s.id);
  const { confirm, ConfirmationComponent } = useConfirmation();
  const [card, setCard] = useState<RosterAthlete | null>(null);
  const cancelled = s.status === "cancelled";
  const checkedIn = athletes.filter((a) => a.checkedInAt).length;
  const done = !!roster.attendanceDoneAt;
  const failed = (title: string) => (error: Error) => toast({ title, description: error.message, variant: "destructive" });

  // The same rule as the server: a draft and a session that started send none. Check-in opens an hour before the start.
  const started = Date.parse(roster.checkInOpensAt) + 60 * 60 * 1000 <= Date.now();
  const emailNote = s.status === "draft" ? "This is a draft, so no email is sent now."
    : started ? "The session has started, so no email is sent."
    : "The family is told by email, if their address is verified.";

  const askRemove = (a: RosterAthlete) => confirm({
    title: `Remove ${a.name} from this session?`,
    description: `It does not count as an absence. ${emailNote}`,
    confirmText: "Remove athlete",
    cancelText: "Keep athlete",
    onConfirm: () => mutations.remove.mutate(a.bookingId, { onError: failed("Athlete not removed") }),
  });

  return (
    <>
      <div className="mb-4 mt-2 flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h1 className="break-words text-2xl font-semibold text-gray-900">{s.name}</h1>
          <p>{day(s.sessionDate, "EEEE, MMMM d")}, {clock(s.startTime)} – {clock(s.endTime)} <span className="text-sm text-muted-foreground">({zoneName(s.timeZone)})</span></p>
          <p className="break-words text-sm text-muted-foreground">{s.location.publicArea}{s.location.address && `, ${s.location.address}`}<MapLink area={s.location.publicArea} url={s.location.mapUrl} /></p>
          <div className="flex flex-wrap gap-1 pt-1">
            {s.status === "draft" && <Badge variant="secondary">Draft</Badge>}
            {cancelled && <Badge variant="destructive">Cancelled</Badge>}
            <Badge variant="outline">{levelsText(s.levels)}</Badge>
          </div>
        </div>
        <SessionActionsMenu session={s} onDeleted={() => navigate(`/sessions?week=${s.sessionDate}`)} />
      </div>

      {cancelled ? <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">This session is cancelled. Nobody counts as absent.
        {s.programId && <> <Link href={`/programs/${s.programId}`} className="inline-flex min-h-11 items-center underline underline-offset-4">Add a make-up date on the program page</Link></>}</p> : (
        <>
          <div role="status" className="mb-3">
            <p className="font-medium">{repliesText(s.replies)} · {checkedIn} checked in</p>
            <p className="text-sm text-muted-foreground">
              {s.bookedCount} of {s.spots} booked
              {s.missingWaivers > 0 && ` · ${s.missingWaivers} missing ${s.missingWaivers === 1 ? "waiver" : "waivers"}`}
            </p>
          </div>
          {!roster.checkInOpen && <p className="mb-3 text-sm text-muted-foreground">Check-in opens at {instantIn(roster.checkInOpensAt, s.timeZone)}.</p>}
          {done && <p className="mb-3 text-sm text-muted-foreground">Attendance is done. Whoever is not checked in counts as not there. You can still correct it.</p>}
        </>
      )}
      <div className={cancelled ? "hidden" : "mb-4 flex flex-wrap gap-2"}>
        {!cancelled && (
          <>
            <AddAthleteDialog sessionId={s.id} organizationId={s.organizationId} bookedIds={athletes.map((a) => a.athleteId)} emailNote={emailNote} />
            {s.bookingMode === "request" && s.status === "published" && !started && <InviteFamilyDialog session={s} />}
            {roster.checkInOpen && (
              <Button variant="outline" className="h-11" disabled={mutations.setDone.isPending} onClick={() => mutations.setDone.mutate(!done, { onError: failed("Attendance not saved") })}>
                {done ? "Reopen attendance" : "Mark attendance done"}
              </Button>
            )}
          </>
        )}
        <MessageRosterDialog sessionId={s.id} canSend={s.status === "published" && !s.ended && athletes.length > 0} />
      </div>
      {!cancelled && (athletes.length === 0 ? <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No athletes yet.</p> : (
        <ul className="space-y-2">
          {athletes.map((a) => (
            <AthleteRow key={a.bookingId} athlete={a} roster={roster} mutations={mutations} onOpen={() => setCard(a)} onRemove={() => askRemove(a)} />
          ))}
        </ul>
      ))}
      <AthleteCardDialog athlete={card} organizationId={s.organizationId} onClose={() => setCard(null)} />
      {ConfirmationComponent}
    </>
  );
}

/** Who is coming to one session, and who came (AM-FEAT-038). The API decides who may see it. */
export default function SessionRosterPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useRoster(id);
  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <Link href={data ? `/sessions?week=${data.session.sessionDate}` : "/sessions"} className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to sessions
      </Link>
      {data && error && <Alert variant="destructive" className="my-2"><AlertDescription>The latest changes could not be loaded. This list may be out of date.</AlertDescription></Alert>}
      {data ? <Roster roster={data} />
        : error ? (
          <Alert variant="destructive" className="mt-2">
            <AlertDescription>{(error as ApiError).status === 404 ? "This session was not found." : "This roster could not be loaded. Reload the page to try again."}</AlertDescription>
          </Alert>
        ) : <p role="status" className="text-muted-foreground">Loading roster...</p>}
    </div>
  );
}
