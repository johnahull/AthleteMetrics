import type { ReactNode } from "react";
import type { Control, FieldPath, FieldValues } from "react-hook-form";
import type { SessionLocationView } from "@shared/training-sessions";
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Fields of the session form and the program form (AM-FEAT-038) */
interface FieldProps<T extends FieldValues> { control: Control<T, unknown, any>; name: FieldPath<T> }

export function InputField<T extends FieldValues>({ control, name, label, description, ...input }: FieldProps<T> & {
  label: string; description?: string;
} & Pick<React.ComponentProps<"input">, "type" | "maxLength" | "min" | "max" | "disabled">) {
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
            <SelectTrigger ref={field.ref} onBlur={field.onBlur}><SelectValue placeholder="Select a location" /></SelectTrigger>
          </FormControl>
          <SelectContent>
            {options.map((l) => <SelectItem key={l.id} value={l.id}>{l.publicArea}, {l.address}{l.retired && " (retired)"}</SelectItem>)}
          </SelectContent>
        </Select>
        {description && <FormDescription>{description}</FormDescription>}
        {failed && <p role="alert" className="text-sm text-destructive">The locations could not be loaded. Reload the page.</p>}
        <FormMessage />
      </FormItem>
    )} />
  );
}
