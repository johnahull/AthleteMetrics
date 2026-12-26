import { useMutation, useQuery } from "@tanstack/react-query";
import type { EvaluationRequestLinkView } from "@shared/evaluation-requests";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiClient, type ApiError } from "@/lib/api";

const statusOf = (error: Error | null) => (error as ApiError | null)?.status;

/** The confirm link of an evaluation request (AM-FEAT-038). Works signed out. Opening it changes nothing; only the button confirms. */
export default function ConfirmRequest() {
  const token = new URLSearchParams(window.location.search).get("token");
  const found = useQuery<EvaluationRequestLinkView>({
    queryKey: ["confirm-request", token],
    queryFn: () => apiClient.post<EvaluationRequestLinkView>("/public/evaluation-requests/lookup", { token }),
    enabled: !!token,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const confirm = useMutation({ mutationFn: () => apiClient.post<EvaluationRequestLinkView>("/public/evaluation-requests/confirm", { token }) });

  const request = confirm.data ?? found.data;
  const status = statusOf(confirm.error) ?? statusOf(found.error);
  const time = request && (
    <div>
      <p className="break-words font-medium">{request.session}</p>
      <p>{request.when}</p>
    </div>
  );
  const [title, content] = !token || status === 404 ? ["This link does not work", <p>It works for 48 hours, and only for your latest request. Request a time on the schedule again.</p>]
    : status === 409 ? ["This time is no longer available", <p>Your request was not sent. Choose another time on the schedule.</p>]
    : found.isError ? ["Confirm your request", <Alert variant="destructive"><AlertDescription>This page could not be loaded. Wait a few minutes and try again.</AlertDescription></Alert>]
    : !request ? ["Confirm your request", <p role="status" className="text-muted-foreground">Loading...</p>]
    : request.confirmed ? ["Request sent", (
      <>
        {time}
        <p className="break-words">{request.organization} has your request. It is not booked yet: the coach answers first.</p>
        {request.next?.message && <p className="whitespace-pre-line break-words">{request.next.message}</p>}
        {/* noreferrer: this page's address holds the token */}
        {request.next?.url && <Button asChild className="h-12 w-full"><a href={request.next.url} target="_blank" rel="noopener noreferrer">Next step</a></Button>}
      </>
    )]
    : ["Confirm your request", (
      <>
        <p className="break-words">An evaluation with {request.organization}:</p>
        {time}
        {confirm.isError && <Alert variant="destructive"><AlertDescription>The request is not confirmed. Try again in a few minutes.</AlertDescription></Alert>}
        <Button className="h-12 w-full" disabled={confirm.isPending} onClick={() => confirm.mutate()}>Confirm the request</Button>
        <p className="text-sm text-muted-foreground">Not you? Close this page. The request is then deleted.</p>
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
