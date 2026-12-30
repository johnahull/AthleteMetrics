import { useState } from "react";
import { Link } from "wouter";
import type { FamilyAthlete, FamilySession, SessionAvailability } from "@shared/family-sessions";
import { FamilySessionsError } from "@/components/sessions/FamilySessionsError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFamilySchedule } from "@/lib/family-sessions-api";
import { clock, day, levelsText, zoneNote } from "@/lib/session-format";

export const AVAILABILITY: Record<SessionAvailability, string> = {
  open: "Open", full: "Full", coach_placement: "Coach placement", request: "By request", unavailable: "Unavailable", started: "Started", cancelled: "Cancelled",
};
const FIRST = 30;

/** Reasons that are about the athlete; full and coach placement are on the label already */
function refusals(session: FamilySession, name: (id: string) => string): string[] {
  const refused = session.places.filter((p) => p.refusal?.code === "wrong_level" || p.refusal?.code === "contact_coach");
  const messages = [...new Set(refused.map((p) => p.refusal!.message))];
  if (messages.length === 1 && refused.length === session.places.length) return messages;
  return refused.map((p) => `${name(p.athleteId)}: ${p.refusal!.message}`);
}

function SessionRow({ session: s, athletes, organizationName }: { session: FamilySession; athletes: FamilyAthlete[]; organizationName?: string }) {
  const name = (id: string) => athletes.find((a) => a.id === id)?.name ?? "";
  const booked = s.places.filter((p) => p.bookingId).map((p) => name(p.athleteId));
  return (
    <li className="space-y-1 rounded-lg border bg-white p-4">
      <p className="text-sm text-muted-foreground">{clock(s.startTime)} – {clock(s.endTime)}{zoneNote(s.timeZone)}</p>
      <p className="break-words font-medium"><Link href={`/my-sessions/${s.id}`} className="underline underline-offset-4">{s.name}</Link></p>
      {s.focus && <p className="break-words text-sm">{s.focus}</p>}
      <p className="break-words text-sm text-muted-foreground">{organizationName && `${organizationName} · `}{levelsText(s.levels)} · {s.area}</p>
      <div className="flex flex-wrap gap-1 pt-1">
        <Badge variant={s.availability === "cancelled" ? "destructive" : s.availability === "full" || s.availability === "unavailable" ? "secondary" : "outline"}>{AVAILABILITY[s.availability]}</Badge>
        {booked.length > 0 && <Badge className="whitespace-normal">Signed up: {booked.join(", ")}</Badge>}
      </div>
      {refusals(s, name).map((reason) => <p key={reason} className="text-sm text-muted-foreground">{reason}</p>)}
    </li>
  );
}

/** The sessions a family can see and book, by day (AM-FEAT-038, V1-V3) */
export default function MySessionsSchedule() {
  const { data, error } = useFamilySchedule();
  const [all, setAll] = useState(false);
  const sessions = data?.sessions.slice(0, all ? undefined : FIRST) ?? [];
  const days = [...new Set(sessions.map((s) => s.sessionDate))];

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold text-gray-900">Sign up for a session</h1>
        {data && <Button asChild variant="outline" className="h-11"><Link href="/my-sessions">My sessions</Link></Button>}
      </div>
      {!data && (error ? <FamilySessionsError error={error} /> : <p role="status" className="text-muted-foreground">Loading sessions...</p>)}
      {data?.sessions.length === 0 && <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No sessions are planned right now.</p>}
      {data && days.map((date) => (
        <section key={date} className="mb-6">
          <h2 className="mb-2 text-base font-semibold">{day(date, "EEEE, MMMM d")}</h2>
          <ul className="space-y-2">
            {sessions.filter((s) => s.sessionDate === date).map((s) => (
              <SessionRow key={s.id} session={s} athletes={data.athletes} organizationName={data.organizations.length > 1 ? data.organizations.find((o) => o.id === s.organizationId)?.name : undefined} />
            ))}
          </ul>
        </section>
      ))}
      {data && sessions.length < data.sessions.length && (
        <Button variant="outline" className="h-11 w-full" onClick={() => setAll(true)}>Show all {data.sessions.length} sessions</Button>
      )}
    </div>
  );
}
