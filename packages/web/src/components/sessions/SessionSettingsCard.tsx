import { useEffect, useState } from "react";
import { useForm, type Control } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { CalendarClock, Copy, Loader2, Save } from "lucide-react";
import {
  EVALUATION_HOLD_HOURS_MAX, EVALUATION_HOLD_HOURS_MIN, SESSION_LONG_TEXT_MAX, SESSION_PHONE_MAX, SESSION_SLUG_MAX, SESSION_TEXT_MAX, SESSION_URL_MAX, sessionSettingsSchema,
  type SessionSettingsInput, type SessionSettingsView,
} from "@shared/session-settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { publicScheduleUrl } from "@/lib/public-schedule-api";
import { isStale, useSaveSessionSettings, useSessionSettings } from "@/lib/session-settings-api";
import { TIMEZONES } from "@/lib/timezones";
import { InputField } from "./form-fields";
import { PublishWaiverVersion } from "./PublishWaiverVersion";

type FormInput = z.input<typeof sessionSettingsSchema>;
type FormControlType = Control<FormInput, unknown, SessionSettingsInput>;
type SwitchName = "sessionsEnabled" | "publicPageEnabled" | "evaluationAsksInjury" | "waiverRequired";
type TextName = Exclude<keyof FormInput, SwitchName | "timeZone" | "evaluationHoldHours">;

/** The settings the form edits: everything the API returns except the waiver versions and the time of the last save */
const formValues = ({ waiverCurrentVersion, waiverOldestAcceptedVersion, updatedAt, ...values }: SessionSettingsView): FormInput => values;

function SwitchField({ control, name, label, description }: { control: FormControlType; name: SwitchName; label: string; description: string }) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className="flex flex-row items-center justify-between gap-4 rounded-lg border p-4">
          <div className="grid gap-y-0.5">
            <FormLabel className="text-base">{label}</FormLabel>
            <FormDescription>{description}</FormDescription>
          </div>
          <FormControl>
            <Switch checked={field.value} onCheckedChange={field.onChange} />
          </FormControl>
        </FormItem>
      )}
    />
  );
}

function MultilineField({ control, name, label, description, maxLength }: {
  control: FormControlType; name: TextName; label: string; description: string; maxLength: number;
}) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Textarea {...field} value={field.value ?? ""} maxLength={maxLength} />
          </FormControl>
          <FormDescription>{description}</FormDescription>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** The saved link: what the form holds is not there yet */
function PublicLink({ url }: { url: string }) {
  const { toast } = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast({ title: "Link copied" });
    } catch {
      toast({ title: "Link not copied", description: "Select the link and copy it yourself.", variant: "destructive" });
    }
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-4">
      <a href={url} target="_blank" rel="noopener noreferrer" className="min-w-0 break-all text-sm font-medium underline underline-offset-4">{url}</a>
      <Button type="button" variant="outline" className="h-11" onClick={copy}><Copy className="mr-2 h-4 w-4" aria-hidden="true" />Copy link</Button>
    </div>
  );
}

