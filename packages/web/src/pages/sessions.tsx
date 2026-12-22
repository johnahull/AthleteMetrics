import { format } from "date-fns";
import { Link, Redirect, useSearchParams } from "wouter";
import { ChevronLeft, ChevronRight, MoreVertical, Plus } from "lucide-react";
import { addDays, type CoachSessionView } from "@shared/training-sessions";
import { LocationsDialog } from "@/components/sessions/LocationsDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useTemplateOrganizationId } from "@/hooks/use-template-organization";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { canManageEvent } from "@/lib/event-permissions";
import { TIMEZONES } from "@/lib/timezones";
import { useCancelSession, useDeleteSession, useSessionWeek } from "@/lib/training-sessions-api";
import { toCalendarDate } from "@/utils/date-utils";

const day = (date: string, pattern: string) => format(toCalendarDate(date)!, pattern);
const clock = (time: string) => format(new Date(`2000-01-01T${time}`), "h:mm a");
const zoneName = (zone: string) => TIMEZONES.find((tz) => tz.value === zone)?.label ?? zone;

function SessionRow({ session: s, timeZone, onCancel, onDelete }: {
  session: CoachSessionView; timeZone: string; onCancel: (s: CoachSessionView) => void; onDelete: (s: CoachSessionView) => void;
}) {
  const cancelled = s.status === "cancelled";
  const canChange = !cancelled && !s.ended;
  const canDelete = !s.everBooked && !s.programId;
  const labels = [
    s.status === "draft" && "Draft",
    cancelled && "Cancelled",
    !cancelled && s.bookedCount >= s.spots && "Full",
    s.ageGroup === "youth" ? "Youth" : "Adult",
    s.bookingMode === "coach_assigned" && "Coach-assigned",
    s.hidden && "Hidden",
  ].filter((label): label is string => !!label);

  return (
    <li className="flex items-start justify-between gap-2 rounded-lg border bg-white p-4">
      <div className="min-w-0 space-y-1">
        <p className="text-sm text-muted-foreground">
          {clock(s.startTime)} – {clock(s.endTime)}{s.timeZone !== timeZone && ` (${zoneName(s.timeZone)})`}
        </p>
        <p className="break-words font-medium">
          {canChange ? <Link href={`/sessions/${s.id}/edit`} className="underline underline-offset-4">{s.name}</Link> : s.name}
        </p>
        <p className="break-words text-sm text-muted-foreground">
          {s.location.publicArea}{!cancelled && <> · <span className="font-medium text-foreground">{s.bookedCount} of {s.spots} booked</span></>}
        </p>
        <div className="flex flex-wrap gap-1 pt-1">
          {labels.map((label) => <Badge key={label} variant={label === "Cancelled" ? "destructive" : label === "Draft" || label === "Full" ? "secondary" : "outline"}>{label}</Badge>)}
        </div>
      </div>
      {(canChange || canDelete) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`Actions for ${s.name}`}><MoreVertical className="h-5 w-5" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canChange && <DropdownMenuItem asChild><Link href={`/sessions/${s.id}/edit`}>Edit</Link></DropdownMenuItem>}
            {canChange && <DropdownMenuItem onSelect={() => onCancel(s)}>Cancel session</DropdownMenuItem>}
            {canDelete && <DropdownMenuItem onSelect={() => onDelete(s)}>Delete session</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

/** The coach's sessions, one week at a time, grouped by day (AM-FEAT-038) */
export default function Sessions() {
  const { user, userOrganizations } = useAuth();
  const { toast } = useToast();
  const organizationId = useTemplateOrganizationId();
  const allowed = canManageEvent(user, userOrganizations, { organizationId });
  const [params, setParams] = useSearchParams();
  const { data, error } = useSessionWeek(allowed ? organizationId : null, params.get("week") ?? undefined);
  const cancel = useCancelSession();
  const remove = useDeleteSession();
  const { confirm, ConfirmationComponent } = useConfirmation();

  if (!organizationId) return <p className="p-4 sm:p-6">Please select an organization to manage sessions.</p>;
  if (!allowed) return <Redirect to="/" />;

  const run = (action: Promise<unknown>, done: string, failed: string) =>
    action.then(() => toast({ title: done }), (err: Error) => toast({ title: failed, description: err.message, variant: "destructive" }));

  const askCancel = (s: CoachSessionView) => confirm({
    title: `Cancel ${s.name} on ${day(s.sessionDate, "EEEE, MMMM d")}?`,
    description: `${s.bookedCount === 0 ? "" : `${s.bookedCount} ${s.bookedCount === 1 ? "athlete is" : "athletes are"} booked. Tell them yourself: no email is sent. `}The session stays in the list as cancelled. This cannot be undone.`,
    confirmText: "Cancel session",
    cancelText: "Keep session",
    onConfirm: () => run(cancel.mutateAsync(s.id), "Session cancelled", "Session not cancelled"),
  });
  const askDelete = (s: CoachSessionView) => confirm({
    title: `Delete ${s.name} on ${day(s.sessionDate, "EEEE, MMMM d")}?`,
    description: "No athlete was ever booked on it. This cannot be undone.",
    confirmText: "Delete session",
    cancelText: "Keep session",
    onConfirm: () => run(remove.mutateAsync(s.id), "Session deleted", "Session not deleted"),
  });

  const days = [...new Set(data?.sessions.map((s) => s.sessionDate))];
  const showWeek = (week?: string) => setParams(week ? { week } : {});

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold text-gray-900">Sessions</h1>
        {!error && (
          <div className="flex flex-wrap gap-2">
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
                  <SessionRow key={s.id} session={s} timeZone={data.timeZone} onCancel={askCancel} onDelete={askDelete} />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
      {ConfirmationComponent}
    </div>
  );
}
