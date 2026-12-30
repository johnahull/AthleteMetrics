import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LinkedDate, LinkedDates } from "@shared/family-sessions";
import type { BookingReply } from "@shared/session-bookings";
import { ReplyButtons } from "@/components/sessions/ReplyButtons";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { apiClient, type ApiError } from "@/lib/api";
import { FAMILY_OUTCOME, FAMILY_REPLY } from "@/lib/session-format";

const isDead = (error: Error | null) => (error as ApiError | null)?.status === 404;
const NOT_CANCELLED = <Alert variant="destructive"><AlertDescription>The spot is not cancelled. Try again in a few minutes.</AlertDescription></Alert>;

/** One date of the email: its answer, or why there is none any more */
function DateBlock({ date: d, athlete, token }: { date: LinkedDate; athlete: string; token: string }) {
  const queryClient = useQueryClient();
  const { confirm, ConfirmationComponent } = useConfirmation();
  const queryKey = ["session-cancel-link", token];
  const cancel = useMutation({
    mutationFn: () => apiClient.post("/public/session-cancel", { token, bookingId: d.bookingId }),
    // It cannot be cancelled any more, for example because the session started: trying again does not help
    onError: (error) => isDead(error) && queryClient.invalidateQueries({ queryKey }),
  });
  const save = async (reply: BookingReply) => {
    try {
      await apiClient.post("/public/session-cancel/reply", { token, bookingId: d.bookingId, reply, startsAt: d.startsAt });
    } catch (error) {
      await queryClient.invalidateQueries({ queryKey }); // the session may have moved or started
      throw error;
    }
    queryClient.setQueryData<LinkedDates>(queryKey, (old) => old && { ...old, dates: old.dates.map((x) => (x.bookingId === d.bookingId ? { ...x, reply } : x)) });
  };
  const askCancel = () => confirm({
    title: `Cancel ${athlete}'s spot?`, description: `${d.session}, ${d.when}`, confirmText: "Cancel spot", cancelText: "Keep spot", onConfirm: () => cancel.mutate(),
  });
  return (
    <li className="space-y-2 rounded-lg border p-4">
      <div>
        <p className="break-words font-medium">{d.session}</p>
        <p className="text-sm">{d.when}</p>
      </div>
      {cancel.isSuccess ? <p>Spot cancelled</p>
        : d.canReply ? <ReplyButtons what={`${d.session}, ${d.when}`} reply={d.reply} programDate={d.programDate} save={save} onCancel={askCancel} cancelling={cancel.isPending} />
        : <p className="text-sm text-muted-foreground">{d.ended ? FAMILY_OUTCOME[d.ended] : `${d.reply ? FAMILY_REPLY[d.reply] : "No answer"}. This can no longer be changed here.`}</p>}
      {cancel.isError && !isDead(cancel.error) && NOT_CANCELLED}
      {ConfirmationComponent}
    </li>
  );
}

/**
 * The links in a session email (AM-FEAT-038, F3). Works signed out. Opening one changes nothing; only a button does.
 * /cancel-booking cancels one spot; /session-reply asks who is coming, for one date or for every date of a weekly email.
 * A program date cannot be cancelled, so an old cancel link of one asks the same.
 */
export default function CancelBooking() {
  const token = new URLSearchParams(window.location.search).get("token");
  const toCancel = window.location.pathname === "/cancel-booking";
  const link = useQuery<LinkedDates>({
    queryKey: ["session-cancel-link", token],
    queryFn: () => apiClient.post<LinkedDates>("/public/session-cancel/lookup", { token }),
    enabled: !!token,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const cancel = useMutation({ mutationFn: (bookingId: string) => apiClient.post("/public/session-cancel", { token, bookingId }) });
  const spot = toCancel && link.data?.dates.length === 1 && !link.data.dates[0].programDate ? link.data.dates[0] : undefined;

  const [title, content] = cancel.isSuccess ? ["Spot cancelled", <p>{link.data?.athlete} is no longer signed up. You can close this page.</p>]
    : !token || isDead(link.error) || isDead(cancel.error) ? ["This link does not work", <p>The spot may be cancelled already, or the session has started. Contact your coach if you need help.</p>]
    : !link.data ? [toCancel ? "Cancel a spot" : "Is the athlete attending?", link.isError
      ? <Alert variant="destructive"><AlertDescription>This page could not be loaded. Wait a few minutes and try again.</AlertDescription></Alert>
      : <p role="status" className="text-muted-foreground">Loading...</p>]
    : spot ? [`Cancel ${link.data.athlete}'s spot?`, (
      <>
        <div>
          <p className="break-words font-medium">{spot.session}</p>
          <p>{spot.when}</p>
        </div>
        {cancel.isError && NOT_CANCELLED}
        <Button variant="destructive" className="h-12 w-full" disabled={cancel.isPending} onClick={() => cancel.mutate(spot.bookingId)}>Cancel this spot</Button>
        <p className="text-sm text-muted-foreground">To keep the spot, close this page.</p>
      </>
    )]
    : [`Is ${link.data.athlete} attending?`, (
      <>
        <ul className="space-y-3">{link.data.dates.map((d) => <DateBlock key={d.bookingId} date={d} athlete={link.data.athlete} token={token} />)}</ul>
        <p className="text-sm text-muted-foreground">You can change an answer until the session starts.</p>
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
