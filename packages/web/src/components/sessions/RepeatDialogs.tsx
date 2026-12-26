import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { repeatPatternSchema, type RepeatChangePlan, type RepeatField, type RepeatPattern, type RepeatStayReason } from "@shared/session-repeats";
import { todayIn } from "@shared/session-athletes";
import { addDays, type CoachSessionView, type SessionUpdateInput } from "@shared/training-sessions";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/hooks/use-toast";
import { clock, day, zoneName } from "@/lib/session-format";
import { useCancelRepeat, useConfirmedChange, useExtendRepeat, useRepeat, useSessionLocations, useUpdateSession } from "@/lib/training-sessions-api";
import { CancelNote, ChangeDialog, Confirm, DateChecks, DateSection, longDay, Refusal } from "./change-dialog";
import { RepeatFields, useRepeatDates } from "./RepeatFields";

/** Changes to several dates of a repeating session (AM-FEAT-038, M3 and M5). Each is mounted while it is open. */

const EMAIL = "Families get one email, if their address is verified.";
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Can still be changed or cancelled */
export const isUpcoming = (s: CoachSessionView) => s.status !== "cancelled" && !s.ended;

const FIELD: Record<RepeatField, string> = { time: "day and time", location: "location", spots: "spots", name: "name", focus: "focus", booking: "who books", publish: "published" };
const STAYS: Record<RepeatStayReason, string> = {
  changed: "Keep their own value", requests: "Keep what a family requested", past: "Keep their time: the new one is already over",
};
const valueOf = (s: CoachSessionView, field: RepeatField, timeZone: string) => ({
  time: `${longDay(s.sessionDate)}, ${clock(s.startTime)} – ${clock(s.endTime)}${s.timeZone === timeZone ? "" : ` (${zoneName(s.timeZone)})`}`, location: s.location.publicArea, spots: String(s.spots), name: s.name, focus: s.focus ?? "none",
  booking: { open: "open", coach_assigned: "coach-assigned", request: "by request" }[s.bookingMode], publish: "",
})[field];

type Scope = "this" | "later" | "all";

/** M3: for which dates an edit counts. Mounted when the form is saved. */
export function RepeatChangeDialog({ session: s, values, onSaved, onClose }: {
  session: CoachSessionView; values: SessionUpdateInput; onSaved: (session: CoachSessionView) => void; onClose: () => void;
}) {
  const { toast } = useToast();
  const { data: dates } = useRepeat(s.id);
  const [scope, setScope] = useState<Scope>("this");
  const update = useUpdateSession();
  const change = useConfirmedChange<SessionUpdateInput & { scope: "later" | "all"; includeChanged: boolean }, RepeatChangePlan>(`/sessions/${s.id}/repeat/change`);
  const { plan } = change;
  const check = (includeChanged: boolean) => scope !== "this" && change.check({ ...values, scope, includeChanged });
  const next = () => {
    if (scope !== "this") return check(false);
    update.mutate({ ...values, id: s.id }, { onSuccess: (saved) => { toast({ title: "Session saved" }); onSaved(saved); } });
  };
  const stayText = (stay: RepeatChangePlan["stays"][number]) => {
    const own = dates?.find((d) => d.id === stay.sessionId);
    return `${longDay(stay.sessionDate)}, ${clock(stay.startTime)}: ${stay.fields.map((f) => `${FIELD[f]}${own ? ` stays ${valueOf(own, f, s.timeZone)}` : ""}`).join("; ")}`;
  };
  const list = (fields: RepeatField[]) => fields.map((f) => FIELD[f]).join(", ");

  return (
    <ChangeDialog title="Change which dates?" description={`${s.name} repeats. Dates that are over or cancelled never change.`} onClose={onClose}>
      {!plan ? (
        <div className="space-y-4">
          <RadioGroup value={scope} onValueChange={(value) => setScope(value as Scope)} aria-label="Dates to change">
            {([["this", `Only ${longDay(s.sessionDate)}`], ["later", "This and later dates"], ["all", "All upcoming dates"]] as const).map(([value, label]) => (
              <label key={value} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm"><RadioGroupItem value={value} />{label}</label>
            ))}
          </RadioGroup>
          {scope !== "this" && (
            <p className="text-sm text-muted-foreground">Day, time, location and spots change on the same weekly time. Name, focus and who books change on every weekly time. Youth or adult can only change for one date.</p>
          )}
          <Refusal message={scope === "this" ? update.error?.message : change.error} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" className="h-11" onClick={onClose}>Back to the form</Button>
            <Button className="h-11" disabled={change.isPending || update.isPending} onClick={next}>{scope === "this" ? "Save changes" : "Check"}</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <Refusal message={change.error} />
          {plan.weeklyTimeFields.length > 0 && <p className="text-sm">On the same weekly time: {list(plan.weeklyTimeFields)}.</p>}
          {plan.everyDayFields.length > 0 && <p className="text-sm">On every weekly time: {list(plan.everyDayFields)}.</p>}
          <DateSection title="Dates that change" dates={plan.dates.map((d) => ({ key: d.sessionId, text: `${longDay(d.from)}${d.to !== d.from ? ` moves to ${longDay(d.to)}` : ""}, ${clock(d.startTime)}` }))} />
          {(["changed", "requests", "past"] as const).map((reason) => (
            <DateSection key={reason} title={STAYS[reason]} dates={plan.stays.filter((d) => d.reason === reason).map((d) => ({ key: d.sessionId, text: stayText(d) }))} />
          ))}
          {plan.stays.some((d) => d.reason === "changed") && <Button variant="outline" className="h-11" disabled={change.isPending} onClick={() => check(true)}>Change these too</Button>}
          <p className="text-sm text-muted-foreground">
            {count(plan.athletes, "athlete is", "athletes are")} booked on the dates that change. {plan.emailed > 0 ? EMAIL : "No email is sent."}
          </p>
          <Confirm change={change} label={`Change ${count(plan.dates.length, "session")}`} disabled={plan.dates.length === 0} onSaved={() => {
            toast({ title: `${count(plan.dates.length, "session")} changed` });
            onSaved({ ...s, sessionDate: plan.dates.find((d) => d.sessionId === s.id)?.to ?? s.sessionDate });
          }} />
        </div>
      )}
    </ChangeDialog>
  );
}

