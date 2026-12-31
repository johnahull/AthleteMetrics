import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useEntryOrganization } from "@/hooks/use-entry-organization";

/** Which organization the results are entered for. Renders nothing for athletes. */
export function EntryOrganizationSelect({ athleteId, lockedReason }: { athleteId?: string; lockedReason?: string }) {
  const { organizationId, options, required, setOrganizationId } = useEntryOrganization(athleteId);
  const id = useId();
  if (!required) return null;

  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Organization</Label>
      <Select value={organizationId ?? ""} onValueChange={setOrganizationId} disabled={!!lockedReason}>
        <SelectTrigger id={id} data-testid="entry-organization">
          <SelectValue placeholder="Select an organization" />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {lockedReason && <p className="text-sm text-gray-600">{lockedReason}</p>}
      {!organizationId && (
        <p className="text-sm text-red-600">Select an organization to enter measurements.</p>
      )}
    </div>
  );
}
