import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { TimeframeConfig } from "@/types/report-types";

/** Preset or custom date range, shared by the report wizard and the report edit page. */
export function TimeframeFields({ value, onChange }: { value: TimeframeConfig; onChange: (value: TimeframeConfig) => void }) {
  const id = useId(); // shared by two screens, so ids must not collide
  return (
    <>
      <RadioGroup value={value.type} onValueChange={(type) => onChange({ ...value, type: type as TimeframeConfig["type"] })}>
        <div className="flex items-center gap-x-2">
          <RadioGroupItem value="preset" id={`${id}-preset`} />
          <Label htmlFor={`${id}-preset`}>Preset</Label>
        </div>
        <div className="flex items-center gap-x-2">
          <RadioGroupItem value="custom" id={`${id}-custom`} />
          <Label htmlFor={`${id}-custom`}>Custom Date Range</Label>
        </div>
      </RadioGroup>

      {value.type === "preset" && (
        <Select value={value.preset} onValueChange={(preset) => onChange({ ...value, preset: preset as TimeframeConfig["preset"] })}>
          <SelectTrigger aria-label="Timeframe preset">
            <SelectValue placeholder="Select timeframe" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="season">Current Season</SelectItem>
            <SelectItem value="year">Current Year</SelectItem>
            <SelectItem value="all_time">All Time</SelectItem>
          </SelectContent>
        </Select>
      )}

      {value.type === "custom" && (
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label htmlFor={`${id}-timeframeStart`}>Start Date</Label>
            <Input id={`${id}-timeframeStart`} type="date" value={value.customStart ?? ""} onChange={(e) => onChange({ ...value, customStart: e.target.value })} />
          </div>
          <div>
            <Label htmlFor={`${id}-timeframeEnd`}>End Date</Label>
            <Input id={`${id}-timeframeEnd`} type="date" value={value.customEnd ?? ""} onChange={(e) => onChange({ ...value, customEnd: e.target.value })} />
          </div>
        </div>
      )}
    </>
  );
}
