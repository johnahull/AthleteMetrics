import { useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import { REPEAT_DATES_MAX, REPEAT_EVERY_WEEKS_MAX, repeatDates, repeatPatternSchema, type RepeatDate } from "@shared/session-repeats";
import type { SessionLocationView } from "@shared/training-sessions";
import { useDebounce } from "@/hooks/useDebounce";
import { clock } from "@/lib/session-format";
import { useRepeatClashes } from "@/lib/training-sessions-api";
import { DateChecks, longDay } from "./change-dialog";
import { InputField, RadioField } from "./form-fields";
import { WeeklyTimesFields } from "./WeeklyTimesFields";

const keyOf = (d: RepeatDate) => `${d.slot} ${d.sessionDate}`;
const sessions = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`;

/** The dates of the pattern in the form, without the ones the coach unticked */
export function useRepeatDates(form: UseFormReturn<any, unknown, any>) {
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const { weeklyTimes, startsOn, everyWeeks, ends, count, until } = form.watch();
  const pattern = repeatPatternSchema.safeParse({ weeklyTimes, startsOn, everyWeeks, ends, count, until });
  const all = pattern.success ? repeatDates(pattern.data) : [];
  const tooMany = all.length > REPEAT_DATES_MAX;
  const dates = tooMany ? [] : all;
  return {
    dates, tooMany, isComplete: pattern.success,
    chosen: dates.filter((d) => !skipped.has(keyOf(d))),
    isChosen: (key: string) => !skipped.has(key),
    toggle: (key: string) => setSkipped((before) => { const next = new Set(before); if (!next.delete(key)) next.add(key); return next; }),
    /** The slot is the place in the list, so the ones after the removed weekly time move up */
    removeSlot: (removed: number) => setSkipped((before) => new Set([...before].flatMap((key) => {
      const [slot, sessionDate] = key.split(" ");
      return Number(slot) === removed ? [] : [`${Number(slot) - (Number(slot) > removed ? 1 : 0)} ${sessionDate}`];
    }))),
  };
}

/** The pattern of a repeat and the dates it gives (AM-FEAT-038, S4) */
export function RepeatFields({ form, repeat, organizationId, options, disabled, failed }: {
  form: UseFormReturn<any, unknown, any>; repeat: ReturnType<typeof useRepeatDates>; organizationId: string; options: SessionLocationView[]; disabled: boolean; failed: boolean;
}) {
  const { control } = form;
  const { dates, chosen, tooMany, isComplete, isChosen, toggle, removeSlot } = repeat;
  const { data: clashes } = useRepeatClashes(organizationId, useDebounce(dates, 400));
  const clashOf = (d: RepeatDate) => clashes?.find((c) => c.sessionDate === d.sessionDate && c.startTime === d.startTime);
  return (
    <>
      <WeeklyTimesFields form={form} organizationId={organizationId} options={options} disabled={disabled} failed={failed} onRemove={removeSlot} />
      <div className="grid gap-4 sm:grid-cols-2">
        <InputField control={control} name="startsOn" label="First day" type="date" />
        <InputField control={control} name="everyWeeks" label="Repeat every (weeks)" type="number" min={1} max={REPEAT_EVERY_WEEKS_MAX} />
      </div>
      <RadioField control={control} name="ends" label="Ends" options={[{ value: "count", label: "After a number of sessions" }, { value: "until", label: "On a date" }]} />
      {form.watch("ends") === "until"
        ? <InputField control={control} name="until" label="Last day" type="date" />
        : <InputField control={control} name="count" label="Number of sessions" type="number" min={1} max={REPEAT_DATES_MAX} description="All weekly times together. Dates you untick below count too." />}
      {tooMany ? (
        <p role="alert" className="text-sm text-destructive">That is more than {REPEAT_DATES_MAX} sessions. Choose an earlier last day.</p>
      ) : dates.length > 0 ? (
        <div className="space-y-2">
          <DateChecks
            legend="Dates. Untick the ones to skip."
            dates={dates.map((d) => {
              const clash = clashOf(d);
              return {
                key: keyOf(d), text: `${longDay(d.sessionDate)}, ${clock(d.startTime)}`,
                note: clash && `Same place and time as ${clash.name}, ${clock(clash.otherStartTime)} – ${clock(clash.otherEndTime)}`,
              };
            })}
            isChosen={isChosen} onToggle={toggle}
          />
          <p role="status" className="text-sm font-medium">{sessions(chosen.length)}{chosen.length < dates.length && `, ${dates.length - chosen.length} skipped`}</p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{isComplete ? "The pattern gives no date before the last day." : "The dates show here once the weekly times and the pattern are complete."}</p>
      )}
    </>
  );
}
