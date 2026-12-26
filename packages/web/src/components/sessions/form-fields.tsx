import type { ReactNode } from "react";
import type { Control, FieldPath, FieldValues } from "react-hook-form";
import { sessionLevelEnum } from "@shared/schema/enums";
import { SESSION_SPOTS_MAX, type SessionLocationView } from "@shared/training-sessions";
import { Checkbox } from "@/components/ui/checkbox";
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { LEVEL, locationName, weekday } from "@/lib/session-format";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Fields of the session form and the program form (AM-FEAT-038) */
interface FieldProps<T extends FieldValues> { control: Control<T, unknown, any>; name: FieldPath<T> }

export function InputField<T extends FieldValues>({ control, name, label, description, ...input }: FieldProps<T> & {
  label: string; description?: string;
} & Pick<React.ComponentProps<"input">, "type" | "maxLength" | "min" | "max" | "disabled" | "autoComplete">) {
  return (
    <FormField control={control as Control<T>} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>{label}</FormLabel>
        <FormControl>
          <Input
            {...field}
            {...input}
            value={field.value ?? ""}
            onChange={(e) => field.onChange(input.type !== "number" ? e : e.target.value === "" ? undefined : Number(e.target.value))}
          />
        </FormControl>
        {description && <FormDescription>{description}</FormDescription>}
        <FormMessage />
      </FormItem>
    )} />
  );
}

export function RadioField<T extends FieldValues>({ control, name, label, description, options, onChange }: FieldProps<T> & {
  label: string; description?: ReactNode; onChange?: (value: string) => void; options: Array<{ value: string; label: string; disabled?: boolean }>;
}) {
  return (
    <FormField control={control as Control<T>} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>{label}</FormLabel>
        <FormControl>
          <RadioGroup value={field.value ?? ""} onValueChange={(value) => { field.onChange(value); onChange?.(value); }} aria-label={label}>
            {options.map((option) => (
              <label key={option.value} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm">
                <RadioGroupItem value={option.value} disabled={option.disabled} />
                {option.label}
              </label>
            ))}
          </RadioGroup>
        </FormControl>
        {description && <FormDescription>{description}</FormDescription>}
        <FormMessage />
      </FormItem>
    )} />
  );
}

const LEVEL_HINT = { middle_school: "14 and under", high_school: "14 to 18", adult: "18 and over" };

/** Who it is for: one or more levels. The forms give no default, because a wrong one would put children and adults together. */
export function LevelsField<T extends FieldValues>({ control, name, disabled, description }: FieldProps<T> & { disabled: boolean; description?: ReactNode }) {
  return (
    <FormField control={control as Control<T>} name={name} render={({ field }) => {
      const chosen: string[] = field.value ?? [];
      return (
        <FormItem>
          <FormLabel>Levels</FormLabel>
          <FormControl>
            <div role="group" aria-label="Levels" className="grid gap-2">
              {sessionLevelEnum.map((level, i) => (
                <label key={level} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm">
                  <Checkbox
                    ref={i === 0 ? field.ref : undefined} checked={chosen.includes(level)} disabled={disabled}
                    onCheckedChange={(on) => field.onChange(on ? [...chosen, level] : chosen.filter((other) => other !== level))}
                  />
                  {LEVEL[level]} ({LEVEL_HINT[level]})
                </label>
              ))}
            </div>
          </FormControl>
          <FormDescription>{description || "Choose one or more. Families can book only for an athlete who fits one of them."}</FormDescription>
          <FormMessage />
        </FormItem>
      );
    }} />
  );
}

export function LocationField<T extends FieldValues>({ control, name, options, disabled, failed, description }: FieldProps<T> & {
  options: SessionLocationView[]; disabled: boolean; failed: boolean; description?: ReactNode;
}) {
  return (
    <FormField control={control as Control<T>} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>Location</FormLabel>
        {/* Radix sends "" when the chosen option is not in the list yet */}
        <Select value={field.value} onValueChange={(value) => value && field.onChange(value)} disabled={disabled}>
          <FormControl>
            <SelectTrigger ref={field.ref} onBlur={field.onBlur} className="min-w-0"><SelectValue placeholder="Select a location" /></SelectTrigger>
          </FormControl>
          <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
            {options.map((l) => <SelectItem key={l.id} value={l.id} className="[overflow-wrap:anywhere]">{locationName(l)}{l.retired && " (retired)"}</SelectItem>)}
          </SelectContent>
        </Select>
        {description && <FormDescription>{description}</FormDescription>}
        {failed && <p role="alert" className="text-sm text-destructive">The locations could not be loaded. Reload the page.</p>}
        <FormMessage />
      </FormItem>
    )} />
  );
}

export function DayField<T extends FieldValues>({ control, name, disabled }: FieldProps<T> & { disabled: boolean }) {
  return (
    <FormField control={control as Control<T>} name={name} render={({ field }) => (
      <FormItem>
        <FormLabel>Day</FormLabel>
        <Select value={field.value === undefined ? "" : String(field.value)} onValueChange={(value) => value && field.onChange(Number(value))} disabled={disabled}>
          <FormControl><SelectTrigger ref={field.ref} onBlur={field.onBlur}><SelectValue placeholder="Select a day" /></SelectTrigger></FormControl>
          <SelectContent>{[1, 2, 3, 4, 5, 6, 0].map((d) => <SelectItem key={d} value={String(d)}>{weekday(d)}</SelectItem>)}</SelectContent>
        </Select>
        <FormMessage />
      </FormItem>
    )} />
  );
}

/** Start, end, location and spots of a weekly time or a make-up date; prefix is where they are in the form */
export function PlaceFields<T extends FieldValues>({ control, prefix = "", ...location }: { control: FieldProps<T>["control"]; prefix?: string; options: SessionLocationView[]; disabled: boolean; failed: boolean }) {
  const name = (field: string) => `${prefix}${field}` as FieldPath<T>;
  return (
    <>
      <div className="grid grid-cols-2 gap-4">
        <InputField control={control} name={name("startTime")} label="Start time" type="time" />
        <InputField control={control} name={name("endTime")} label="End time" type="time" />
      </div>
      <LocationField control={control} name={name("locationId")} {...location} />
      <InputField control={control} name={name("spots")} label="Spots" type="number" min={1} max={SESSION_SPOTS_MAX} />
    </>
  );
}
