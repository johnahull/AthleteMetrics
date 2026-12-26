import { useState } from "react";
import { Link, Redirect } from "wouter";
import { format } from "date-fns";
import { ArrowLeft, Phone } from "lucide-react";
import { EVALUATION_REFUND_DAYS, type CoachEvaluationRequest, type CoachEvaluationRequests, type EvaluationOutcome, type EvaluationRefundCheck } from "@shared/evaluation-requests";
import type { BookingOverride } from "@shared/session-bookings";
import { WARNING } from "@/components/sessions/AddAthleteDialog";
import { CompleteRequestDialog } from "@/components/sessions/CompleteRequestDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useTemplateOrganizationId } from "@/hooks/use-template-organization";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useEvaluationAnswers, useEvaluationRequests } from "@/lib/evaluation-requests-api";
import { canManageEvent } from "@/lib/event-permissions";
import { clock, day, instantIn, zoneNote } from "@/lib/session-format";

const STATUS: Record<CoachEvaluationRequest["status"], string> = {
  invited: "Invited", requested: "New", awaiting_payment: "Waiting for payment", awaiting_consent: "Waiting for parental consent", booked: "Booked", declined: "Declined", expired: "Expired",
};
const CONSENT = {
  waiting: "The parent got an email that asks for consent. You can book when it is confirmed.",
  confirmed: "The parent gave consent. Book the evaluation now.",
  refused: "The parent refused consent, so this athlete cannot be booked.",
};
const PAYMENT = { paid: "Paid", waived: "Waived" };
const INJURY = { yes: "Yes", not_sure: "Not sure", no: "No" };
const isOpen = (r: CoachEvaluationRequest) => r.status === "invited" || r.status === "requested" || r.status === "awaiting_payment" || r.status === "awaiting_consent";