function SettingsForm({ organizationId, settings }: { organizationId: string; settings: SessionSettingsView }) {
  const { toast } = useToast();
  const save = useSaveSessionSettings(organizationId);
  const form = useForm<FormInput, unknown, SessionSettingsInput>({
    resolver: zodResolver(sessionSettingsSchema),
    defaultValues: formValues(settings),
  });
  const { control } = form;
  // What the form was filled from. settings can be newer (a refetch or a publish), and saving with its updatedAt
  // would overwrite changes this form never showed.
  const [loaded, setLoaded] = useState(settings);

  // Not setError's shouldFocus: the fields are still disabled then, and a disabled field cannot take focus
  const slugError = form.formState.errors.publicSlug;
  useEffect(() => {
    if (!save.isPending && slugError?.type === "taken") form.setFocus("publicSlug");
  }, [save.isPending, slugError, form]);

  const onSubmit = async (values: SessionSettingsInput) => {
    try {
      const saved = await save.mutateAsync({ ...values, updatedAt: loaded.updatedAt });
      setLoaded(saved);
      form.reset(formValues(saved));
      toast({ title: "Session settings saved" });
    } catch (err) {
      const error = err as ApiError;
      if (isStale(error)) {
        form.setError("root", { message: error.message });
        return;
      }
      if (error.status === 409) {
        form.setError("publicSlug", { type: "taken", message: error.message });
        return;
      }
      toast({ title: "Session settings not saved", description: error.message, variant: "destructive" });
    }
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate>
        <fieldset disabled={save.isPending} className="min-w-0 space-y-8">
          <div className="space-y-4">
            <SwitchField control={control} name="sessionsEnabled" label="Sessions" description="Publish sessions and let athletes sign up. Separate from Events." />
            <FormField
              control={control}
              name="timeZone"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Time zone</FormLabel>
                  <Select value={field.value ?? ""} onValueChange={field.onChange} disabled={save.isPending}>
                    <FormControl>
                      <SelectTrigger ref={field.ref} onBlur={field.onBlur}>
                        <SelectValue placeholder="Choose a time zone" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {TIMEZONES.map((tz) => <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>)}
                      {/* A zone set through the API stays visible */}
                      {loaded.timeZone && !TIMEZONES.some((tz) => tz.value === loaded.timeZone) && (
                        <SelectItem value={loaded.timeZone}>{loaded.timeZone}</SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                  <FormDescription>Session times are shown in this time zone.</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <fieldset className="space-y-4">
            <legend className="text-base font-semibold">Public page</legend>
            <SwitchField control={control} name="publicPageEnabled" label="Public page" description="Show the schedule to people without an account. It needs Sessions on." />
            <InputField control={control} name="publicSlug" label="Link name" type="text" maxLength={SESSION_SLUG_MAX} description="The last part of your public link, for example big-time-athletes. Changing it breaks links you already shared." />
            {loaded.sessionsEnabled && loaded.publicPageEnabled && loaded.publicSlug && <PublicLink url={publicScheduleUrl(loaded.publicSlug)} />}
            <InputField control={control} name="introSentence" label="One sentence about you" type="text" maxLength={SESSION_TEXT_MAX} />
            <div className="grid gap-4 sm:grid-cols-2">
              <InputField control={control} name="websiteUrl" label="Website" type="url" maxLength={SESSION_URL_MAX} />
              <InputField control={control} name="contactNumber" label="Contact number" type="tel" maxLength={SESSION_PHONE_MAX} />
            </div>
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="text-base font-semibold">Messages</legend>
            <InputField control={control} name="messageNewVisitor" label="For new visitors" type="text" maxLength={SESSION_TEXT_MAX} />
            <InputField control={control} name="evaluationUrl" label="Evaluation link" type="url" maxLength={SESSION_URL_MAX} description="Where new visitors go to start." />
            <InputField control={control} name="messageFull" label="When a session is full" type="text" maxLength={SESSION_TEXT_MAX} />
            <InputField control={control} name="messageEmpty" label="When nothing is scheduled" type="text" maxLength={SESSION_TEXT_MAX} />
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="text-base font-semibold">Evaluation requests</legend>
            <p className="text-sm text-muted-foreground">For sessions that new families book by request on the public page.</p>
            <MultilineField control={control} name="messageAfterRequest" label="Message after a request" maxLength={SESSION_LONG_TEXT_MAX} description="The family sees this, and gets it by email, after they confirm the request. For example, ask them to fill in your application." />
            <InputField control={control} name="afterRequestUrl" label="Link after a request" type="url" maxLength={SESSION_URL_MAX} />
            <MultilineField control={control} name="messageAfterApproval" label="Message after approval" maxLength={SESSION_LONG_TEXT_MAX} description="Only for families whose request you approved." />
            <InputField control={control} name="paymentUrl" label="Payment link" type="url" maxLength={SESSION_URL_MAX} description="Goes with the message after approval. It is never on the public page." />
            <InputField control={control} name="evaluationHoldHours" label="Hours to pay" type="number" min={EVALUATION_HOLD_HOURS_MIN} max={EVALUATION_HOLD_HOURS_MAX} description={`An approved time is held this long for the family, at most until the session starts. From ${EVALUATION_HOLD_HOURS_MIN} to ${EVALUATION_HOLD_HOURS_MAX} hours. A change counts for later approvals.`} />
            <SwitchField control={control} name="evaluationAsksInjury" label="Ask about injuries" description="The request form asks if the athlete is injured or not cleared by a doctor. Off: the form does not ask, and you must ask the family yourself." />
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="text-base font-semibold">Waiver</legend>
            <SwitchField control={control} name="waiverRequired" label="Waiver required for check-in" description="An athlete without a waiver on file cannot be checked in." />
            <InputField control={control} name="waiverUrl" label="Waiver link" type="url" maxLength={SESSION_URL_MAX} />
            <PublishWaiverVersion organizationId={organizationId} currentVersion={settings.waiverCurrentVersion} oldestAcceptedVersion={settings.waiverOldestAcceptedVersion} />
          </fieldset>

          {form.formState.errors.root && (
            <Alert variant="destructive">
              <AlertDescription>{form.formState.errors.root.message}</AlertDescription>
            </Alert>
          )}

          <Button type="submit" className="w-full sm:w-auto" disabled={save.isPending}>
            {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Save session settings
          </Button>
        </fieldset>
      </form>
    </Form>
  );
}

/** Org admin settings for the session schedule and sign-up (AM-FEAT-038) */
export function SessionSettingsCard({ organizationId }: { organizationId: string }) {
  const { data: settings, isError } = useSessionSettings(organizationId);

  return (
    <Card data-testid="session-settings-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="h-5 w-5" />
          Session schedule
        </CardTitle>
        <CardDescription>
          Turn Sessions on to plan sessions, take attendance, pause athletes and mark waivers as a coach. Its athletes and their parents can then see and book the sessions you publish.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {settings ? (
          <SettingsForm key={organizationId} organizationId={organizationId} settings={settings} />
        ) : isError ? (
          <Alert variant="destructive">
            <AlertDescription>The session settings could not be loaded. Reload the page to try again.</AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="text-muted-foreground">Loading session settings...</p>
        )}
      </CardContent>
    </Card>
  );
}
