import type { ReactNode } from "react";
import type { ProgramView, WeeklyTimeView } from "@shared/training-programs";
import { todayIn } from "@shared/session-athletes";
import { addDays } from "@shared/training-sessions";
import { Badge } from "@/components/ui/badge";
import { clock, day, weekday } from "@/lib/session-format";

/** Pieces of the program list and the program page (AM-FEAT-038) */

/** Now or later in force, in order; without the ones that are over (G14) */
export const comingTimes = ({ weeklyTimes, timeZone }: ProgramView): WeeklyTimeView[] => weeklyTimes.filter((t) => !t.endsOn || t.endsOn > todayIn(timeZone));

/** "from Jan 11", "until Jan 10" (the last day); from and until are the first day with it and the first without it */
export const periodText = (from: string | null, until: string | null) =>
  [from && `from ${day(from, "MMM d")}`, until && `until ${day(addDays(until, -1), "MMM d")}`].filter(Boolean).join(" ");
export function timeText(t: WeeklyTimeView, timeZone: string) {
  const period = periodText(t.startsOn && t.startsOn > todayIn(timeZone) ? t.startsOn : null, t.endsOn);
  return `${weekday(t.dayOfWeek)}, ${clock(t.startTime)} – ${clock(t.endTime)}${period && ` (${period})`}`;
}

export function WeeklyTimes({ program, action }: { program: ProgramView; action?: (time: WeeklyTimeView) => ReactNode }) {
  const times = comingTimes(program);
  return (
    <ul className="space-y-1 text-sm text-muted-foreground">
      {times.map((t) => (
        <li key={t.id} className="flex items-center justify-between gap-2 break-words">
          <span className="min-w-0">{timeText(t, program.timeZone)} · {t.location.publicArea}{t.location.retired && " (retired location)"} · {t.spots} {t.spots === 1 ? "spot" : "spots"}</span>
          {action?.(t)}
        </li>
      ))}
      {times.length === 0 && <li>No weekly times any more</li>}
    </ul>
  );
}

export function ProgramBadges({ program: p }: { program: ProgramView }) {
  return (
    <div className="flex flex-wrap gap-1">
      {p.status !== "published" && <Badge variant="secondary">{p.status === "draft" ? "Draft" : "Retired"}</Badge>}
      <Badge variant="outline">{p.ageGroup === "youth" ? "Youth" : "Adult"}</Badge>
      <Badge variant="outline">{p.shownPublicly ? "On the public page" : "Hidden"}</Badge>
    </div>
  );
}