/** M5: this date is ticked; From and To tick a range */
export function CancelDatesDialog({ session: s, onClose }: { session: CoachSessionView; onClose: () => void }) {
  const { toast } = useToast();
  const { data, isError } = useRepeat(s.id);
  const cancel = useCancelRepeat(s.id);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set([s.id]));
  const [range, setRange] = useState({ from: s.sessionDate, to: s.sessionDate });
  const [note, setNote] = useState("");
  const dates = (data ?? []).filter(isUpcoming);
  const picked = dates.filter((d) => chosen.has(d.id));
  const last = dates[dates.length - 1]?.sessionDate ?? s.sessionDate;
  const choose = (next: { from: string; to: string }) => {
    setRange(next);
    setChosen(new Set(dates.filter((d) => next.from && next.to && d.sessionDate >= next.from && d.sessionDate <= next.to).map((d) => d.id)));
  };
  const chooseLater = () => {
    const at = (d: CoachSessionView) => `${d.sessionDate} ${d.startTime}`;
    setRange({ from: s.sessionDate, to: last });
    setChosen(new Set(dates.filter((d) => at(d) >= at(s)).map((d) => d.id)));
  };
  const toggle = (id: string) => setChosen((before) => { const next = new Set(before); if (!next.delete(id)) next.add(id); return next; });
  const booked = picked.reduce((n, d) => n + d.bookedCount, 0);
  const requests = picked.reduce((n, d) => n + d.waitingRequests, 0);
  const emailed = picked.some((d) => d.status === "published" && d.bookedCount + d.waitingRequests > 0);

  return (
    <ChangeDialog title={`Cancel dates of ${s.name}`} description="The dates stay in the list as cancelled. This cannot be undone." onClose={onClose}>
      {isError ? <Refusal message="The dates could not be loaded. Reload the page." /> : !data ? <p role="status" className="text-muted-foreground">Loading dates...</p> : (
        <form className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          cancel.mutate({ sessionIds: picked.map((d) => d.id), note: emailed ? note : "" }, { onSuccess: ({ cancelled }) => { toast({ title: `${count(cancelled, "session")} cancelled` }); onClose(); } });
        }}>
          <div className="grid grid-cols-2 gap-4">
            {(["from", "to"] as const).map((end) => (
              <div key={end} className="space-y-2">
                <Label htmlFor={`cancel-${end}`}>{end === "from" ? "From" : "To"}</Label>
                <Input id={`cancel-${end}`} type="date" className="h-11" value={range[end]} onChange={(e) => choose({ ...range, [end]: e.target.value })} />
              </div>
            ))}
          </div>
          <Button type="button" variant="outline" className="h-11" onClick={chooseLater}>This and later dates</Button>
          <DateChecks
            legend="Dates to cancel" isChosen={(id) => chosen.has(id)} onToggle={toggle}
            dates={dates.map((d) => ({
              key: d.id, text: `${longDay(d.sessionDate)}, ${clock(d.startTime)}`,
              note: [d.status === "draft" && "Draft", d.bookedCount > 0 && `${d.bookedCount} booked`, d.waitingRequests > 0 && count(d.waitingRequests, "request")].filter(Boolean).join(" · "),
            }))}
          />
          <p role="status" className="text-sm text-muted-foreground">
            {count(picked.length, "date")}, {count(booked, "booking")}.{requests > 0 && ` ${count(requests, "request")} declined by email.`} {emailed ? EMAIL : "No email is sent."}
          </p>
          {emailed && <CancelNote note={note} onChange={setNote} />}
          <Refusal message={cancel.error?.message} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={onClose}>Keep dates</Button>
            <Button type="submit" variant="destructive" className="h-11" disabled={cancel.isPending || picked.length === 0}>Cancel {count(picked.length, "session")}</Button>
          </div>
        </form>
      )}
    </ChangeDialog>
  );
}

