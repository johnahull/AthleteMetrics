import { Link } from "wouter";
import type { FamilyAthlete, FamilyBooking, FamilyOutcome } from "@shared/family-sessions";
import { sessionCalendarEntry } from "@shared/session-calendar";
import { AddToCalendar } from "@/components/sessions/AddToCalendar";
import { FamilySessionsError } from "@/components/sessions/FamilySessionsError";
import { MapLink } from "@/components/sessions/MapLink";
import { useCancelSpot } from "@/components/sessions/useCancelSpot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFamilyBookings } from "@/lib/family-sessions-api";
import { clock, day, zoneNote } from "@/lib/session-format";

const LABELS: Record<FamilyOutcome, string> = {
  upcoming: "Booked", attended: "Attended", not_checked_in: "Not attended", attendance_not_taken: "Attendance not taken",
  session_cancelled: "Cancelled by coach", cancelled_by_family: "Cancelled by family", no_longer_booked: "No longer booked",
};

function BookingRow({ booking: b, athlete, past, onCancel, cancelling }: { booking: FamilyBooking; athlete: FamilyAthlete; past?: boolean; onCancel: () => void; cancelling: boolean }) {
  const date = day(b.sessionDate, "MMMM d");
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
        <Badge variant={b.outcome === "session_cancelled" ? "destructive" : "outline"}>{LABELS[b.outcome]}</Badge>
      </div>
      <div className="flex flex-wrap gap-2">
        {!past && b.outcome === "upcoming" && (
          <AddToCalendar id={b.sessionId} entry={sessionCalendarEntry(b)} label={`Add to calendar: ${b.name}, ${date}, ${athlete.name}`} />
        )}
        {b.canCancel && (
          <Button variant="outline" className="h-11" disabled={cancelling} onClick={onCancel} aria-label={`${athlete.isSelf ? "Cancel your spot" : `Cancel the spot of ${athlete.name}`} on ${date}`}>
            Cancel spot
          </Button>
        )}
      </div>
    </li>
  );
}

/** The bookings of the signed-in athlete and of each linked child (AM-FEAT-038, V4) */
export default function MySessions() {
  const { data, error } = useFamilyBookings();
  const { cancelSpot, cancelling, ConfirmationComponent } = useCancelSpot();

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold text-gray-900">My sessions</h1>
        {data && <Button asChild className="h-11"><Link href="/my-sessions/schedule">Book a session</Link></Button>}
      </div>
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
