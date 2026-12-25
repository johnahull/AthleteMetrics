import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiClient, type ApiError } from "@/lib/api";

interface Spot { athlete: string; session: string; when: string }
const isDead = (error: Error | null) => (error as ApiError | null)?.status === 404;

/** The cancel link in a session email (AM-FEAT-038, F3). Works signed out. Opening it changes nothing; only the button cancels. */
export default function CancelBooking() {
  const token = new URLSearchParams(window.location.search).get("token");
  const spot = useQuery<Spot>({
    queryKey: ["session-cancel-link", token],
    queryFn: () => apiClient.post<Spot>("/public/session-cancel/lookup", { token }),
    enabled: !!token,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const cancel = useMutation({ mutationFn: () => apiClient.post("/public/session-cancel", { token }) });

  const [title, content] = cancel.isSuccess ? ["Spot cancelled", <p>{spot.data?.athlete} is no longer booked. You can close this page.</p>]
    : !token || isDead(spot.error) || isDead(cancel.error) ? ["This link does not work", <p>The spot may be cancelled already, or the session has started. Contact your coach if you need help.</p>]
    : spot.isError ? ["Cancel a spot", <Alert variant="destructive"><AlertDescription>This page could not be loaded. Wait a few minutes and try again.</AlertDescription></Alert>]
    : !spot.data ? ["Cancel a spot", <p role="status" className="text-muted-foreground">Loading...</p>]
    : [`Cancel ${spot.data.athlete}'s spot?`, (
      <>
        <div>
          <p className="break-words font-medium">{spot.data.session}</p>
          <p>{spot.data.when}</p>
        </div>
        {cancel.isError && <Alert variant="destructive"><AlertDescription>The spot is not cancelled. Try again in a few minutes.</AlertDescription></Alert>}
        <Button variant="destructive" className="h-12 w-full" disabled={cancel.isPending} onClick={() => cancel.mutate()}>Cancel this spot</Button>
        <p className="text-sm text-muted-foreground">To keep the spot, close this page.</p>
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
