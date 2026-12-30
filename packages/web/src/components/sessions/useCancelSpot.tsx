import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useToast } from "@/hooks/use-toast";
import { useFamilyBookingMutations } from "@/lib/family-sessions-api";
import { clock, day } from "@/lib/session-format";

interface Spot {
  bookingId: string;
  session: { name: string; sessionDate: string; startTime: string };
  /** Null when it is the viewer's own */
  athleteName: string | null;
  /** B12: the family cannot book it again */
  coachAssigned: boolean;
}

/** Asks, then gives up one spot */
export function useCancelSpot(onCancelled?: () => void) {
  const { toast } = useToast();
  const { cancel } = useFamilyBookingMutations();
  const { confirm, ConfirmationComponent } = useConfirmation();
  const cancelSpot = ({ bookingId, session, athleteName, coachAssigned }: Spot) => confirm({
    title: athleteName ? `Cancel the spot of ${athleteName}?` : "Cancel your spot?",
    description: `${session.name}, ${day(session.sessionDate, "EEEE, MMMM d")} at ${clock(session.startTime)}. ${coachAssigned ? "Only your coach can give the spot back." : "You can sign up again while there is room."}`,
    confirmText: "Cancel spot",
    cancelText: "Keep spot",
    onConfirm: () => cancel.mutate(bookingId, {
      onSuccess: () => { toast({ title: "Spot cancelled" }); onCancelled?.(); },
      onError: (error) => toast({ title: "Spot not cancelled", description: error.message, variant: "destructive" }),
    }),
  });
  return { cancelSpot, cancelling: cancel.isPending, ConfirmationComponent };
}
