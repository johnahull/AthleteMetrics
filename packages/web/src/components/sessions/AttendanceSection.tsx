import { useState } from "react";
import type { AttendanceEntry, AttendanceOutcome } from "@shared/session-bookings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { clock, day, instantIn } from "@/lib/session-format";
import { useAttendance } from "@/lib/session-roster-api";

const LABEL: Record<AttendanceOutcome, string> = {
  attended: "Attended", not_checked_in: "Not checked in", attendance_not_taken: "Attendance not taken", upcoming: "Booked", said_no: "Said no",
  cancelled_by_family: "Cancelled by family", session_cancelled: "Cancelled by coach", removed_by_coach: "Removed by coach",
  times_changed: "Moved to another time", left_organization: "Left the organization", consent_revoked: "Consent withdrawn",
};
const FIRST = 10;

/** Who did it and when: the end of the booking, else the check-in, else the booking */
function whoAndWhen(e: AttendanceEntry): string {
  const [name, at] = e.endedAt ? [e.endedByName, e.endedAt] : e.checkedInAt ? [e.checkedInByName, e.checkedInAt] : [e.bookedByName, e.bookedAt];
  const verb = e.endedAt ? "" : e.checkedInAt ? "Checked in by " : "Booked by ";
  const when = instantIn(at, e.timeZone, true);
  return name ? `${verb}${name}, ${when}` : when;
}

/** One athlete's sessions in one organization, newest first (A5) */
export function AttendanceSection({ organizationId, athleteId }: { organizationId: string; athleteId: string }) {
  const { data, isError } = useAttendance(organizationId, athleteId);
  const [all, setAll] = useState(false);
  const entries = data?.entries ?? [];

  return (
    <div className="space-y-2">
      <h4 className="font-medium">Attendance</h4>
      {isError && !data ? <p role="alert" className="text-sm text-destructive">The attendance could not be loaded. Reload the page to try again.</p>
        : !data ? <p role="status" className="text-sm text-muted-foreground">Loading attendance...</p>
        : entries.length === 0 ? <p className="text-sm text-muted-foreground">No sessions yet.</p>
        : (
          <ul className="divide-y text-sm">
            {(all ? entries : entries.slice(0, FIRST)).map((e) => (
              <li key={e.bookingId} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2">
                <div className="min-w-0 break-words">
                  <p>{day(e.sessionDate, "MMM d, yyyy")}, {clock(e.startTime)} · {e.sessionName} · {e.location}</p>
                  <p className="text-xs text-muted-foreground">{whoAndWhen(e)}</p>
                </div>
                <Badge variant={e.outcome === "attended" ? "default" : e.outcome === "not_checked_in" ? "secondary" : "outline"}>{LABEL[e.outcome]}</Badge>
              </li>
            ))}
          </ul>
        )}
      {!all && entries.length > FIRST && <Button variant="outline" size="sm" onClick={() => setAll(true)}>Show all {entries.length}</Button>}
    </div>
  );
}
