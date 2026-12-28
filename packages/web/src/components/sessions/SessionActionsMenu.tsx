import { useState } from "react";
import { Link } from "wouter";
import { MoreVertical } from "lucide-react";
import { sessionCalendarEntry } from "@shared/session-calendar";
import type { CoachSessionView } from "@shared/training-sessions";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { day } from "@/lib/session-format";
import { useCancelSession, useDeleteSession } from "@/lib/training-sessions-api";
import { CalendarMenuItems } from "./AddToCalendar";
import { CancelNote } from "./change-dialog";
import { AddDatesDialog, CancelDatesDialog } from "./RepeatDialogs";

/** Add to a calendar, edit, cancel or delete one session (M5, M6), cancel several dates of its repeat or add some. Shows nothing when none is possible. */
export function SessionActionsMenu({ session: s, onDeleted }: { session: CoachSessionView; onDeleted?: () => void }) {
  const { toast } = useToast();
  const cancel = useCancelSession();
  const remove = useDeleteSession();
  const { confirm, ConfirmationComponent } = useConfirmation();
  const [cancelling, setCancelling] = useState(false);
  const [open, setOpen] = useState<"cancel" | "add" | null>(null);
  const [note, setNote] = useState("");
  const canChange = s.status !== "cancelled" && !s.ended;
  const canDelete = !s.everBooked && !s.programId;
  const canAdd = !s.programId && (canChange || !!s.repeatId);
  if (!canChange && !canDelete && !canAdd) return null;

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
          {canChange && <CalendarMenuItems id={s.id} entry={sessionCalendarEntry({ ...s, area: s.location.publicArea, address: s.location.address, mapUrl: s.location.mapUrl })} />}
          {canChange && <DropdownMenuItem onSelect={() => { setNote(""); setCancelling(true); }}>Cancel session</DropdownMenuItem>}
          {canChange && s.repeatId && <DropdownMenuItem onSelect={() => setOpen("cancel")}>Cancel several dates</DropdownMenuItem>}
          {canAdd && <DropdownMenuItem onSelect={() => setOpen("add")}>Add more dates</DropdownMenuItem>}
          {canDelete && <DropdownMenuItem onSelect={askDelete}>Delete session</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {ConfirmationComponent}
      {open === "cancel" && <CancelDatesDialog session={s} onClose={() => setOpen(null)} />}
      {open === "add" && <AddDatesDialog session={s} onClose={() => setOpen(null)} />}
      <Dialog open={cancelling} onOpenChange={setCancelling}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel {s.name} on {day(s.sessionDate, "EEEE, MMMM d")}?</DialogTitle>
            <DialogDescription>{booked}{requested}The session stays in the list as cancelled. This cannot be undone.</DialogDescription>
          </DialogHeader>
          {emailed && <CancelNote note={note} onChange={setNote} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelling(false)}>Keep session</Button>
            <Button variant="destructive" onClick={confirmCancel}>Cancel session</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
