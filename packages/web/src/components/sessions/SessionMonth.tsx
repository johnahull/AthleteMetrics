import { Link } from "wouter";
import { addDays, type CoachSessionView } from "@shared/training-sessions";
import { clock, day } from "@/lib/session-format";
import { cn } from "@/lib/utils";

const SHOWN = 3;

interface Props {
  /** The Monday the grid starts on */
  start: string;
  weeks: number;
  /** YYYY-MM */
  month: string;
  /** undefined while the month loads: then no day says how many sessions it has */
  sessions: CoachSessionView[] | undefined;
  today: string;
  chosen: string;
  onChoose: (date: string) => void;
}

/** A month of the coach's sessions, Monday first. On a phone or tablet a day is one button with a count. */
export function SessionMonth({ start, weeks, month, sessions, today, chosen, onChoose }: Props) {
  const dates = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));

  return (
    <div className="mb-6 overflow-hidden rounded-lg border bg-white" aria-busy={!sessions}>
      <div className="grid grid-cols-7 border-b text-center text-xs font-medium text-muted-foreground" aria-hidden="true">
        {dates.slice(0, 7).map((date) => <div key={date} className="py-1">{day(date, "EEE")}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-px bg-border">
        {dates.map((date) => {
          const onDay = sessions?.filter((s) => s.sessionDate === date);
          const count = onDay?.length ?? 0;
          const label = onDay && (count === 0 ? "no sessions" : count === 1 ? "1 session" : `${count} sessions`);
          return (
            <div key={date} className={cn("relative min-h-14 min-w-0 p-1 lg:min-h-28", date.startsWith(month) ? "bg-white" : "bg-muted text-muted-foreground")}>
              <button
                type="button"
                className={cn(
                  "absolute inset-0 flex flex-col items-center justify-center rounded-md text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary lg:static lg:h-8 lg:w-8",
                  date === today && "font-bold underline underline-offset-4",
                  date === chosen && "ring-2 ring-inset ring-primary",
                )}
                aria-label={[day(date, "EEEE, MMMM d"), label].filter(Boolean).join(", ")}
                aria-pressed={date === chosen}
                aria-current={date === today ? "date" : undefined}
                onClick={() => onChoose(date)}
              >
                {day(date, "d")}
                {count > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground lg:hidden" aria-hidden="true">{count}</span>}
              </button>
              {count > 0 && (
                <ul className="hidden space-y-0.5 text-xs lg:block">
                  {onDay!.slice(0, SHOWN).map((s) => (
                    <li key={s.id}>
                      <Link href={`/sessions/${s.id}`} title={s.name} className={cn("block truncate py-1 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary", s.status === "cancelled" && "line-through")}>
                        {clock(s.startTime)} {s.status === "draft" && "Draft: "}{s.name}
                        {s.status === "cancelled" && <span className="sr-only"> (cancelled)</span>}
                      </Link>
                    </li>
                  ))}
                  {count > SHOWN && (
                    <li>
                      <button type="button" className="block py-1 underline" aria-label={`${count - SHOWN} more on ${day(date, "EEEE, MMMM d")}`} onClick={() => onChoose(date)}>+{count - SHOWN} more</button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
