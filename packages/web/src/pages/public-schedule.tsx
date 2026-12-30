import { useState } from "react";
import { Link, useParams } from "wouter";
import type { PublicScheduleSession } from "@shared/public-schedule";
import { PhoneLink } from "@/components/sessions/PhoneLink";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { usePublicSchedule } from "@/lib/public-schedule-api";
import { clock, day, levelsText, zoneNote } from "@/lib/session-format";
import { AVAILABILITY } from "./my-sessions-schedule";

const FIRST = 30;
const signInTo = (path: string) => `/login?redirect=${encodeURIComponent(path)}`;

function SessionRow({ session: s, slug, messageFull, signedIn }: { session: PublicScheduleSession; slug: string; messageFull: string; signedIn: boolean }) {
  const path = `/my-sessions/${s.id}`;
  return (
    <li className="space-y-1 rounded-lg border bg-white p-4">
      <p className="text-sm text-muted-foreground">{clock(s.startTime)} – {clock(s.endTime)}{zoneNote(s.timeZone)}</p>
      <p className="break-words font-medium">{signedIn ? <Link href={path} className="underline underline-offset-4">{s.name}</Link> : s.name}</p>
      {s.focus && <p className="break-words text-sm">{s.focus}</p>}
      <p className="break-words text-sm text-muted-foreground">{levelsText(s.levels)} · {s.area}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Badge variant={s.availability === "full" || s.availability === "unavailable" ? "secondary" : "outline"}>{s.availability === "request" ? "Open" : AVAILABILITY[s.availability]}</Badge>
        {s.availability === "request" && (
          <Button asChild className="h-11"><Link href={`/schedule/${slug}/request/${s.id}`}>Request<span className="sr-only"> {s.name}</span></Link></Button>
        )}
        {s.availability === "open" && (
          <Button asChild className="h-11">
            <Link href={signedIn ? path : signInTo(path)}>{signedIn ? "Sign up" : "Sign in to sign up"}<span className="sr-only"> {s.name}</span></Link>
          </Button>
        )}
      </div>
      {s.availability === "full" && <p className="break-words text-sm">{messageFull}</p>}
    </li>
  );
}

/** An organization's schedule for anyone with the link (AM-FEAT-038, P1-P6). Signing up needs an account. */
export default function PublicSchedule() {
  const { slug } = useParams<{ slug: string }>();
  const { user } = useAuth();
  const { data, error } = usePublicSchedule(slug);
  const [all, setAll] = useState(false);

  if (!data) {
    return (
      <main className="mx-auto max-w-3xl p-4 sm:p-6">
        {!error ? <p role="status" className="text-muted-foreground">Loading schedule...</p>
          : (error as ApiError).status === 404 ? <Alert><AlertDescription>There is no schedule at this link. Ask your coach for the current one.</AlertDescription></Alert>
          : <Alert variant="destructive"><AlertDescription>The schedule could not be loaded. Wait a few minutes and try again.</AlertDescription></Alert>}
      </main>
    );
  }

  const { organization: org } = data;
  const sessions = data.sessions.slice(0, all ? undefined : FIRST);
  const days = [...new Set(sessions.map((s) => s.sessionDate))];
  return (
    <main className="mx-auto max-w-3xl p-4 sm:p-6">
      <header className="mb-6 space-y-2">
        <div className="flex items-center gap-3">
          {org.logoUrl && <img src={org.logoUrl} alt="" referrerPolicy="no-referrer" className="h-14 w-14 shrink-0 object-contain" />}
          <h1 className="min-w-0 break-words text-2xl font-semibold text-gray-900">{org.name}</h1>
        </div>
        {org.introSentence && <p className="break-words">{org.introSentence}</p>}
        {(org.websiteUrl || org.contactNumber) && (
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            {org.websiteUrl && <a href={org.websiteUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">Website</a>}
            {org.contactNumber && <PhoneLink phone={org.contactNumber} />}
          </p>
        )}
      </header>

      <div className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-4">
        <p className="min-w-0 break-words">{org.messageNewVisitor}</p>
        {org.evaluationUrl && <Button asChild variant="outline" className="h-11"><a href={org.evaluationUrl} target="_blank" rel="noopener noreferrer">Get started</a></Button>}
      </div>

      {sessions.length === 0 && <p className="break-words rounded-lg border border-dashed p-8 text-center text-muted-foreground">{org.messageEmpty}</p>}
      {days.map((date) => (
        <section key={date} className="mb-6">
          <h2 className="mb-2 text-base font-semibold">{day(date, "EEEE, MMMM d")}</h2>
          <ul className="space-y-2">
            {sessions.filter((s) => s.sessionDate === date).map((s) => <SessionRow key={s.id} session={s} slug={slug} messageFull={org.messageFull} signedIn={!!user} />)}
          </ul>
        </section>
      ))}
      {sessions.length < data.sessions.length && (
        <Button variant="outline" className="h-11 w-full" onClick={() => setAll(true)}>Show all {data.sessions.length} sessions</Button>
      )}

      <p className="mt-6 text-sm text-muted-foreground">
        {user ? <Link href="/my-sessions" className="font-medium underline underline-offset-4">My sessions</Link>
          : <>Already training with us? <Link href={signInTo("/my-sessions/schedule")} className="font-medium underline underline-offset-4">Sign in</Link> to see your sessions.</>}
      </p>
    </main>
  );
}
