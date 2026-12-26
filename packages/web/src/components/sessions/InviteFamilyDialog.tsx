import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { EVALUATION_EMAIL_MAX, EVALUATION_INVITE_HOURS, EVALUATION_NAME_MAX, evaluationInvitationSchema, type EvaluationInvitationInput } from "@shared/evaluation-requests";
import type { CoachSessionView } from "@shared/training-sessions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { useInviteFamily } from "@/lib/evaluation-requests-api";
import { InputField, RadioField } from "./form-fields";

function InviteForm({ session, onDone }: { session: CoachSessionView; onDone: () => void }) {
  const { toast } = useToast();
  const invite = useInviteFamily(session.id);
  // Under 18 a parent accepts, from 18 the athlete does. In high school both are possible.
  const relationByLevel = session.levels.includes("high_school") || session.levels.length > 1 ? undefined : session.levels[0] === "adult" ? "self" : "parent";
  const form = useForm<z.input<typeof evaluationInvitationSchema>, unknown, EvaluationInvitationInput>({
    resolver: zodResolver(evaluationInvitationSchema),
    defaultValues: { relation: relationByLevel, parentFirstName: "", parentLastName: "", contactEmail: "", athleteFirstName: "", athleteLastName: "", birthDate: "" },
  });
  const { control } = form;
  const relation = form.watch("relation");
  const refusal = (invite.error as ApiError | null)?.details;
  const matches: string[] | undefined = refusal?.matches;
  const wrongLevel = refusal?.code === "wrong_level";
  const { wrongLevel: levelConfirmed } = invite.variables ?? {}; // the question about a member comes after the one about the level
  const send = (extra: Pick<EvaluationInvitationInput, "newAthlete" | "wrongLevel"> = {}) => form.handleSubmit((values) => invite.mutate({ ...values, ...extra }, {
    onSuccess: () => { toast({ title: "Invitation sent", description: "Nothing is booked until the family accepts. You can see and withdraw it under Requests." }); onDone(); },
  }));

  return (
    <Form {...form}>
      {/* A change after a question asks it again */}
      <form onSubmit={send()} onChange={() => { if (invite.isError) invite.reset(); }} noValidate>
        <fieldset disabled={invite.isPending} className="min-w-0 space-y-4">
          <RadioField
            control={control} name="relation" label="Who gets the invitation?"
            options={[{ value: "parent", label: "A parent or guardian (athlete under 18)" }, { value: "self", label: "The athlete (18 or over)" }]}
            onChange={() => invite.reset()}
          />
          {relation === "parent" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <InputField control={control} name="parentFirstName" label="Parent's first name" maxLength={EVALUATION_NAME_MAX} autoComplete="off" />
              <InputField control={control} name="parentLastName" label="Parent's last name" maxLength={EVALUATION_NAME_MAX} autoComplete="off" />
            </div>
          )}
          <InputField control={control} name="contactEmail" label={relation === "parent" ? "Parent's email" : relation === "self" ? "Athlete's email" : "Email"} type="email" maxLength={EVALUATION_EMAIL_MAX} autoComplete="off" />
          <div className="grid gap-4 sm:grid-cols-2">
            <InputField control={control} name="athleteFirstName" label="Athlete's first name" maxLength={EVALUATION_NAME_MAX} autoComplete="off" />
            <InputField control={control} name="athleteLastName" label="Athlete's last name" maxLength={EVALUATION_NAME_MAX} autoComplete="off" />
          </div>
          <InputField control={control} name="birthDate" label="Athlete's date of birth" type="date" />
          <RadioField
            control={control} name="payment" label="What does the family pay?"
            options={[{ value: "link", label: "Send the payment link after they accept" }, { value: "waived", label: "Nothing, the payment is waived" }]}
          />
          {invite.isError && (
            <Alert variant={matches || wrongLevel ? "default" : "destructive"}>
              <AlertDescription>
                {matches ? <>
                  <p>These members may be the same athlete: {matches.join(", ")}.</p>
                  <p>Close this and use Add athlete for a member. An invitation makes a new athlete.</p>
                </> : invite.error.message}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={onDone}>Close</Button>
            {matches ? <Button type="button" className="h-11" onClick={send({ newAthlete: true, wrongLevel: levelConfirmed })}>Invite as a new athlete</Button>
              : wrongLevel ? <Button type="button" className="h-11" onClick={send({ wrongLevel: true })}>Invite anyway</Button>
              : <Button type="submit" className="h-11">Send invitation</Button>}
          </DialogFooter>
        </fieldset>
      </form>
    </Form>
  );
}

/** A coach invites a family without an account to an evaluation slot (AM-FEAT-038) */
export function InviteFamilyDialog({ session }: { session: CoachSessionView }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="outline" className="h-11">Invite a family</Button></DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Invite a family to this evaluation</DialogTitle>
          <DialogDescription>They get one email and can accept within {EVALUATION_INVITE_HOURS} hours, at most until the session starts. The place is not held before that.</DialogDescription>
        </DialogHeader>
        <InviteForm session={session} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
