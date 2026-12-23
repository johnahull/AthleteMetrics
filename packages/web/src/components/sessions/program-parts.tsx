import type { ProgramView } from "@shared/training-programs";
import { Badge } from "@/components/ui/badge";
import { clock, weekday } from "@/lib/session-format";

/** Pieces of the program list and the program page (AM-FEAT-038) */

export function WeeklyTimes({ program }: { program: ProgramView }) {
  return (
    <ul className="space-y-1 text-sm text-muted-foreground">
      {program.weeklyTimes.map((t) => (
        <li key={t.id} className="break-words">
          {weekday(t.dayOfWeek)}, {clock(t.startTime)} – {clock(t.endTime)} · {t.location.publicArea}{t.location.retired && " (retired location)"} · {t.spots} {t.spots === 1 ? "spot" : "spots"}
        </li>
      ))}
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
