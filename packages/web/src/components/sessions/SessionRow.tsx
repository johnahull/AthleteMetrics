import { Link } from "wouter";
import type { CoachSessionView } from "@shared/training-sessions";
import { SessionActionsMenu } from "@/components/sessions/SessionActionsMenu";
import { Badge } from "@/components/ui/badge";
import { clock, levelsText, repliesText, zoneName } from "@/lib/session-format";

/** One session in the coach's week and month views */
export function SessionRow({ session: s, timeZone }: { session: CoachSessionView; timeZone: string }) {
  const cancelled = s.status === "cancelled";
  const labels = [
    s.status === "draft" && "Draft",
    cancelled && "Cancelled",
    !cancelled && s.bookedCount >= s.spots && "Full",
    levelsText(s.levels),
    s.bookingMode === "coach_assigned" && "Coach-assigned",
    s.bookingMode === "request" && "By request",
    s.hidden && "Hidden",
    s.repeatId && "Repeats",
  ].filter((label): label is string => !!label);

  return (
    <li className="flex items-start justify-between gap-2 rounded-lg border bg-white p-4">
      <div className="min-w-0 space-y-1">
        <p className="text-sm text-muted-foreground">
          {clock(s.startTime)} – {clock(s.endTime)}{s.timeZone !== timeZone && ` (${zoneName(s.timeZone)})`}
        </p>
        <p className="break-words font-medium">
          <Link href={`/sessions/${s.id}`} className="underline underline-offset-4">{s.name}</Link>
        </p>
        <p className="break-words text-sm text-muted-foreground">
          {s.location.publicArea}{!cancelled && <> · <span className="font-medium text-foreground">{s.bookedCount} of {s.spots} booked{s.missingWaivers > 0 && ` · ${s.missingWaivers} missing ${s.missingWaivers === 1 ? "waiver" : "waivers"}`}</span></>}
        </p>
        {!cancelled && <p className="text-sm text-muted-foreground">{repliesText(s.replies)}</p>}
        {s.waitingRequests > 0 && (
          <p><Link href="/sessions/requests" className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4">{s.waitingRequests} {s.waitingRequests === 1 ? "request" : "requests"}</Link></p>
        )}
        <div className="flex flex-wrap gap-1 pt-1">
          {labels.map((label) => <Badge key={label} variant={label === "Cancelled" ? "destructive" : label === "Draft" || label === "Full" ? "secondary" : "outline"}>{label}</Badge>)}
        </div>
      </div>
      <SessionActionsMenu session={s} />
    </li>
  );
}
