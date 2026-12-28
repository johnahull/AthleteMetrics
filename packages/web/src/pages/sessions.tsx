import { useEffect } from "react";
import { Link, Redirect, useSearchParams } from "wouter";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { format } from "date-fns";
import { addDays, mondayOf, sessionDateSchema } from "@shared/training-sessions";
import { LocationsDialog } from "@/components/sessions/LocationsDialog";
import { SessionMonth } from "@/components/sessions/SessionMonth";
import { SessionRow } from "@/components/sessions/SessionRow";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useTemplateOrganizationId } from "@/hooks/use-template-organization";
import type { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { canManageEvent } from "@/lib/event-permissions";
import { day, zoneName } from "@/lib/session-format";
import { useSessionWeek } from "@/lib/training-sessions-api";
import { cn } from "@/lib/utils";

/** The links back from a session say only its week, so the chosen view is remembered here */
const VIEW_KEY = "sessions-view";

/** A date from the address, or nothing when it is not a real one */
const dateParam = (value: string | null) => (value && sessionDateSchema.safeParse(value).success ? value : undefined);

const addMonths = (month: string, count: number) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + count);
  return d.toISOString().slice(0, 7);
};

/** The Monday the month's grid starts on, and how many weeks it has */
function monthGrid(month: string) {
  const start = mondayOf(`${month}-01`);
  const next = `${addMonths(month, 1)}-01`;
  let weeks = 4;
  while (addDays(start, weeks * 7) < next) weeks++;
  return { start, weeks };
}

/** The coach's sessions, a week or a month at a time (AM-FEAT-038) */
export default function Sessions() {
  const { user, userOrganizations } = useAuth();
  const organizationId = useTemplateOrganizationId();
  const allowed = canManageEvent(user, userOrganizations, { organizationId });
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") ?? sessionStorage.getItem(VIEW_KEY)) === "month" ? "month" : "week";
  useEffect(() => sessionStorage.setItem(VIEW_KEY, view), [view]);

  const week = params.get("week") ?? undefined;
  const dayInAddress = dateParam(params.get("day")) ?? dateParam(week ?? null);
  const monthInAddress = dateParam(`${params.get("month")}-01`)?.slice(0, 7);
  const month = monthInAddress ?? dayInAddress?.slice(0, 7) ?? format(new Date(), "yyyy-MM");
  const grid = view === "month" ? monthGrid(month) : undefined;
  const { data, error, isPlaceholderData } = useSessionWeek(allowed ? organizationId : null, grid ? grid.start : week, grid?.weeks);

  if (!organizationId) return <p className="p-4 sm:p-6">Please select an organization to manage sessions.</p>;
  if (!allowed) return <Redirect to="/" />;

  const days = view === "week" ? [...new Set(data?.sessions.map((s) => s.sessionDate))] : [];
  const showWeek = (w?: string, replace = false) => setParams({ view: "week", ...(w && { week: w }) }, { replace });
  const showMonth = (m: string) => setParams({ view: "month", month: m });

  // The day whose sessions are listed under the month
  const inGrid = grid && dayInAddress && dayInAddress >= grid.start && dayInAddress < addDays(grid.start, grid.weeks * 7);
  const chosen = inGrid ? dayInAddress : data?.today.startsWith(month) ? data.today : `${month}-01`;

  const chooseDay = (date: string) => setParams({ view: "month", month, day: date }, { replace: true });
  // Replaces the address: the view is also remembered, so going back would not undo the switch
  const switchView = (next: "week" | "month") => {
    if (next === view) return;
    sessionStorage.setItem(VIEW_KEY, next);
    if (next === "week") showWeek(chosen, true);
    else setParams({ view: next, ...(week && { day: week }) }, { replace: true });
  };

  const list = (date: string) => (
    <ul className="space-y-2">
      {data!.sessions.filter((s) => s.sessionDate === date).map((s) => (
        <SessionRow key={s.id} session={s} timeZone={data!.timeZone} />
      ))}
    </ul>
  );
  const heading = (date: string) => `${day(date, "EEEE, MMMM d")}${date === data!.today ? " (today)" : ""}`;
  const arrow = (label: string, Icon: typeof ChevronLeft, onClick: () => void) => (
    <Button variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label={label} onClick={onClick}><Icon className="h-5 w-5" /></Button>
  );

  return (
    <div className={cn("mx-auto p-4 sm:p-6", view === "month" ? "max-w-6xl" : "max-w-3xl")}>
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

      {!error && (
        <div className="mb-3 flex gap-1" role="group" aria-label="View">
          {(["week", "month"] as const).map((v) => (
            <Button key={v} variant={v === view ? "default" : "outline"} className="h-11" aria-pressed={v === view} onClick={() => switchView(v)}>
              {v === "week" ? "Week" : "Month"}
            </Button>
          ))}
        </div>
      )}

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
            {grid ? (
              <>
                {arrow("Previous month", ChevronLeft, () => showMonth(addMonths(month, -1)))}
                {arrow("Next month", ChevronRight, () => showMonth(addMonths(month, 1)))}
                <p role="status" className="px-2 font-medium">{day(`${month}-01`, "MMMM yyyy")}</p>
                {!data.today.startsWith(month) && (
                  <Button variant="ghost" className="ml-auto h-11" onClick={() => showMonth(data.today.slice(0, 7))}>This month</Button>
                )}
              </>
            ) : (
              <>
                {arrow("Previous week", ChevronLeft, () => showWeek(addDays(data.weekStart, -7)))}
                {arrow("Next week", ChevronRight, () => showWeek(addDays(data.weekStart, 7)))}
                <p role="status" className="px-2 font-medium">{day(data.weekStart, "MMM d")} – {day(addDays(data.weekStart, 6), "MMM d, yyyy")}</p>
                {(data.today < data.weekStart || data.today > addDays(data.weekStart, 6)) && (
                  <Button variant="ghost" className="ml-auto h-11" onClick={() => showWeek()}>This week</Button>
                )}
              </>
            )}
          </div>
          <p className="mb-6 text-sm text-muted-foreground">Times are in {zoneName(data.timeZone)}.</p>

          {grid ? (
            <>
              <SessionMonth {...grid} month={month} sessions={isPlaceholderData ? undefined : data.sessions} today={data.today} chosen={chosen} onChoose={chooseDay} />
              {isPlaceholderData ? (
                <p role="status" className="text-muted-foreground">Loading sessions...</p>
              ) : (
                <section>
                  <h2 className="mb-2 text-base font-semibold" aria-live="polite">{heading(chosen)}</h2>
                  {data.sessions.some((s) => s.sessionDate === chosen)
                    ? list(chosen)
                    : <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No sessions this day.</p>}
                </section>
              )}
            </>
          ) : (
            <>
              {days.length === 0 && <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No sessions this week.</p>}
              {days.map((date) => (
                <section key={date} className="mb-6">
                  <h2 className="mb-2 text-base font-semibold">{heading(date)}</h2>
                  {list(date)}
                </section>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