/** More dates with the same name, focus, group and booking. A single session becomes a repeat. */
export function AddDatesDialog({ session, onClose }: { session: CoachSessionView; onClose: () => void }) {
  const { data, isError } = useRepeat(session.id);
  return (
    <ChangeDialog title={`Add dates to ${session.name}`} description="The new dates get the same name, focus, group and booking. Athletes are not booked on them." onClose={onClose}>
      {isError ? <Refusal message="The dates could not be loaded. Reload the page." /> : !data ? <p role="status" className="text-muted-foreground">Loading dates...</p> : <AddDatesForm session={session} dates={data} onClose={onClose} />}
    </ChangeDialog>
  );
}

function AddDatesForm({ session, dates: existing, onClose }: { session: CoachSessionView; dates: CoachSessionView[]; onClose: () => void }) {
  const { toast } = useToast();
  const { data: locations, isError: failed } = useSessionLocations(session.organizationId);
  const extend = useExtendRepeat(session.id);
  // What the form is filled from: a refetch must not hide dates that someone else added
  const [{ last, lastDate }] = useState(() => {
    const bySlot = new Map<number, CoachSessionView>();
    for (const d of existing) if (d.status !== "cancelled" || (bySlot.get(d.repeatSlot ?? 0)?.status ?? "cancelled") === "cancelled") bySlot.set(d.repeatSlot ?? 0, d);
    return { last: [...bySlot.values()], lastDate: existing.map((d) => d.sessionDate).sort().slice(-1)[0] };
  });
  const form = useForm<z.input<typeof repeatPatternSchema>, unknown, RepeatPattern>({
    resolver: zodResolver(repeatPatternSchema),
    defaultValues: {
      // A retired location must be chosen again
      weeklyTimes: last.map((d) => ({ dayOfWeek: Number(day(d.sessionDate, "i")) % 7, startTime: d.startTime, endTime: d.endTime, locationId: d.location.retired ? "" : d.location.id, spots: d.spots })),
      startsOn: [addDays(lastDate, 1), addDays(todayIn(session.timeZone), 1)].sort()[1], everyWeeks: 1, ends: "count", count: 4 * last.length, until: "",
    },
  });
  const repeat = useRepeatDates(form);
  const submit = (publish: boolean) => form.handleSubmit(() => extend.mutate({ dates: repeat.chosen, publish, lastDate }, {
    onSuccess: (added) => { toast({ title: `${count(added.length, "session")} added` }); onClose(); },
  }));
  const disabled = extend.isPending || (repeat.isComplete && repeat.chosen.length === 0);
  return (
    <Form {...form}>
      <form className="min-w-0 space-y-4" noValidate onSubmit={submit(false)}>
        <RepeatFields form={form} repeat={repeat} organizationId={session.organizationId} options={locations ?? []} disabled={extend.isPending} failed={failed} />
        <Refusal message={extend.error?.message} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="submit" variant="outline" className="h-11" disabled={disabled}>Save as drafts</Button>
          <Button type="button" className="h-11" disabled={disabled} onClick={submit(true)}>Publish {count(repeat.chosen.length, "session")}</Button>
        </div>
      </form>
    </Form>
  );
}
