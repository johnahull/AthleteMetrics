import { Link } from "wouter";
import { MoreVertical } from "lucide-react";
import type { CoachSessionView } from "@shared/training-sessions";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { day } from "@/lib/session-format";
import { useCancelSession, useDeleteSession } from "@/lib/training-sessions-api";

/** Edit, cancel or delete one session (M5, M6). Shows nothing when none is possible. */
export function SessionActionsMenu({ session: s, onDeleted }: { session: CoachSessionView; onDeleted?: () => void }) {
  const { toast } = useToast();
  const cancel = useCancelSession();
  const remove = useDeleteSession();
  const { confirm, ConfirmationComponent } = useConfirmation();
  const canChange = s.status !== "cancelled" && !s.ended;
  const canDelete = !s.everBooked && !s.programId;
  if (!canChange && !canDelete) return null;

  const run = (action: Promise<unknown>, done: string, failed: string) =>
    action.then(() => { toast({ title: done }); return true; }, (err: Error) => { toast({ title: failed, description: err.message, variant: "destructive" }); return false; });

  const askCancel = () => confirm({
    title: `Cancel ${s.name} on ${day(s.sessionDate, "EEEE, MMMM d")}?`,
    description: `${s.bookedCount === 0 ? "" : `${s.bookedCount} ${s.bookedCount === 1 ? "athlete is" : "athletes are"} booked. Tell them yourself: no email is sent. `}The session stays in the list as cancelled. This cannot be undone.`,
    confirmText: "Cancel session",
    cancelText: "Keep session",
    onConfirm: () => run(cancel.mutateAsync(s.id), "Session cancelled", "Session not cancelled"),
  });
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
          {canChange && <DropdownMenuItem onSelect={askCancel}>Cancel session</DropdownMenuItem>}
          {canDelete && <DropdownMenuItem onSelect={askDelete}>Delete session</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {ConfirmationComponent}
    </>
  );
}
