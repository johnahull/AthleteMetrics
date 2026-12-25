import { useState } from "react";
import type { BookingOverride } from "@shared/session-bookings";
import type { CoachEvaluationRequest, EvaluationCompleteInput, EvaluationOutcome } from "@shared/evaluation-requests";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { ApiError } from "@/lib/api";
import { useEvaluationAnswers } from "@/lib/evaluation-requests-api";
import { day } from "@/lib/session-format";
import { WARNING } from "./AddAthleteDialog";
import { AthleteList, type ChosenAthlete } from "./AthleteList";

const NEW = "new";
const OTHER = "other";

function Choice({ title, value, onChange, options }: { title: string; value: string; onChange: (value: string) => void; options: Array<{ value: string; label: string }> }) {
  return (
    <RadioGroup value={value} onValueChange={onChange} aria-label={title}>
      <p className="text-sm font-medium" aria-hidden="true">{title}</p>
      {options.map((o) => <label key={o.value} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm"><RadioGroupItem value={o.value} />{o.label}</label>)}
    </RadioGroup>
  );
}

function Steps({ request: r, organizationId, onDone, onClose }: { request: CoachEvaluationRequest; organizationId: string; onDone: (outcome: EvaluationOutcome) => void; onClose: () => void }) {
  const { complete } = useEvaluationAnswers();
  const [payment, setPayment] = useState<EvaluationCompleteInput["payment"] | "">(r.payment ?? ""); // set: the coach waived it when inviting
  // Nothing is preselected: who the athlete is, is the coach's decision
  const [who, setWho] = useState("");
  const [other, setOther] = useState<ChosenAthlete | null>(null);
  const [refusal, setRefusal] = useState<{ message: string; warnings?: BookingOverride[] } | null>(null);
  const athleteId = who === NEW ? null : who === OTHER ? other?.athleteId : who || undefined;

  const submit = (accept: BookingOverride[]) => complete.mutate({ id: r.id, payment: payment as EvaluationCompleteInput["payment"], athleteId: athleteId!, accept }, {
    onSuccess: onDone,
    onError: (error) => setRefusal({ message: error.message, warnings: (error as ApiError).details?.warnings }),
  });
  const choose = (value: string) => { setWho(value); setRefusal(null); };

  return (
    <>
      <div className="space-y-5">
        <Choice title="Payment" value={payment} onChange={(value) => setPayment(value as "paid" | "waived")} options={[{ value: "paid", label: "Paid" }, { value: "waived", label: "Waived" }]} />
        <Choice title="Who is the athlete?" value={who} onChange={choose} options={[
          ...r.matches.map((m) => ({ value: m.athleteId, label: `Member: ${m.name}${m.birthDate ? `, born ${day(m.birthDate, "MMM d, yyyy")}` : ", no date of birth"}` })),
          { value: OTHER, label: "Another member of this organization" },
          { value: NEW, label: `New athlete: ${r.athleteName}` },
        ]} />
        {who === OTHER && (other
          ? <p className="flex flex-wrap items-center gap-2 text-sm">{other.name}<Button variant="outline" size="sm" className="h-11" onClick={() => { setOther(null); setRefusal(null); }}>Change</Button></p>
          : <AthleteList organizationId={organizationId} onChoose={setOther} />)}
        {athleteId !== undefined && (
          <p className="text-sm text-muted-foreground">
            {who === NEW ? "Makes a paused athlete and invites the family. Under 13, the parent is asked for consent first. Start the athlete on the profile after the evaluation."
              : "Only books this athlete. The profile, the parent on file and the pause do not change."}
          </p>
        )}
        {refusal && (
          <Alert variant={refusal.warnings ? "default" : "destructive"}>
            <AlertDescription>{refusal.warnings ? refusal.warnings.map((w) => <p key={w}>{WARNING[w]}</p>) : refusal.message}</AlertDescription>
          </Alert>
        )}
      </div>
      <DialogFooter className="gap-2">
        <Button variant="outline" className="h-11" onClick={onClose}>Close</Button>
        <Button className="h-11" disabled={!payment || athleteId === undefined || complete.isPending} onClick={() => submit(refusal?.warnings ?? [])}>
          {refusal?.warnings ? "Book anyway" : "Book the evaluation"}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The payment is in: books the evaluation, for a new athlete or for a member the coach recognizes */
export function CompleteRequestDialog({ request, organizationId, onDone, onClose }: {
  request: CoachEvaluationRequest | null; organizationId: string; onDone: (outcome: EvaluationOutcome) => void; onClose: () => void;
}) {
  return (
    <Dialog open={!!request} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Book {request?.athleteName}</DialogTitle>
          <DialogDescription>
            {request?.payment === "waived" ? "You waived the payment when you invited the family." : "Check your payment page first: AthleteMetrics does not know whether the family paid."}
          </DialogDescription>
        </DialogHeader>
        {request && <Steps key={request.id} request={request} organizationId={organizationId} onDone={onDone} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
