import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { format } from "date-fns";
import { isAdultOn, waiverMarkSchema, type SessionAthleteView, type WaiverMarkInput } from "@shared/session-athletes";
import { SESSION_TEXT_MAX } from "@shared/session-settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useSessionAthleteMutations } from "@/lib/session-athletes-api";
import { toCalendarDate } from "@/utils/date-utils";
import { localDateString } from "@/utils/sprint-runs";

type CoachView = NonNullable<SessionAthleteView["coach"]>;
interface Props { organizationId: string; athleteId: string; coach: CoachView }

const day = (value: string) => format(toCalendarDate(value)!, "MMM d, yyyy");

function MarkWaiverForm({ organizationId, athleteId, coach, onDone }: Props & { onDone: () => void }) {
  const { toast } = useToast();
  const { markWaiver } = useSessionAthleteMutations(organizationId, athleteId);
  const { currentVersion, oldestAcceptedVersion } = coach.waiver;
  const form = useForm<WaiverMarkInput>({
    resolver: zodResolver(waiverMarkSchema),
    defaultValues: { signerName: "", signedOn: "", waiverVersion: currentVersion, copyLocation: "", signedByGuardian: false },
  });
  const needsGuardian = !isAdultOn(coach, form.watch("signedOn") || localDateString());
  const versions = Array.from({ length: currentVersion - oldestAcceptedVersion + 1 }, (_, i) => currentVersion - i);

  const onSubmit = async (values: WaiverMarkInput) => {
    if (needsGuardian && !values.signedByGuardian) {
      form.setError("signedByGuardian", { message: "Confirm that a parent or guardian signed" });
      return;
    }
    try {
      await markWaiver.mutateAsync({ ...values, signedByGuardian: needsGuardian });
      toast({ title: "Waiver marked on file" });
      onDone();
    } catch (error) {
      form.setError("root", { message: (error as Error).message });
    }
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-4">
        <FormField control={form.control} name="signerName" render={({ field }) => (
          <FormItem>
            <FormLabel>Signer's name</FormLabel>
            <FormControl><Input {...field} maxLength={SESSION_TEXT_MAX} autoComplete="off" /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        <FormField control={form.control} name="signedOn" render={({ field }) => (
          <FormItem>
            <FormLabel>Date signed</FormLabel>
            <FormControl><Input {...field} type="date" /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        {needsGuardian && (
          <FormField control={form.control} name="signedByGuardian" render={({ field }) => (
            <FormItem>
              <div className="flex items-start gap-3">
                <FormControl><Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} className="mt-0.5" /></FormControl>
                <FormLabel className="leading-normal">The signer is the athlete's parent or guardian</FormLabel>
              </div>
              <FormMessage />
            </FormItem>
          )} />
        )}
        {versions.length > 1 && (
          <FormField control={form.control} name="waiverVersion" render={({ field }) => (
            <FormItem>
              <FormLabel>Waiver version</FormLabel>
              <Select value={String(field.value)} onValueChange={(v) => field.onChange(Number(v))}>
                <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                <SelectContent>
                  {versions.map((v) => <SelectItem key={v} value={String(v)}>{v === currentVersion ? `${v} (current)` : v}</SelectItem>)}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )} />
        )}
        <FormField control={form.control} name="copyLocation" render={({ field }) => (
          <FormItem>
            <FormLabel>Where the copy is kept</FormLabel>
            <FormControl><Input {...field} maxLength={SESSION_TEXT_MAX} placeholder="For example: Jotform, or the office binder" /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        {form.formState.errors.root && (
          <Alert variant="destructive"><AlertDescription>{form.formState.errors.root.message}</AlertDescription></Alert>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
          <Button type="submit" disabled={markWaiver.isPending}>Save waiver</Button>
        </DialogFooter>
      </form>
    </Form>
  );
}

/** Waiver on file or missing, the records behind it, and marking or voiding one (AM-FEAT-038, A3) */
export function WaiverSection({ organizationId, athleteId, coach }: Props) {
  const { toast } = useToast();
  const { voidWaiver } = useSessionAthleteMutations(organizationId, athleteId);
  const [marking, setMarking] = useState(false);
  const { waiver } = coach;

  const onVoid = (id: string) => voidWaiver.mutate(id, {
    onSuccess: () => toast({ title: "Waiver voided" }),
    onError: (error) => toast({ title: "Waiver not voided", description: error.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">Waiver</h4>
        <Badge variant={waiver.onFile ? "outline" : "secondary"}>{waiver.onFile ? "On file" : "Missing"}</Badge>
        {!waiver.required && <span className="text-xs text-muted-foreground">Not required for check-in</span>}
        {coach.canEdit && <Button variant="outline" size="sm" className="ml-auto" onClick={() => setMarking(true)}>Mark waiver on file</Button>}
      </div>
      {waiver.records.length > 0 && (
        <ul className="divide-y text-sm">
          {waiver.records.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-2 py-2">
              <div className="min-w-0 break-words">
                <p className={r.voidedAt ? "text-muted-foreground line-through" : undefined}>
                  Version {r.waiverVersion}, signed by {r.signerName} on {day(r.signedOn)}
                </p>
                <p className="text-muted-foreground">Copy: {r.copyLocation}</p>
                <p className="text-xs text-muted-foreground">
                  Marked by {r.markedByName ?? "a former coach"} on {format(new Date(r.createdAt), "MMM d, yyyy")}
                </p>
                {r.voidedAt && (
                  <p className="text-xs text-muted-foreground">
                    Voided by {r.voidedByName ?? "a former coach"} on {format(new Date(r.voidedAt), "MMM d, yyyy")}
                  </p>
                )}
                {!r.voidedAt && !r.signedByGuardian && !isAdultOn(coach, r.signedOn) && (
                  <p className="text-xs text-muted-foreground">Signed by the athlete as a minor, so it does not count. A parent or guardian must sign.</p>
                )}
                {!r.voidedAt && r.waiverVersion < waiver.oldestAcceptedVersion && (
                  <p className="text-xs text-muted-foreground">This version is no longer accepted. The waiver must be signed again.</p>
                )}
              </div>
              {coach.canEdit && !r.voidedAt && (
                <ConfirmationDialog
                  title="Void this waiver?"
                  description="It no longer counts as on file. The record stays in the list, with your name and the date."
                  confirmText="Void waiver"
                  onConfirm={() => onVoid(r.id)}
                >
                  <Button variant="ghost" size="sm" aria-label={`Void waiver signed by ${r.signerName}`}>Void</Button>
                </ConfirmationDialog>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={marking} onOpenChange={setMarking}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Mark waiver on file</DialogTitle>
            <DialogDescription>Check the signed copy first. The current waiver is version {waiver.currentVersion}.</DialogDescription>
          </DialogHeader>
          <MarkWaiverForm organizationId={organizationId} athleteId={athleteId} coach={coach} onDone={() => setMarking(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}
