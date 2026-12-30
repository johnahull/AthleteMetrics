import { Link, useLocation, useParams } from "wouter";
import { ChevronLeft, MapPin } from "lucide-react";
import type { FamilyAthlete, FamilyOrganization, FamilyPlace, FamilySession } from "@shared/family-sessions";
import { sessionCalendarEntry } from "@shared/session-calendar";
import { AddToCalendar } from "@/components/sessions/AddToCalendar";
import { FamilySessionsError } from "@/components/sessions/FamilySessionsError";
import { PhoneLink } from "@/components/sessions/PhoneLink";
import { ReplyButtons } from "@/components/sessions/ReplyButtons";
import { SafetyInfoSection } from "@/components/sessions/SafetyInfoSection";
import { useCancelSpot } from "@/components/sessions/useCancelSpot";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { useFamilyBookingMutations, useFamilySession, useSaveReply } from "@/lib/family-sessions-api";
import { useSessionInfo } from "@/lib/session-athletes-api";
import { clock, day, FAMILY_REPLY, levelsText, zoneNote } from "@/lib/session-format";
import { AVAILABILITY } from "./my-sessions-schedule";

/** R7: asked after booking, only of someone who may write it, until there is one */
function EmergencyContactPrompt({ athlete, organizationId }: { athlete: FamilyAthlete; organizationId: string }) {
  const { data } = useSessionInfo(athlete.id);
  const safety = data?.organizations.find((o) => o.organizationId === organizationId)?.safety;
  if (!safety?.canEdit || safety.emergencyContactPhone) return null;
  return (
    <div className="rounded-lg border bg-white p-4">
      <h3 className="mb-2 break-words font-medium">{athlete.isSelf ? "Add your emergency contact" : `Add an emergency contact for ${athlete.name}`}</h3>
      <SafetyInfoSection organizationId={organizationId} athleteId={athlete.id} safety={safety} hideHeading />
    </div>
  );
}

function AthletePlace({ place, athlete, session, organization }: { place: FamilyPlace; athlete: FamilyAthlete; session: FamilySession; organization: FamilyOrganization }) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const { book } = useFamilyBookingMutations();
  // Away from here: the family may not see a hidden session any more
  const { cancelSpot, cancelling, ConfirmationComponent } = useCancelSpot(() => navigate("/my-sessions"));
  const saveReply = useSaveReply();
  const { bookingId, refusal } = place;
  const unanswered = session.programDate && place.canReply && !place.reply;

  const onBook = () => book.mutate({ sessionId: session.id, athleteId: athlete.id }, {
    onSuccess: () => toast({ title: athlete.isSelf ? "You are signed up" : `${athlete.name} is signed up` }),
    onError: (error) => toast({ title: "Not signed up", description: error.message, variant: "destructive" }),
  });

  return (
    <li className="space-y-2 rounded-lg border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words font-medium">{athlete.name}</p>
          {bookingId ? !unanswered && <Badge>{place.reply ? FAMILY_REPLY[place.reply] : "Signed up"}</Badge> : session.availability !== "cancelled" && refusal && (
            <p className="text-sm text-muted-foreground">{refusal.code === "full" ? "Not signed up" : refusal.message}</p>
          )}
        </div>
        {!bookingId && !refusal && session.availability === "open" && (
          <Button className="h-11" disabled={book.isPending} onClick={onBook}>{athlete.isSelf ? "Sign up" : `Sign up ${athlete.name}`}</Button>
        )}
      </div>
      {bookingId && place.canReply && (
        <ReplyButtons what={`${session.name}, ${day(session.sessionDate, "MMMM d")}, ${athlete.name}`} reply={place.reply} programDate={session.programDate} cancelling={cancelling}
          save={(reply) => saveReply({ bookingId, startsAt: session.startsAt }, reply)}
          onCancel={() => cancelSpot({ bookingId, session, athleteName: athlete.isSelf ? null : athlete.name, coachAssigned: session.availability !== "open" && session.availability !== "full" })} />
      )}
      {place.needsWaiver && (
        <p className="text-sm">
          No waiver on file.{" "}
          {organization.waiverUrl
            ? <a href={organization.waiverUrl} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-4">Sign the waiver</a>
            : "Ask your coach for it before the session."}
        </p>
      )}
      {ConfirmationComponent}
    </li>
  );
}

/** One session for a family: sign up, answer or cancel per athlete, then the address, calendar, waiver and emergency contact (AM-FEAT-038) */
export default function MySession() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useFamilySession(id);
  const session = data?.sessions[0];
  const organization = data?.organizations[0];
  const notFound = (error as ApiError | null)?.status === 404;

  const back = (
    <Button asChild variant="ghost" className="mb-2 h-11 px-2"><Link href="/my-sessions/schedule"><ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />All sessions</Link></Button>
  );
  if (notFound || !session || !organization) {
    return (
      <div className="mx-auto max-w-3xl p-4 sm:p-6">
        {back}
        {notFound ? <Alert><AlertDescription>This session was not found. It may have changed, or it is not open to your account. Contact your coach if you need help.</AlertDescription></Alert>
          : error ? <FamilySessionsError error={error} />
          : <p role="status" className="text-muted-foreground">Loading session...</p>}
      </div>
    );
  }

  const athlete = (athleteId: string) => data.athletes.find((a) => a.id === athleteId)!;
  const booked = session.places.filter((p) => p.bookingId);
  const inCalendar = booked.length > 0 && session.availability !== "cancelled" && Date.parse(session.endsAt) > Date.now();

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      {back}
      <h1 className="break-words text-2xl font-semibold text-gray-900">{session.name}</h1>
      <p className="mt-1">{day(session.sessionDate, "EEEE, MMMM d")}, {clock(session.startTime)} – {clock(session.endTime)}{zoneNote(session.timeZone)}</p>
      <p className="break-words text-muted-foreground">{organization.name} · {levelsText(session.levels)} · {session.area}</p>
      {session.focus && <p className="mt-2 break-words">{session.focus}</p>}
      <Badge className="mt-2" variant={session.availability === "cancelled" ? "destructive" : "outline"}>{AVAILABILITY[session.availability]}</Badge>

      {session.availability === "full" && booked.length < session.places.length && (
        <Alert className="mt-4"><AlertDescription className="whitespace-pre-line break-words">{organization.messageFull}</AlertDescription></Alert>
      )}

      {(session.address || session.mapUrl) && (
        <div className="mt-4 rounded-lg border bg-white p-4">
          {session.address && <p className="mb-2 break-words font-medium">{session.address}</p>}
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" className="h-11">
              <a href={session.mapUrl ?? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(session.address!)}`} target="_blank" rel="noopener noreferrer"><MapPin className="mr-2 h-4 w-4" aria-hidden="true" />Map</a>
            </Button>
          </div>
        </div>
      )}

      {inCalendar && <div className="mt-4"><AddToCalendar id={session.id} entry={sessionCalendarEntry(session)} /></div>}

      <h2 className="sr-only">Who is attending</h2>
      <ul className="my-4 space-y-2">
        {session.places.map((p) => <AthletePlace key={p.athleteId} place={p} athlete={athlete(p.athleteId)} session={session} organization={organization} />)}
      </ul>
      {booked.map((p) => <EmergencyContactPrompt key={p.athleteId} athlete={athlete(p.athleteId)} organizationId={session.organizationId} />)}

      {organization.contactNumber && <p className="mt-4 text-sm text-muted-foreground">Questions? Contact {organization.name}: <PhoneLink phone={organization.contactNumber} /></p>}
    </div>
  );
}
