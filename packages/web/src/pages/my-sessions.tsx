import { Link } from "wouter";
import type { FamilyAthlete, FamilyBooking } from "@shared/family-sessions";
import { sessionCalendarEntry } from "@shared/session-calendar";
import { AddToCalendar } from "@/components/sessions/AddToCalendar";
import { FamilySessionsError } from "@/components/sessions/FamilySessionsError";
import { MapLink } from "@/components/sessions/MapLink";
import { ReplyButtons } from "@/components/sessions/ReplyButtons";
import { useCancelSpot } from "@/components/sessions/useCancelSpot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFamilyBookings, useSaveReply } from "@/lib/family-sessions-api";
import { clock, day, FAMILY_OUTCOME, FAMILY_REPLY, zoneNote } from "@/lib/session-format";

function BookingRow({ booking: b, athlete, past, onCancel, cancelling }: { booking: FamilyBooking; athlete: FamilyAthlete; past?: boolean; onCancel: () => void; cancelling: boolean }) {
  const saveReply = useSaveReply();
  const what = `${b.name}, ${day(b.sessionDate, "MMMM d")}, ${athlete.name}`;
  const unanswered = b.programDate && b.canReply && !b.reply;
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 rounded-lg border bg-white p-4">
      <div className="min-w-0 space-y-1">
        <p className="text-sm text-muted-foreground">
          {day(b.sessionDate, past ? "EEE, MMM d, yyyy" : "EEEE, MMMM d")}, {clock(b.startTime)} – {clock(b.endTime)}{zoneNote(b.timeZone)}
        </p>
        <p className="break-words font-medium">
          {past ? b.name : <Link href={`/my-sessions/${b.sessionId}`} className="underline underline-offset-4">{b.name}</Link>}
        </p>
        <p className="break-words text-sm text-muted-foreground">{b.organizationName} · {past ? b.area : b.address ?? b.area}{!past && <MapLink area={b.area} url={b.mapUrl} />}</p>
        {!unanswered && (
          <Badge variant={b.outcome === "session_cancelled" ? "destructive" : "outline"}>{b.outcome === "upcoming" && b.reply ? FAMILY_REPLY[b.reply] : FAMILY_OUTCOME[b.outcome]}</Badge>
        )}
      </div>
      {!past && b.outcome === "upcoming" && <AddToCalendar id={b.sessionId} entry={sessionCalendarEntry(b)} label={`Add to calendar: ${what}`} />}
      {b.canReply && <ReplyButtons what={what} reply={b.reply} programDate={b.programDate} save={(reply) => saveReply(b, reply)} onCancel={onCancel} cancelling={cancelling} />}
    </li>
  );
}

/** The sessions of the signed-in athlete and of each linked child, and whether they are coming (AM-FEAT-038, V4) */
export default function MySessions() {
  const { data, error } = useFamilyBookings();
  const { cancelSpot, cancelling, ConfirmationComponent } = useCancelSpot();
  const open = data?.athletes.flatMap((a) => a.upcoming).filter((b) => b.canReply && !b.reply).length ?? 0;

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold text-gray-900">My sessions</h1>
        {data && <Button asChild className="h-11"><Link href="/my-sessions/schedule">Sign up for a session</Link></Button>}
      </div>
      {open > 0 && <p role="status" className="mb-4 font-medium">{open === 1 ? "1 date needs an answer" : `${open} dates need an answer`}</p>}
      {!data ? (error ? <FamilySessionsError error={error} /> : <p role="status" className="text-muted-foreground">Loading sessions...</p>) : data.athletes.map((athlete) => {
        const row = (b: FamilyBooking, past?: boolean) => (
          <BookingRow key={b.bookingId} booking={b} athlete={athlete} past={past} cancelling={cancelling}
            onCancel={() => cancelSpot({ bookingId: b.bookingId, session: b, athleteName: athlete.isSelf ? null : athlete.name, coachAssigned: b.coachAssigned })} />
        );
        return (
          <section key={athlete.id} aria-labelledby={`athlete-${athlete.id}`} className="mb-8">
            <h2 id={`athlete-${athlete.id}`} className="mb-2 break-words text-lg font-semibold">{athlete.name}</h2>
            <h3 className="mb-2 text-sm font-medium">Upcoming</h3>
            {athlete.upcoming.length > 0
              ? <ul className="space-y-2">{athlete.upcoming.map((b) => row(b))}</ul>
              : <p className="rounded-lg border border-dashed p-4 text-center text-muted-foreground">No sessions ahead.</p>}
            {athlete.past.length > 0 && (
              <>
                <h3 className="mb-2 mt-4 text-sm font-medium">Past</h3>
                <ul className="space-y-2">{athlete.past.map((b) => row(b, true))}</ul>
              </>
            )}
          </section>
        );
      })}
      {ConfirmationComponent}
    </div>
  );
}
