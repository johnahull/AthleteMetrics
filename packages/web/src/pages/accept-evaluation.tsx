import { useMutation, useQuery } from "@tanstack/react-query";
import type { EvaluationInvitationView } from "@shared/evaluation-requests";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiClient, type ApiError } from "@/lib/api";

const statusOf = (error: Error | null) => (error as ApiError | null)?.status;

/** The link of a coach's invitation to an evaluation (AM-FEAT-038). Works signed out. Opening it changes nothing; only the button accepts. */
export default function AcceptEvaluation() {
  const token = new URLSearchParams(window.location.search).get("token");
  const found = useQuery<EvaluationInvitationView>({
    queryKey: ["accept-evaluation", token],
    queryFn: () => apiClient.post<EvaluationInvitationView>("/public/evaluation-invitations/lookup", { token }),
    enabled: !!token,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const accept = useMutation({ mutationFn: () => apiClient.post<EvaluationInvitationView>("/public/evaluation-invitations/accept", { token }) });

  const invitation = accept.data ?? found.data;
  const status = statusOf(accept.error) ?? statusOf(found.error);
  const time = invitation && (
    <div>
      <p className="break-words font-medium">{invitation.session}</p>
      <p>{invitation.when}</p>
    </div>
  );
  const [title, content] = !token || status === 404 ? ["This link does not work", <p>The invitation has expired or was withdrawn. Contact the organization that invited you.</p>]
    : status === 409 ? ["This time is no longer available", <p>Nothing was booked. Contact the organization that invited you for another time.</p>]
    : found.isError ? ["Your invitation", <Alert variant="destructive"><AlertDescription>This page could not be loaded. Wait a few minutes and try again.</AlertDescription></Alert>]
    : !invitation ? ["Your invitation", <p role="status" className="text-muted-foreground">Loading...</p>]
    : invitation.status === "invited" ? ["Your invitation", (
      <>
        <p className="break-words">{invitation.organization} invites you to an evaluation:</p>
        {time}
        <p>{invitation.payment === "waived" ? "There is nothing to pay." : "You pay after you accept."} The time is not held for you until you accept.</p>
        <p>You can accept until {invitation.until}.</p>
        {accept.isError && <Alert variant="destructive"><AlertDescription>The invitation is not accepted. Try again in a few minutes.</AlertDescription></Alert>}
        <Button className="h-12 w-full" disabled={accept.isPending} onClick={() => accept.mutate()}>Accept the invitation</Button>
        <p className="text-sm text-muted-foreground">Not you, or not interested? Close this page, and nothing happens.</p>
      </>
    )]
    : invitation.status === "booked" ? ["Your evaluation is booked", (
      <>
        {time}
        <p className="break-words">
          {invitation.emailed === false ? `${invitation.organization} sends you an email with the place. The one to set up your account could not be sent. Contact ${invitation.organization}.`
            : `${invitation.organization} sends you an email with the place, and one to set up your account.`}
        </p>
      </>
    )]
    : ["Invitation accepted", (
      <>
        {time}
        {!invitation.until ? (
          <p className="break-words">The evaluation is not booked yet, and the time is no longer held for you. Contact {invitation.organization} to ask if it is still free.</p>
        ) : invitation.status === "awaiting_consent" ? (
          <p className="break-words">
            {invitation.emailed === false ? `The athlete is under 13, and the email that asks for parental consent could not be sent. Contact ${invitation.organization} to get it.`
              : `The athlete is under 13, so we sent you an email that asks for parental consent. No email? Contact ${invitation.organization}.`} The evaluation is booked after you give it. The time is held for you until {invitation.until}.
          </p>
        ) : invitation.payment === "waived" ? (
          <p className="break-words">There is nothing to pay. It is booked once {invitation.organization} confirms it. The time is held for you until {invitation.until}.</p>
        ) : (
          <>
            <p className="break-words">It is booked once {invitation.organization} has your payment. The time is held for you until {invitation.until}.</p>
            {invitation.next?.message && <p className="whitespace-pre-line break-words">{invitation.next.message}</p>}
            {/* noreferrer: this page's address holds the token */}
            {invitation.next?.url && <Button asChild className="h-12 w-full"><a href={invitation.next.url} target="_blank" rel="noopener noreferrer">Pay for the evaluation</a></Button>}
          </>
        )}
      </>
    )];

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <Card className="w-full max-w-md">
        <CardHeader><CardTitle role="heading" aria-level={1} className="break-words text-2xl">{title}</CardTitle></CardHeader>
        <CardContent aria-live="polite" className="space-y-4">{content}</CardContent>
      </Card>
    </main>
  );
}
