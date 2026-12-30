import { useMutation } from "@tanstack/react-query";
import type { BookingReply } from "@shared/session-bookings";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api";

interface Props {
  /** The session, date and athlete, for a screen reader */
  what: string;
  reply: BookingReply | null;
  /** Yes or No; any other session: Yes or cancel */
  programDate: boolean;
  /** Resolves or fails after the page shows what the server has */
  save: (reply: BookingReply) => Promise<unknown>;
  onCancel: () => void;
  cancelling: boolean;
}

/** Is the athlete coming to this one date? One tap saves; the result is said in place. */
export function ReplyButtons({ what, reply, programDate, save, onCancel, cancelling }: Props) {
  const answer = useMutation({ mutationFn: save });
  const disabled = answer.isPending || cancelling;
  const choice = (value: BookingReply, text: string) => (
    <Button className="h-11 whitespace-normal" variant={reply === value ? "default" : "outline"} aria-pressed={reply === value} disabled={disabled} aria-label={`${text}: ${what}`} onClick={() => answer.mutate(value)}>{text}</Button>
  );
  return (
    <div className="w-full space-y-1">
      <p className="text-sm font-medium">Attending?</p>
      <div className="grid grid-cols-2 gap-2 sm:max-w-sm">
        {choice("yes", "Yes")}
        {programDate ? choice("no", "No")
          : <Button className="h-11 whitespace-normal" variant="outline" disabled={disabled} aria-label={`Cancel my spot: ${what}`} onClick={onCancel}>Cancel my spot</Button>}
      </div>
      {answer.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {(answer.error as ApiError).details?.code === "time_changed" ? "This time changed. Check the new time and answer again." : "Not saved. Try again."}
        </p>
      ) : <p role="status" className="text-sm text-muted-foreground">{answer.isSuccess && "Saved"}</p>}
    </div>
  );
}
