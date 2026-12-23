import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { safetyInfoSchema, type SafetyInfoInput, type SessionAthleteView } from "@shared/session-athletes";
import { SESSION_PHONE_MAX, SESSION_TEXT_MAX } from "@shared/session-settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { useSessionAthleteMutations } from "@/lib/session-athletes-api";

type SafetyInfo = NonNullable<SessionAthleteView["safety"]>;
interface Props { organizationId: string; athleteId: string; safety: SafetyInfo }

/** Mounted when the dialog opens, so it keeps the values and updatedAt the user saw, also if newer ones load behind it */
function SafetyInfoForm({ organizationId, athleteId, safety, onDone }: Props & { onDone: () => void }) {
  const { toast } = useToast();
  const { saveSafetyInfo } = useSessionAthleteMutations(organizationId, athleteId);
  const [loadedAt] = useState(safety.updatedAt);
  const form = useForm<z.input<typeof safetyInfoSchema>, unknown, SafetyInfoInput>({
    resolver: zodResolver(safetyInfoSchema),
    defaultValues: {
      emergencyContactName: safety.emergencyContactName, emergencyContactPhone: safety.emergencyContactPhone,
    },
  });

  const onSubmit = async (values: SafetyInfoInput) => {
    try {
      await saveSafetyInfo.mutateAsync({ ...values, updatedAt: loadedAt });
      toast({ title: "Emergency contact saved" });
      onDone();
    } catch (error) {
      form.setError("root", { message: (error as Error).message });
    }
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-4">
        <FormField control={form.control} name="emergencyContactName" render={({ field }) => (
          <FormItem>
            <FormLabel>Emergency contact name</FormLabel>
            <FormControl><Input {...field} value={field.value ?? ""} maxLength={SESSION_TEXT_MAX} autoComplete="off" /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        <FormField control={form.control} name="emergencyContactPhone" render={({ field }) => (
          <FormItem>
            <FormLabel>Emergency contact phone</FormLabel>
            <FormControl><Input {...field} value={field.value ?? ""} type="tel" maxLength={SESSION_PHONE_MAX} autoComplete="off" /></FormControl>
            <FormMessage />
          </FormItem>
        )} />
        {form.formState.errors.root && (
          <Alert variant="destructive"><AlertDescription>{form.formState.errors.root.message}</AlertDescription></Alert>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
          <Button type="submit" disabled={saveSafetyInfo.isPending}>Save</Button>
        </DialogFooter>
      </form>
    </Form>
  );
}

/** Emergency contact of one athlete in one organization (AM-FEAT-038, R3, R7) */
export function SafetyInfoSection({ organizationId, athleteId, safety, hideHeading }: Props & { hideHeading?: boolean }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className={hideHeading ? "sr-only" : "font-medium"}>Emergency contact</h4>
        {safety.canEdit && (
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => setEditing(true)} aria-label="Edit emergency contact">Edit</Button>
        )}
      </div>
      <p className="text-sm break-words">
        {safety.emergencyContactPhone ? (
          <>
            {safety.emergencyContactName}{" "}
            <a className="text-primary underline underline-offset-2" href={`tel:${safety.emergencyContactPhone.replace(/[^\d+]/g, "")}`}>
              {safety.emergencyContactPhone}
            </a>
          </>
        ) : "No emergency contact"}
      </p>
      <p className="text-xs text-muted-foreground">Seen only by the athlete, a linked parent, and this organization's coaches and admins.</p>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Emergency contact</DialogTitle>
            <DialogDescription>For this organization's coaches to use at sessions.</DialogDescription>
          </DialogHeader>
          <SafetyInfoForm organizationId={organizationId} athleteId={athleteId} safety={safety} onDone={() => setEditing(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}
