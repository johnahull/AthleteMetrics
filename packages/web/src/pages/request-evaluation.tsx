import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import type { z } from "zod";
import {
  EVALUATION_CONFIRM_HOURS, EVALUATION_EMAIL_MAX, EVALUATION_MAX_LIVE, EVALUATION_NAME_MAX, EVALUATION_SPORTS, evaluationRequestSchema, type EvaluationRequestInput,
} from "@shared/evaluation-requests";
import type { PublicScheduleSession } from "@shared/public-schedule";
import { SESSION_PHONE_MAX } from "@shared/session-settings";
import { InputField, RadioField } from "@/components/sessions/form-fields";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiClient, type ApiError } from "@/lib/api";
import { usePublicSchedule } from "@/lib/public-schedule-api";
import { clock, day, levelsText, zoneNote } from "@/lib/session-format";

type FormInput = z.input<typeof evaluationRequestSchema>;

function Sent({ email, organization }: { email: string; organization: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []); // the button that had the focus is gone
  return (
    <section className="space-y-2 rounded-lg border bg-white p-4">
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-hidden">Check your email</h2>
      <p className="break-words">We sent a link to {email}. The request is not sent to {organization} until you open the link and confirm it, within {EVALUATION_CONFIRM_HOURS} hours.</p>
      <p className="text-sm text-muted-foreground">No email? Look in your spam folder and check the address. With {EVALUATION_MAX_LIVE} requests waiting already, we send no more.</p>
    </section>
  );
}

function RequestForm({ sessionId, organization, ...props }: { sessionId: string; organization: string; asksInjury: boolean }) {
  const [asksInjury] = useState(props.asksInjury); // a refetch must not change the form while it is filled in
  const form = useForm<FormInput, unknown, EvaluationRequestInput>({
    resolver: zodResolver(evaluationRequestSchema),
    defaultValues: { sessionId, parentFirstName: "", parentLastName: "", athleteFirstName: "", athleteLastName: "", birthDate: "", contactEmail: "", contactPhone: "", ...(!asksInjury && { injuryAnswer: null }) },
  });
  const { control } = form;
  const send = useMutation({ mutationFn: (values: EvaluationRequestInput) => apiClient.post("/public/evaluation-requests", values) });
  const relation = form.watch("relation");
  if (send.isSuccess) return <Sent email={send.variables.contactEmail} organization={organization} />;

  const self = relation === "self";
  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit((values) => send.mutate(values))} noValidate>
        <fieldset disabled={send.isPending} className="min-w-0 space-y-6 rounded-lg border bg-white p-4">
          <RadioField
            control={control} name="relation" label="Who is the evaluation for?"
            options={[{ value: "parent", label: "My child, who is under 18" }, { value: "self", label: "Myself. I am 18 or over" }]}
          />
          {relation === "parent" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <InputField control={control} name="parentFirstName" label="Your first name" maxLength={EVALUATION_NAME_MAX} autoComplete="given-name" />
              <InputField control={control} name="parentLastName" label="Your last name" maxLength={EVALUATION_NAME_MAX} autoComplete="family-name" />
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <InputField control={control} name="athleteFirstName" label={self ? "Your first name" : "Athlete's first name"} maxLength={EVALUATION_NAME_MAX} autoComplete={self ? "given-name" : "off"} />
            <InputField control={control} name="athleteLastName" label={self ? "Your last name" : "Athlete's last name"} maxLength={EVALUATION_NAME_MAX} autoComplete={self ? "family-name" : "off"} />
          </div>
          <InputField control={control} name="birthDate" label={self ? "Your date of birth" : "Athlete's date of birth"} type="date" />
          <FormField control={control} name="sport" render={({ field }) => (
            <FormItem>
              <FormLabel>Sport</FormLabel>
              <Select value={field.value ?? ""} onValueChange={field.onChange} disabled={send.isPending}>
                <FormControl><SelectTrigger ref={field.ref} onBlur={field.onBlur}><SelectValue placeholder="Choose a sport" /></SelectTrigger></FormControl>
                <SelectContent>{EVALUATION_SPORTS.map((sport) => <SelectItem key={sport} value={sport}>{sport}</SelectItem>)}</SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )} />
          {asksInjury && <RadioField
            control={control} name="injuryAnswer" label={self ? "Are you injured, or not cleared by a doctor for sport?" : "Is the athlete injured, or not cleared by a doctor for sport?"}
            options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }, { value: "not_sure", label: "Not sure" }]}
            description="Only the coaches and admins see this answer. Tell them any details in person."
          />}
          <div className="grid gap-4 sm:grid-cols-2">
            <InputField control={control} name="contactEmail" label="Email" type="email" maxLength={EVALUATION_EMAIL_MAX} autoComplete="email" />
            <InputField control={control} name="contactPhone" label="Phone" type="tel" maxLength={SESSION_PHONE_MAX} autoComplete="tel" />
          </div>
          {send.isError && <Alert variant="destructive"><AlertDescription>{send.error.message}</AlertDescription></Alert>}
          <Button type="submit" className="h-12 w-full">Send request</Button>
          <p className="text-sm text-muted-foreground">
            These details go to {organization}, so they can answer the request. See the <Link href="/privacy" className="underline underline-offset-4">privacy policy</Link>.
          </p>
        </fieldset>
      </form>
    </Form>
  );
}

const Slot = ({ session: s }: { session: PublicScheduleSession }) => (
  <div>
    <p className="break-words font-medium">{s.name}</p>
    <p>{day(s.sessionDate, "EEEE, MMMM d")}, {clock(s.startTime)} – {clock(s.endTime)}{zoneNote(s.timeZone)}</p>
    <p className="break-words text-sm text-muted-foreground">{levelsText(s.levels)} · {s.area}</p>
  </div>
);

/** A family without an account asks for an evaluation (AM-FEAT-038) */
export default function RequestEvaluation() {
  const { slug, sessionId } = useParams<{ slug: string; sessionId: string }>();
  const { data, error } = usePublicSchedule(slug);
  // Kept while the form is open: a refetch must not take away what the family typed. The server checks again.
  const opened = useRef<PublicScheduleSession>(undefined);
  opened.current ??= data?.sessions.find((s) => s.id === sessionId && s.availability === "request");
  const session = opened.current;

  return (
    <main className="mx-auto max-w-2xl space-y-6 p-4 sm:p-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold text-gray-900">Request an evaluation</h1>
        {data && <p className="break-words">{data.organization.name}</p>}
        {session && <Slot session={session} />}
      </header>
      {data && session ? <RequestForm sessionId={session.id} organization={data.organization.name} asksInjury={data.organization.evaluationAsksInjury} />
        : !data && !error ? <p role="status" className="text-muted-foreground">Loading...</p>
        : !data && (error as ApiError).status !== 404 ? <Alert variant="destructive"><AlertDescription>This page could not be loaded. Wait a few minutes and try again.</AlertDescription></Alert>
        : <Alert><AlertDescription>This time is no longer available.</AlertDescription></Alert>}
      <p><Link href={`/schedule/${slug}`} className="text-sm font-medium underline underline-offset-4">See other times</Link></p>
    </main>
  );
}