function RequestCard({ request: r, busy, onApprove, onDecline, onComplete, onSendConsent, onBook }: {
  request: CoachEvaluationRequest; busy: boolean; onApprove: () => void; onDecline: () => void; onComplete: () => void; onSendConsent: () => void; onBook: () => void;
}) {
  const open = isOpen(r);
  // An accepted invitation with nothing to pay, whose athlete may be a member or needs a call first
  const coachChooses = r.status === "awaiting_payment" && r.payment === "waived";
  const callFirst = r.injuryAnswer === "yes" || r.injuryAnswer === "not_sure";
  return (
    <li className="space-y-3 rounded-lg border bg-white p-4">
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          {day(r.sessionDate, "EEEE, MMMM d")}, {clock(r.startTime)} – {clock(r.endTime)}{zoneNote(r.timeZone)} · <Link href={`/sessions/${r.sessionId}`} className="underline underline-offset-4">{r.sessionName}</Link>
        </p>
        <h3 className="break-words text-lg font-medium">{r.athleteName}</h3>
        <div className="flex flex-wrap gap-1">
          <Badge variant={r.status === "requested" ? "default" : "secondary"}>{coachChooses ? "Accepted" : STATUS[r.status]}</Badge>
          {open && callFirst && <Badge variant="destructive"><Phone className="mr-1 h-3 w-3" aria-hidden="true" />Call first</Badge>}
          {r.payment && <Badge variant="outline">{PAYMENT[r.payment]}</Badge>}
        </div>
      </div>
      <div className="space-y-1 break-words text-sm">
        <p>Born {day(r.birthDate, "MMM d, yyyy")}{r.sport && ` · ${r.sport}`}</p>
        {r.injuryAnswer && <p>Injured or not cleared by a doctor: {INJURY[r.injuryAnswer]}</p>}
        {open && !r.sport && <p>A coach invited this family, so the injury question was not asked. Ask it before the evaluation.</p>}
        <p>{r.parentName ? `Parent: ${r.parentName}` : r.sport ? "Asked for themself" : "Adult athlete"}</p>
        <p className="flex flex-wrap gap-x-4">
          {r.contactPhone && <a href={`tel:${r.contactPhone}`} className="inline-flex min-h-11 items-center underline underline-offset-4">{r.contactPhone}</a>}
          <a href={`mailto:${r.contactEmail}`} className="inline-flex min-h-11 min-w-0 items-center break-all underline underline-offset-4">{r.contactEmail}</a>
        </p>
        {open && r.holdUntil && (new Date(r.holdUntil) > new Date()
          ? <p className="font-medium">{r.status === "invited" ? "Can be accepted until" : "Held until"} {instantIn(r.holdUntil, r.timeZone, true)}{zoneNote(r.timeZone)}</p>
          : <p className="font-medium">The time for this family is over, so another one can get the place. You can still book until the session starts, while a place is free.</p>)}
        {coachChooses && (
          <p>
            The family accepted and pays nothing.
            {callFirst && " In a request of their own they said that the athlete is injured or may not be cleared by a doctor, so call them first."}
            {r.matches.length > 0 && " A member may be the same athlete."} Choose who the athlete is to book the evaluation.
          </p>
        )}
        {r.consent && <p>{CONSENT[r.consent]}</p>}
      </div>
      {open && (
        <div className="flex flex-wrap gap-2">
          {r.status === "requested" && <Button className="h-11" disabled={busy} onClick={onApprove}>Approve</Button>}
          {r.status === "awaiting_payment" && <Button className="h-11" disabled={busy} onClick={onComplete}>{coachChooses ? "Choose the athlete" : "Mark paid or waived"}</Button>}
          {r.consent === "waiting" && <Button variant="outline" className="h-11" disabled={busy} onClick={onSendConsent}>Send consent email again</Button>}
          {r.consent === "confirmed" && <Button className="h-11" disabled={busy} onClick={onBook}>Book</Button>}
          <Button variant="outline" className="h-11" disabled={busy} onClick={onDecline}>{r.status === "invited" ? "Withdraw" : "Decline"}</Button>
        </div>
      )}
      {r.athleteId && <Link href={`/athletes/${r.athleteId}`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">Open profile</Link>}
    </li>
  );
}

/** The accounts and requests are gone, so this is all that is left to refund by */
function Refunds({ refunds, busy, onDismiss }: { refunds: EvaluationRefundCheck[]; busy: boolean; onDismiss: (r: EvaluationRefundCheck) => void }) {
  return (
    <section className="mb-8" aria-labelledby="refunds">
      <h2 id="refunds" className="mb-1 text-base font-semibold">Refunds to check</h2>
      <p className="mb-2 text-sm text-muted-foreground">The parent did not give consent, so the athlete's account and the request were deleted. Refund what the family paid, then dismiss the note. It is deleted {EVALUATION_REFUND_DAYS} days after the payment was marked.</p>
      <ul className="space-y-3">
        {refunds.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-4 text-sm">
            <div className="min-w-0 space-y-1">
              <a href={`mailto:${r.contactEmail}`} className="inline-flex min-h-11 items-center break-all underline underline-offset-4">{r.contactEmail}</a>
              <p className="flex flex-wrap items-center gap-2"><Badge variant="outline">{PAYMENT[r.payment]}</Badge>Marked on {format(new Date(r.markedAt), "MMM d, yyyy")}</p>
            </div>
            <Button variant="outline" className="h-11" disabled={busy} aria-label={`Dismiss the note about ${r.contactEmail}`} onClick={() => onDismiss(r)}>Dismiss</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Requests({ requests, refunds, holdHours, organizationId }: CoachEvaluationRequests & { organizationId: string }) {
  const { toast } = useToast();
  const { confirm, ConfirmationComponent } = useConfirmation();
  const { approve, decline, sendConsent, book, dismissRefund } = useEvaluationAnswers();
  const [completing, setCompleting] = useState<CoachEvaluationRequest | null>(null);
  const busy = approve.isPending || decline.isPending || sendConsent.isPending || book.isPending || dismissRefund.isPending;
  const failed = (title: string) => (error: Error) => toast({ title, description: error.message, variant: "destructive" });

  const askApprove = (r: CoachEvaluationRequest) => confirm({
    title: `Approve ${r.athleteName}?`,
    description: `The family gets an email with your message and the payment link, and has ${holdHours} hours to pay, at most until the session starts. When the session is full, the other requests for it are declined by email.`,
    confirmText: "Approve", cancelText: "Not now", variant: "default",
    onConfirm: () => approve.mutate(r.id, { onSuccess: () => toast({ title: "Request approved" }), onError: failed("Request not approved") }),
  });
  const askDecline = (r: CoachEvaluationRequest) => confirm(r.status === "invited" ? {
    title: `Withdraw the invitation of ${r.athleteName}?`,
    description: "The link stops working. The family gets no email about it.",
    confirmText: "Withdraw invitation", cancelText: "Not now",
    onConfirm: () => decline.mutate(r.id, { onSuccess: () => toast({ title: "Invitation withdrawn" }), onError: failed("Invitation not withdrawn") }),
  } : {
    title: `Decline ${r.athleteName}?`,
    description: "The family gets an email with a link to your other times. This cannot be undone.",
    confirmText: "Decline request", cancelText: "Not now",
    onConfirm: () => decline.mutate(r.id, { onSuccess: () => toast({ title: "Request declined" }), onError: failed("Request not declined") }),
  });
  const askDismiss = (r: EvaluationRefundCheck) => confirm({
    title: "Dismiss this note?",
    description: `The address ${r.contactEmail} is deleted from AthleteMetrics. Refund the family first if they paid.`,
    confirmText: "Dismiss", cancelText: "Not now",
    onConfirm: () => dismissRefund.mutate(r.id, { onSuccess: () => toast({ title: "Note dismissed" }), onError: failed("Note not dismissed") }),
  });
  const tell = ({ status, emailed }: EvaluationOutcome) => {
    setCompleting(null);
    const consent = status === "awaiting_consent";
    toast({
      title: consent ? "Waiting for parental consent" : "Evaluation booked",
      ...(emailed && { description: consent ? "The parent got an email that asks for it." : "The invitation was sent." }),
      ...(emailed === false && {
        description: consent ? "The consent email could not be sent. Try again from the request." : "The invitation could not be sent. An organization admin can send it again on the organization page after 7 days, when it has expired.",
        variant: "destructive" as const,
      }),
    });
  };

  const bookAfterConsent = (r: CoachEvaluationRequest, accept: BookingOverride[] = []) => book.mutate({ id: r.id, accept }, {
    onSuccess: tell,
    onError: (error) => {
      const warnings: BookingOverride[] | undefined = (error as ApiError).details?.warnings;
      if (!warnings) return failed("Evaluation not booked")(error);
      confirm({
        title: `Book ${r.athleteName}?`,
        description: warnings.map((w) => WARNING[w]).join(" "),
        confirmText: "Book anyway", cancelText: "Not now", variant: "default",
        onConfirm: () => bookAfterConsent(r, warnings),
      });
    },
  });

  const list = (items: CoachEvaluationRequest[]) => (
    <ul className="space-y-3">
      {items.map((r) => (
        <RequestCard key={r.id} request={r} busy={busy} onApprove={() => askApprove(r)} onDecline={() => askDecline(r)} onComplete={() => setCompleting(r)}
          onSendConsent={() => sendConsent.mutate(r.id, { onSuccess: tell, onError: failed("Consent email not sent") })}
          onBook={() => bookAfterConsent(r)} />
      ))}
    </ul>
  );
  const open = requests.filter(isOpen);
  const closed = requests.filter((r) => !isOpen(r)).reverse();
  return (
    <>
      {refunds.length > 0 && <Refunds refunds={refunds} busy={busy} onDismiss={askDismiss} />}
      <section className="mb-8" aria-label="Open requests">
        {open.length > 0 ? list(open) : <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No requests wait for you.</p>}
      </section>
      {closed.length > 0 && (
        <section>
          <h2 className="mb-1 text-base font-semibold">Closed</h2>
          <p className="mb-2 text-sm text-muted-foreground">Declined and expired ones are deleted within 30 days, booked ones leave this list 30 days after the session.</p>
          {list(closed)}
        </section>
      )}
      <CompleteRequestDialog request={completing} organizationId={organizationId} onDone={tell} onClose={() => setCompleting(null)} />
      {ConfirmationComponent}
    </>
  );
}

/** Families who asked for an evaluation, for the coach to answer (AM-FEAT-038) */
export default function SessionRequests() {
  const { user, userOrganizations } = useAuth();
  const organizationId = useTemplateOrganizationId();
  const allowed = canManageEvent(user, userOrganizations, { organizationId });
  const { data, error } = useEvaluationRequests(allowed ? organizationId : null);

  if (!organizationId) return <p className="p-4 sm:p-6">Please select an organization to see its requests.</p>;
  if (!allowed) return <Redirect to="/" />;
  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <Link href="/sessions" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"><ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" />Sessions</Link>
      <h1 className="mb-4 text-2xl font-semibold text-gray-900">Evaluation requests</h1>
      {error ? (
        <Alert variant={(error as ApiError).status === 404 ? "default" : "destructive"}>
          <AlertDescription>
            {(error as ApiError).status === 404
              ? "Sessions is off for this organization. An organization admin can turn it on in Settings."
              : "The requests could not be loaded. Reload the page to try again."}
          </AlertDescription>
        </Alert>
      ) : !data ? <p role="status" className="text-muted-foreground">Loading requests...</p> : <Requests {...data} organizationId={organizationId} />}
    </div>
  );
}
