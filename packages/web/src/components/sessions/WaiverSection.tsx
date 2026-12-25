import { useId } from "react";
import { format } from "date-fns";
import type { SessionAthleteView } from "@shared/session-athletes";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { useSessionAthleteMutations } from "@/lib/session-athletes-api";

/** "Signed waiver on file" as one tick; unticking asks first. With a name in a list of athletes, for screen readers. */
export function WaiverTick({ organizationId, athleteId, version, onFile, disabled, name }: {
  organizationId: string; athleteId: string; version: number; onFile: boolean; disabled?: boolean; name?: string;
}) {
  const id = useId();
  const { toast } = useToast();
  const { setWaiver } = useSessionAthleteMutations(organizationId, athleteId);
  const { confirm, ConfirmationComponent } = useConfirmation();
  const save = (next: boolean) => setWaiver.mutate({ onFile: next, waiverVersion: version }, {
    onError: (error) => toast({ title: "Waiver not saved", description: error.message, variant: "destructive" }),
  });
  const askRemove = () => confirm({
    title: "Remove the waiver?",
    description: "It no longer counts as on file. Your name and the date are kept in the history.",
    confirmText: "Remove waiver",
    onConfirm: () => save(false),
  });

  return (
    <>
      <div className="flex min-h-11 items-center gap-3">
        <Checkbox
          id={id}
          className="h-5 w-5"
          checked={setWaiver.isPending ? setWaiver.variables.onFile : onFile}
          disabled={disabled || setWaiver.isPending}
          onCheckedChange={(next) => (next === true ? save(true) : askRemove())}
        />
        <Label htmlFor={id} className="py-2 leading-normal">
          Signed waiver on file (by a parent if under 18){name && <span className="sr-only"> {name}</span>}
        </Label>
      </div>
      {ConfirmationComponent}
    </>
  );
}

/** The waiver of one athlete in one organization (AM-FEAT-038, A3). The signed copy itself is kept elsewhere. */
export function WaiverSection({ organizationId, athleteId, coach }: {
  organizationId: string; athleteId: string; coach: NonNullable<SessionAthleteView["coach"]>;
}) {
  const { waiver } = coach;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">Waiver</h4>
        {!waiver.required && <span className="text-xs text-muted-foreground">Not required for check-in</span>}
      </div>
      <WaiverTick organizationId={organizationId} athleteId={athleteId} version={waiver.currentVersion} onFile={waiver.onFile} disabled={!coach.canEdit} />
      {waiver.markedAt && (
        <p className="text-sm text-muted-foreground">Marked by {waiver.markedByName ?? "a former coach"} on {format(new Date(waiver.markedAt), "MMM d, yyyy")}</p>
      )}
      {waiver.signAgain && <p className="text-sm">The earlier waiver no longer counts. It must be signed again.</p>}
    </div>
  );
}
