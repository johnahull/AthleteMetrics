import { Link, Redirect, useSearchParams } from "wouter";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { addDays, type CoachSessionView } from "@shared/training-sessions";
import { LocationsDialog } from "@/components/sessions/LocationsDialog";
import { SessionActionsMenu } from "@/components/sessions/SessionActionsMenu";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTemplateOrganizationId } from "@/hooks/use-template-organization";
import type { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { canManageEvent } from "@/lib/event-permissions";
import { clock, day, zoneName } from "@/lib/session-format";
import { useSessionWeek } from "@/lib/training-sessions-api";

function SessionRow({ session: s, timeZone }: { session: CoachSessionView; timeZone: string }) {
  const cancelled = s.status === "cancelled";
  const labels = [
    s.status === "draft" && "Draft",
    cancelled && "Cancelled",
    !cancelled && s.bookedCount >= s.spots && "Full",
    s.ageGroup === "youth" ? "Youth" : "Adult",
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

/** The coach's sessions, one week at a time, grouped by day (AM-FEAT-038) */
export default function Sessions() {
  const { user, userOrganizations } = useAuth();
  const organizationId = useTemplateOrganizationId();
  const allowed = canManageEvent(user, userOrganizations, { organizationId });
  const [params, setParams] = useSearchParams();
  const { data, error } = useSessionWeek(allowed ? organizationId : null, params.get("week") ?? undefined);

  if (!organizationId) return <p className="p-4 sm:p-6">Please select an organization to manage sessions.</p>;
  if (!allowed) return <Redirect to="/" />;

  const days = [...new Set(data?.sessions.map((s) => s.sessionDate))];
  const showWeek = (week?: string) => setParams(week ? { week } : {});

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold text-gray-900">Sessions</h1>
        {!error && (
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline"><Link href="/sessions/requests">Requests</Link></Button>
            <Button asChild variant="outline"><Link href="/programs">Programs</Link></Button>
            <LocationsDialog organizationId={organizationId} />
            <Button asChild><Link href="/sessions/new"><Plus className="mr-2 h-4 w-4" aria-hidden="true" />New session</Link></Button>
          </div>
        )}
      </div>

      {error ? (
        <Alert variant={(error as ApiError).status === 404 ? "default" : "destructive"}>
          <AlertDescription>
            {(error as ApiError).status === 404
              ? "Sessions is off for this organization. An organization admin can turn it on in Settings."
              : "The sessions could not be loaded. Reload the page to try again."}
          </AlertDescription>
        </Alert>
      ) : !data ? (
        <p role="status" className="text-muted-foreground">Loading sessions...</p>
      ) : (
        <>
          <div className="mb-1 flex items-center gap-1">
            <Button variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label="Previous week" onClick={() => showWeek(addDays(data.weekStart, -7))}><ChevronLeft className="h-5 w-5" /></Button>
            <Button variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label="Next week" onClick={() => showWeek(addDays(data.weekStart, 7))}><ChevronRight className="h-5 w-5" /></Button>
            <p role="status" className="px-2 font-medium">{day(data.weekStart, "MMM d")} – {day(addDays(data.weekStart, 6), "MMM d, yyyy")}</p>
            {(data.today < data.weekStart || data.today > addDays(data.weekStart, 6)) && (
              <Button variant="ghost" className="ml-auto h-11" onClick={() => showWeek()}>This week</Button>
            )}
          </div>
          <p className="mb-6 text-sm text-muted-foreground">Times are in {zoneName(data.timeZone)}.</p>

          {days.length === 0 && <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No sessions this week.</p>}
          {days.map((date) => (
            <section key={date} className="mb-6">
              <h2 className="mb-2 text-base font-semibold">{day(date, "EEEE, MMMM d")}{date === data.today && " (today)"}</h2>
              <ul className="space-y-2">
                {data.sessions.filter((s) => s.sessionDate === date).map((s) => (
                  <SessionRow key={s.id} session={s} timeZone={data.timeZone} />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
