import { useState } from "react";
import { Link } from "wouter";
import { MoreVertical } from "lucide-react";
import { SESSION_CANCEL_NOTE_MAX, type CoachSessionView } from "@shared/training-sessions";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { day } from "@/lib/session-format";
import { useCancelSession, useDeleteSession } from "@/lib/training-sessions-api";

/** Edit, cancel or delete one session (M5, M6). Shows nothing when none is possible. */
export function SessionActionsMenu({ session: s, onDeleted }: { session: CoachSessionView; onDeleted?: () => void }) {
  const { toast } = useToast();
  const cancel = useCancelSession();
  const remove = useDeleteSession();
  const { confirm, ConfirmationComponent } = useConfirmation();
  const [cancelling, setCancelling] = useState(false);
  const [note, setNote] = useState("");
  const canChange = s.status !== "cancelled" && !s.ended;
  const canDelete = !s.everBooked && !s.programId;
  if (!canChange && !canDelete) return null;

  const run = (action: Promise<unknown>, done: string, failed: string) =>
    action.then(() => { toast({ title: done }); return true; }, (err: Error) => { toast({ title: failed, description: err.message, variant: "destructive" }); return false; });

  const emailed = (s.bookedCount > 0 || s.waitingRequests > 0) && s.status === "published"; // families never heard of a draft
  const requested = s.waitingRequests > 0 && `${s.waitingRequests} ${s.waitingRequests === 1 ? "family" : "families"} requested it. The requests are declined, and the families are told by email. `;
  const booked = s.bookedCount > 0 && `${s.bookedCount} ${s.bookedCount === 1 ? "athlete is" : "athletes are"} booked. ${emailed ? "Families with a verified email address are told by email." : "This is a draft, so no email is sent."} `;
  const confirmCancel = () => {
    setCancelling(false);
    run(cancel.mutateAsync({ id: s.id, note }), "Session cancelled", "Session not cancelled");
  };
  const askDelete = () => confirm({
    title: `Delete ${s.name} on ${day(s.sessionDate, "EEEE, MMMM d")}?`,
    description: "No athlete was ever booked on it. This cannot be undone.",
    confirmText: "Delete session",
    cancelText: "Keep session",
    onConfirm: () => run(remove.mutateAsync(s.id), "Session deleted", "Session not deleted").then((deleted) => { if (deleted) onDeleted?.(); }),
  });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`Actions for ${s.name}`}><MoreVertical className="h-5 w-5" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canChange && <DropdownMenuItem asChild><Link href={`/sessions/${s.id}/edit`}>Edit</Link></DropdownMenuItem>}
          {canChange && <DropdownMenuItem onSelect={() => { setNote(""); setCancelling(true); }}>Cancel session</DropdownMenuItem>}
          {canDelete && <DropdownMenuItem onSelect={askDelete}>Delete session</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {ConfirmationComponent}
      <Dialog open={cancelling} onOpenChange={setCancelling}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel {s.name} on {day(s.sessionDate, "EEEE, MMMM d")}?</DialogTitle>
            <DialogDescription>{booked}{requested}The session stays in the list as cancelled. This cannot be undone.</DialogDescription>
          </DialogHeader>
          {emailed && (
            <div className="space-y-2">
              <Label htmlFor="cancel-note">Line for the email (optional)</Label>
              <Input id="cancel-note" value={note} maxLength={SESSION_CANCEL_NOTE_MAX} onChange={(e) => setNote(e.target.value)} aria-describedby="cancel-note-help" autoComplete="off" />
              <p id="cancel-note-help" className="text-sm text-muted-foreground">Logistics only, such as the reason. Every family reads it: no names and nothing about health.</p>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelling(false)}>Keep session</Button>
            <Button variant="destructive" onClick={confirmCancel}>Cancel session</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
