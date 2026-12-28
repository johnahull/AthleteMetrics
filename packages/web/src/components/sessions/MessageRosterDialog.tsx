import { useRef, useState } from "react";
import { Link } from "wouter";
import { SESSION_MESSAGE_MAX } from "@shared/session-bookings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { useMessageRoster } from "@/lib/session-roster-api";

const sentText = (athletes: number) =>
  (athletes === 1 ? "The family of 1 athlete gets it by email." : `The families of ${athletes} athletes get it by email.`);

const Names = ({ names }: { names: string[] }) => <ul className="mt-1 list-disc pl-5">{names.map((name, i) => <li key={i} className="break-words">{name}</li>)}</ul>;

/**
 * A coach emails the families of everyone booked on one session (AM-FEAT-038, E10). Keep it mounted and only change
 * canSend: the roster reloads every minute, and an open dialog holds the draft and the names of who was not reached.
 */
export function MessageRosterDialog({ sessionId, canSend }: { sessionId: string; canSend: boolean }) {
  const { toast } = useToast();
  const send = useMessageRoster(sessionId);
  const [open, setOpen] = useState(false);
  // Both kept while the dialog is closed. An answer can get lost, so the same text always goes out with the id of its first try.
  const [text, setText] = useState("");
  const tried = useRef(new Map<string, string>());
  const refusal = (send.error as ApiError | null)?.details;

  const reset = () => { send.reset(); setText(""); tried.current.clear(); };
  const change = (next: boolean) => {
    if (send.isPending) return;
    setOpen(next);
    if (!next && send.isSuccess) reset();
  };
  const submit = () => {
    const message = text.trim();
    const messageId = tried.current.get(message) ?? crypto.randomUUID();
    tried.current.set(message, messageId);
    send.mutate({ messageId, message }, {
      onSuccess: ({ athletes, unreachable }) => {
        if (unreachable.length > 0) return; // listed until the coach closes the dialog
        toast({ title: "Message sent", description: sentText(athletes) });
        setOpen(false);
        reset();
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={change}>
      {canSend && <DialogTrigger asChild><Button variant="outline" className="h-11">Message roster</Button></DialogTrigger>}
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Message the roster</DialogTitle>
          <DialogDescription>One email for each athlete booked on this session, so a parent of two gets two. Families will see your email address, and their replies go to it.</DialogDescription>
        </DialogHeader>
        {send.data?.unreachable.length ? (
          <>
            <div role="status" className="space-y-3 text-sm">
              <p>{sentText(send.data.athletes)}</p>
              <div>
                <p className="font-medium">Not reached, so tell them another way:</p>
                <Names names={send.data.unreachable} />
              </div>
              <p className="text-muted-foreground">They have no verified email address, or left the organization. For an athlete under 18, a parent's address is needed.</p>
            </div>
            <DialogFooter><Button className="h-11" autoFocus onClick={() => change(false)}>Done</Button></DialogFooter>
          </>
        ) : (
          <>
            <div className="space-y-2">
              <Label htmlFor="roster-message">Message</Label>
              <Textarea
                id="roster-message" rows={6} value={text} maxLength={SESSION_MESSAGE_MAX} disabled={send.isPending} aria-describedby="roster-message-help"
                onChange={(e) => { setText(e.target.value); if (send.isError) send.reset(); }}
              />
              <div className="flex items-start justify-between gap-4 text-sm text-muted-foreground">
                <p id="roster-message-help">Logistics only. No names or medical details: everyone gets the same text.</p>
                <p className="shrink-0">{text.length} of {SESSION_MESSAGE_MAX}</p>
              </div>
            </div>
            {send.isError && (
              <Alert variant="destructive">
                <AlertDescription>
                  <p>{send.error.message}</p>
                  {refusal?.unreachable && <Names names={refusal.unreachable} />}
                  {refusal?.code === "sender_unverified" && <p>Use <Link href="/profile" className="underline underline-offset-4">Send Verification Email</Link> on your profile.</p>}
                </AlertDescription>
              </Alert>
            )}
            <DialogFooter className="gap-2">
              <Button variant="outline" className="h-11" disabled={send.isPending} onClick={() => change(false)}>Cancel</Button>
              <Button className="h-11" disabled={send.isPending || !text.trim()} onClick={submit}>{send.isPending ? "Sending..." : "Send message"}</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
