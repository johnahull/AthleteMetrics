import { useState } from "react";
import { Link } from "wouter";
import type { BookingOverride } from "@shared/session-bookings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { useRosterMutations } from "@/lib/session-roster-api";
import { AthleteList } from "./AthleteList";

export const WARNING: Record<BookingOverride, string> = {
  over_capacity: "The session is full.",
  wrong_level: "The athlete fits none of the levels of this session on that date.",
  paused: "The athlete is paused.",
  no_parent_email: "The athlete is a minor with no parent email on file.",
};

interface Props { sessionId: string; organizationId: string; bookedIds: string[] }

function AthletePicker({ sessionId, organizationId, bookedIds, onDone }: Props & { onDone: () => void }) {
  const { toast } = useToast();
  const { add } = useRosterMutations(sessionId);
  const [refusal, setRefusal] = useState<{ athlete: { athleteId: string; name: string }; message: string; code?: string; warnings?: BookingOverride[] } | null>(null);

  const submit = (athlete: { athleteId: string; name: string }, accept: BookingOverride[]) => add.mutate({ athleteId: athlete.athleteId, accept }, {
    onSuccess: () => { toast({ title: `${athlete.name} added` }); onDone(); },
    onError: (error) => setRefusal({ athlete, message: error.message, code: (error as ApiError).details?.code, warnings: (error as ApiError).details?.warnings }),
  });

  if (refusal) {
    return (
      <div className="space-y-4">
        <Alert variant={refusal.warnings ? "default" : "destructive"}>
          <AlertDescription>
            <p className="font-medium">{refusal.athlete.name}</p>
            {refusal.warnings ? refusal.warnings.map((w) => <p key={w}>{WARNING[w]}</p>) : <p>{refusal.message}</p>}
          </AlertDescription>
        </Alert>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" className="h-11" onClick={() => setRefusal(null)}>Back to the list</Button>
          {refusal.code === "needs_age_group" && <Button asChild className="h-11"><Link href={`/athletes/${refusal.athlete.athleteId}`}>Open profile</Link></Button>}
          {refusal.warnings && <Button className="h-11" disabled={add.isPending} onClick={() => submit(refusal.athlete, refusal.warnings!)}>Add anyway</Button>}
        </div>
      </div>
    );
  }

  return <AthleteList organizationId={organizationId} excludedIds={bookedIds} disabled={add.isPending} onChoose={(a) => submit(a, [])} />;
}

/** Adds an athlete to one session, before, during or after it (R4, A4, B13) */
export function AddAthleteDialog({ emailNote, ...props }: Props & { emailNote: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button className="h-11">Add athlete</Button></DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add athlete</DialogTitle>
          <DialogDescription>Members of this organization who are not on this session, also coaches and admins. {emailNote}</DialogDescription>
        </DialogHeader>
        <AthletePicker {...props} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
